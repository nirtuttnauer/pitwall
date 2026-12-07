// Where the data comes from. In the desktop app the poller runs in this page, with Rust
// doing SSH, `gh` and the config file. In a browser, server.js runs the poller and the page
// talks to its /api endpoints. The demo makes everything up.

import { runAction } from "../../actions.js";
import { validateConfig } from "../../config.js";
import { runnerPodFor } from "../../livelog.js";
import type { CreatePoller, HistoryFile } from "../logic";
import { healthLines, healthSince, parseHealth, pruneHealth } from "../logic";
import { tauri } from "../tauri";
import type { Config, HealthSample, HistoryRecord, RawState } from "../types";
import { set, state } from "./state";

export type Action = "rerunJob" | "rerunFailed" | "cancelRun";
type ActionRequest = { action: Action; repo: string; id: number };
export interface Source {
  readState: () => Promise<RawState>;
  readHistory: () => Promise<HistoryRecord[]>;
  /** The hosts' health samples (see health.js); with since, only the ones after then. */
  readHealth: (since?: number) => Promise<HealthSample[]>;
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
    readHealth: async (since) => healthSince(d.demoHealth(Date.now()) as HealthSample[], since),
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
  // After sleep or a network change, a snapshot in flight may never answer: ask again now.
  const nudge = () => poller.nudge();
  document.addEventListener("visibilitychange", () => {
    if (!document.hidden) nudge();
  });
  window.addEventListener("online", nudge);
  return {
    begin: () => poller.start(),
    readState: async () => ({ ...poller.state, now: Date.now() }),
    readHistory: async () => history,
    readHealth: async (since) => healthSince(health, since),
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

// A request that hangs (a sleeping laptop, a stuck server) must not stall polling forever.
const TIMEOUT_MS = 15_000;
const get = (path: string) => fetch(path, { cache: "no-store", signal: AbortSignal.timeout(TIMEOUT_MS) });

function serverSource(): Source {
  const json = { "Content-Type": "application/json", "X-Pitwall": "1" };
  const send = (path: string, method: string, body: unknown) =>
    fetch(path, { method, headers: json, body: JSON.stringify(body), signal: AbortSignal.timeout(TIMEOUT_MS) });
  // A list endpoint that answers with anything but a list is an error, not data.
  const list = async (path: string) => {
    const res = await get(path);
    const body = res.ok ? await res.json() : null;
    if (!Array.isArray(body)) throw new Error(`server ${res.status} on ${path}`);
    return body;
  };
  const fail = async (res: Response) => new Error((await res.json().catch(() => ({}))).error ?? `server ${res.status}`);
  const text = async (path: string) => {
    const res = await get(path);
    if (!res.ok) throw await fail(res);
    return res.text();
  };
  return {
    readState: async () => {
      const res = await get("/api/state");
      if (!res.ok) throw new Error(`server ${res.status}`);
      return res.json();
    },
    readHistory: () => list("/api/history"),
    readHealth: (since) => list(since ? `/api/health?since=${since}` : "/api/health"),
    loadConfig: async () => {
      const res = await get("/api/config");
      if (!res.ok) throw await fail(res);
      return res.json();
    },
    saveConfig: async (next) => {
      const res = await send("/api/config", "PUT", next);
      const body = await res.json();
      if (!res.ok) throw body.errors ? { errors: body.errors } : new Error(body.error ?? `server ${res.status}`);
      set({ config: body });
    },
    doAction: async (req) => {
      const res = await send("/api/action", "POST", req);
      if (!res.ok) throw await fail(res);
    },
    fetchLog: (repo, jobId) => text(`/api/log?repo=${encodeURIComponent(repo)}&job=${jobId}`),
    fetchLiveLog: (jobId) => text(`/api/live-log?job=${jobId}`),
  };
}

/** Whether the browser version's server is showing fictional data (`npm run demo`). */
async function serverDemo(): Promise<string | null> {
  try {
    const res = await get("/api/info");
    return res.ok && (await res.json()).demo ? "1" : null;
  } catch {
    return null; // an older server, or none yet: the first poll will say so
  }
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
  demo = tauri ? await tauri.core.invoke<string | null>("demo_mode").catch(() => null) : await serverDemo();
  // The server's demo answers its own API with fictional data, so the page keeps talking to it.
  source = !tauri ? serverSource() : demo ? await demoSource() : await tauriSource(tauri);
  sourceChosen();
}

export const readHistory = () => ready.then(() => source.readHistory());
export const readHealth = (since?: number) => ready.then(() => source.readHealth(since));
export const saveConfig = (next: Config) => ready.then(() => source.saveConfig(next));
