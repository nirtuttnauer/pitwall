// Where the data comes from. In the desktop app the poller runs in this page, with Rust
// doing SSH, `gh` and the config file. In a browser, server.js runs the poller and the page
// talks to its /api endpoints. The demo makes everything up.

import { runAction } from "../../actions.js";
import { validateConfig } from "../../config.js";
import { runnerPodFor } from "../../livelog.js";
import type { CreatePoller, HistoryFile } from "../logic";
import { healthLines, parseHealth, pruneHealth } from "../logic";
import { tauri } from "../tauri";
import type { Config, HealthSample, HistoryRecord, RawState } from "../types";
import { set, state } from "./state";

export type Action = "rerunJob" | "rerunFailed" | "cancelRun";
type ActionRequest = { action: Action; repo: string; id: number };
export interface Source {
  readState: () => Promise<RawState>;
  readHistory: () => Promise<HistoryRecord[]>;
  /** The hosts' health samples (see health.js). */
  readHealth: () => Promise<HealthSample[]>;
  loadConfig: () => Promise<Config>;
  saveConfig: (next: Config) => Promise<void>;
  doAction: (req: ActionRequest) => Promise<void>;
  fetchLog: (repo: string, jobId: number) => Promise<string>;
  /** What a running job has printed so far, read from its runner pod. */
  fetchLiveLog: (jobId: number) => Promise<string>;
  /** Called once the targets are loaded. */
  begin?: () => void;
}

async function demoSource(): Promise<Source> {
  // Fictional data (PITWALL_DEMO): no ssh, no GitHub, nothing saved.
  const d = await import("../../demo.js");
  const config = d.demoConfig() as Config;
  return {
    readState: async () => d.demoState(Date.now()) as unknown as RawState,
    readHistory: async () => d.demoHistory(Date.now()) as HistoryRecord[],
    readHealth: async () => [],
    loadConfig: async () => config,
    saveConfig: async () => {
      throw new Error("This is the demo: targets aren't saved.");
    },
    doAction: async () => {
      throw new Error("this is the demo, so nothing was changed");
    },
    fetchLog: async () => d.demoLog(),
    fetchLiveLog: async () => d.demoLog(),
  };
}

async function tauriSource({ core: { invoke } }: NonNullable<typeof tauri>): Promise<Source> {
  const { createPoller } = (await import("../../poller.js")) as unknown as { createPoller: CreatePoller };
  const { parseLines, toLines, prune } = (await import("../../history.js")) as unknown as HistoryFile;
  // History lives in a file next to the config: load, drop what's older than 90 days, append as jobs finish.
  let history: HistoryRecord[] = [];
  try {
    const loaded = parseLines(await invoke("log_load", { name: "history" })) as HistoryRecord[];
    history = prune(loaded, Date.now()) as HistoryRecord[];
    if (history.length !== loaded.length) await invoke("log_save", { name: "history", lines: toLines(history) });
  } catch {
    /* no history yet */
  }
  // The hosts' health samples: the same pattern, kept 30 days.
  let health: HealthSample[] = [];
  try {
    const loaded = parseHealth(await invoke("log_load", { name: "health" }));
    health = pruneHealth(loaded, Date.now());
    if (health.length !== loaded.length) await invoke("log_save", { name: "health", lines: healthLines(health) });
  } catch {
    /* no samples yet */
  }
  const poller = createPoller({
    piSnapshot: (hosts: string[], { full = true } = {}) => invoke("pi_snapshot", { hosts, full }),
    ghToken: () => invoke("gh_token"),
    getConfig: () => state.config,
    getHistory: () => history,
    recorded: history.map((r) => r.id),
    onHistory: (records: HistoryRecord[]) => {
      history.push(...records);
      invoke("log_append", { name: "history", lines: toLines(records) }).catch(() => {});
    },
    onHealth: (samples: HealthSample[]) => {
      health.push(...samples);
      invoke("log_append", { name: "health", lines: healthLines(samples) }).catch(() => {});
    },
  });
  return {
    begin: () => poller.start(),
    readState: async () => ({ ...poller.state, now: Date.now() }),
    readHistory: async () => history,
    readHealth: async () => health,
    loadConfig: async () => validateConfig(await invoke("load_config")).config as Config,
    saveConfig: async (next) => {
      await invoke("save_config", { config: next });
      set({ config: next });
      poller.reload();
    },
    doAction: (req) => runAction(poller, req),
    fetchLog: (repo, jobId) => {
      const [owner, name] = repo.split("/");
      return invoke("job_log", { owner, repo: name, jobId });
    },
    fetchLiveLog: async (jobId) => invoke("live_log", runnerPodFor(poller.state, jobId)),
  };
}

function serverSource(): Source {
  const json = { "Content-Type": "application/json", "X-Pitwall": "1" };
  // A list endpoint that answers with anything but a list is an error, not data.
  const list = async (path: string) => {
    const res = await fetch(path, { cache: "no-store" });
    const body = res.ok ? await res.json() : null;
    if (!Array.isArray(body)) throw new Error(`server ${res.status} on ${path}`);
    return body;
  };
  const fail = async (res: Response) => new Error((await res.json().catch(() => ({}))).error ?? `server ${res.status}`);
  return {
    readState: async () => {
      const res = await fetch("/api/state", { cache: "no-store" });
      if (!res.ok) throw new Error(`server ${res.status}`);
      return res.json();
    },
    readHistory: () => list("/api/history"),
    readHealth: () => list("/api/health"),
    loadConfig: async () => (await fetch("/api/config", { cache: "no-store" })).json(),
    saveConfig: async (next) => {
      const res = await fetch("/api/config", { method: "PUT", headers: json, body: JSON.stringify(next) });
      const body = await res.json();
      if (!res.ok) throw body.errors ? { errors: body.errors } : new Error(body.error ?? `server ${res.status}`);
      set({ config: body });
    },
    doAction: async (req) => {
      const res = await fetch("/api/action", { method: "POST", headers: json, body: JSON.stringify(req) });
      if (!res.ok) throw await fail(res);
    },
    fetchLog: async (repo, jobId) => {
      const res = await fetch(`/api/log?repo=${encodeURIComponent(repo)}&job=${jobId}`, { cache: "no-store" });
      if (!res.ok) throw await fail(res);
      return res.text();
    },
    fetchLiveLog: async (jobId) => {
      const res = await fetch(`/api/live-log?job=${jobId}`, { cache: "no-store" });
      if (!res.ok) throw await fail(res);
      return res.text();
    },
  };
}

/** "1" or a screen name when PITWALL_DEMO asks for fictional data, else null. */
export let demo: string | null = null;
export let source: Source;
// Screens can ask for data before the source is chosen (the app opens on the screen it was
// left on), so everything that uses it waits for this.
let sourceChosen!: () => void;
const ready = new Promise<void>((resolve) => {
  sourceChosen = resolve;
});

/** Decide where the data comes from. Called once, at start. */
export async function chooseSource() {
  demo = tauri ? await tauri.core.invoke<string | null>("demo_mode").catch(() => null) : null;
  source = demo ? await demoSource() : tauri ? await tauriSource(tauri) : serverSource();
  sourceChosen();
}

export const readHistory = () => ready.then(() => source.readHistory());
export const readHealth = () => ready.then(() => source.readHealth());
export const saveConfig = (next: Config) => ready.then(() => source.saveConfig(next));
