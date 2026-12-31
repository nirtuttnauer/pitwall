// Where the data comes from. In the desktop app the poller runs in this page, with Rust
// doing SSH, `gh` and the config file. In a browser, server.js runs the poller and the page
// talks to its /api endpoints. The demo makes everything up.

import { runAction } from "../../actions.js";
import { validateConfig } from "../../config.js";
import { PREVIEW_KEY, previewRequested } from "../../layout.js";
import { runnerPodFor } from "../../livelog.js";
import * as registry from "../../registry.js";
import { stateReader } from "../../state-feed.js";
import type { CreatePoller, HistoryFile } from "../logic";
import { healthLines, healthSince, parseHealth, pruneHealth } from "../logic";
import { tauri } from "../tauri";
import type {
  AddableRepo,
  AuditEntry,
  Config,
  HealthSample,
  HistoryRecord,
  HostRunnerCheck,
  HostRunnerInput,
  HostRunnerStatus,
  RawState,
  RepoChange,
} from "../types";
import { set, state } from "./state";

export type Action = "rerunJob" | "rerunFailed" | "cancelRun";
type ActionRequest = { action: Action; repo: string; id: number };
export interface Source {
  readState: () => Promise<RawState>;
  readHistory: () => Promise<HistoryRecord[]>;
  /** The hosts' health samples (see health.js); with since, only the ones after then. */
  readHealth: (since?: number) => Promise<HealthSample[]>;
  /** The local audit log's latest entries, newest first (see audit.js). */
  readAudit: (limit?: number) => Promise<AuditEntry[]>;
  loadConfig: () => Promise<Config>;
  saveConfig: (next: Config) => Promise<void>;
  doAction: (req: ActionRequest) => Promise<void>;
  fetchLog: (repo: string, jobId: number) => Promise<string>;
  /** What a running job has printed so far, read from its runner pod. */
  fetchLiveLog: (jobId: number) => Promise<string>;
  /** The GitHub repos you administer that a target doesn't serve yet. */
  addableRepos: (targetId: string) => Promise<AddableRepo[]>;
  /** Give a repo runners on a target, or take them away. Resolves with the last progress line. */
  changeRepo: (change: RepoChange, onLine: (line: string) => void) => Promise<string>;
  /** This machine as a runner: whether it can be, and the runners Pitwall registered here. */
  hostRunnerStatus: () => Promise<HostRunnerStatus>;
  /** What a request would register and expose; registers nothing. */
  checkHostRunner: (input: HostRunnerInput) => Promise<HostRunnerCheck>;
  /** Register this machine as a runner. Resolves with the last progress line. */
  addHostRunner: (input: HostRunnerInput, onLine: (line: string) => void) => Promise<string>;
  /** Stop, unregister and delete one of them. */
  removeHostRunner: (name: string, onLine: (line: string) => void) => Promise<string>;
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
    readAudit: async () => [], // the demo changes nothing, so there is nothing to record
    loadConfig: async () => config,
    saveConfig: async () => {
      throw new Error("This is the demo: targets aren't saved.");
    },
    doAction: async () => {
      throw new Error("this is the demo, so nothing was changed");
    },
    fetchLog: async () => d.demoLog(),
    fetchLiveLog: async () => d.demoLog(),
    addableRepos: async () => {
      throw new Error("This is the demo: there are no GitHub repos to add.");
    },
    changeRepo: async () => {
      throw new Error("This is the demo, so nothing was changed.");
    },
    hostRunnerStatus: async () => ({
      available: false,
      reason: "This is the demo, so nothing runs on this machine.",
      hostname: "demo",
      defaultName: "demo",
      busy: null,
      runners: [],
    }),
    checkHostRunner: async () => {
      throw new Error("This is the demo, so nothing runs on this machine.");
    },
    addHostRunner: async () => {
      throw new Error("This is the demo, so nothing runs on this machine.");
    },
    removeHostRunner: async () => {
      throw new Error("This is the demo, so nothing was changed.");
    },
  };
}

async function tauriSource(bridge: NonNullable<typeof tauri>): Promise<Source> {
  const { invoke } = bridge.core;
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
    // This machine's runners and its CPU and memory, for the "This machine" target.
    hostRunners: () => invoke("host_runner_live"),
    getConfig: () => state.config,
    getHistory: () => history,
    recorded: history.map((r) => r.id),
    onHistory: (records: HistoryRecord[]) => {
      history = [...history, ...records];
      invoke("log_append", { name: "history", lines: toLines(records) }).catch(() => {});
    },
    onHealth: (samples: HealthSample[]) => {
      health = [...health, ...samples];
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
    readAudit: (limit = 20) => invoke("read_audit", { limit }),
    loadConfig: async () => validateConfig(await invoke("load_config")).config as Config,
    saveConfig: async (next) => {
      await invoke("save_config", { config: next });
      set({ config: next });
      poller.reload();
    },
    doAction: (req) => runAction(poller, req),
    fetchLog: (repo, jobId) => {
      // owner is every segment but the last: the same split as the poller's Repo.
      const parts = repo.split("/");
      const name = parts.pop() ?? repo;
      return invoke("job_log", { owner: parts.join("/"), repo: name, jobId });
    },
    fetchLiveLog: async (jobId) => invoke("live_log", runnerPodFor(poller.state, jobId)),
    addableRepos: (targetId) => registry.addableRepos(poller.get, poller.state, targetId) as Promise<AddableRepo[]>,
    changeRepo: async (change, onLine) => {
      const { hosts, op, owner, repo, label } = registry.checkRepoChange(poller.state, state.config, change);
      const channel = new bridge.core.Channel<string>();
      channel.onmessage = onLine;
      try {
        return await invoke<string>("change_repo", { hosts, op, owner, repo, label, onLine: channel });
      } finally {
        poller.rescan();
      }
    },
    hostRunnerStatus: () => invoke("host_runner_status"),
    checkHostRunner: (input) => invoke("host_runner_check", { input }),
    addHostRunner: async (input, onLine) => {
      const channel = new bridge.core.Channel<string>();
      channel.onmessage = onLine;
      try {
        return await invoke<string>("host_runner_add", { input, onLine: channel });
      } finally {
        poller.rescan();
      }
    },
    removeHostRunner: async (name, onLine) => {
      const channel = new bridge.core.Channel<string>();
      channel.onmessage = onLine;
      try {
        return await invoke<string>("host_runner_remove", { name, onLine: channel });
      } finally {
        poller.rescan();
      }
    },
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
    const body = await res.json().catch(() => null);
    // Say what the server said went wrong when it said; a bare status only when it didn't.
    if (!res.ok && typeof body?.error === "string") throw new Error(body.error);
    if (!Array.isArray(body)) throw new Error(`server ${res.status} on ${path}`);
    return body;
  };
  const fail = async (res: Response) => new Error((await res.json().catch(() => ({}))).error ?? `server ${res.status}`);
  // A request whose answer is JSON: the server's message on failure, its body otherwise.
  const readJson = async (res: Response) => {
    if (!res.ok) throw await fail(res);
    return res.json();
  };
  const getJson = async (path: string) => readJson(await get(path));
  const readServerState = stateReader((query) => getJson(`/api/state${query}`)) as unknown as Source["readState"];
  const sendJson = async (path: string, method: string, body: unknown) => readJson(await send(path, method, body));
  const text = async (path: string) => {
    const res = await get(path);
    if (!res.ok) throw await fail(res);
    return res.text();
  };
  // Work that reports as it goes: one JSON object per line, progress then the outcome.
  // No time limit here: the server gives up after a few minutes and says so.
  const stream = async (path: string, body: unknown, onLine: (line: string) => void) => {
    const res = await fetch(path, { method: "POST", headers: json, body: JSON.stringify(body) });
    if (!res.ok || !res.body) throw await fail(res);
    let outcome: { ok: boolean; message?: string; error?: string } | null = null;
    const lines = registry.lineSplitter((l: string) => {
      const o = JSON.parse(l);
      if (o.done) outcome = o;
      else onLine(o.line);
    });
    const reader = res.body.pipeThrough(new TextDecoderStream()).getReader();
    for (let r = await reader.read(); !r.done; r = await reader.read()) lines.push(r.value);
    lines.end();
    const done = outcome as { ok: boolean; message?: string; error?: string } | null;
    if (!done) throw new Error("The server stopped answering before the work finished.");
    if (!done.ok) throw new Error(done.error ?? "failed");
    return done.message ?? "";
  };
  return {
    readState: readServerState,
    readHistory: () => list("/api/history"),
    readHealth: (since) => list(since ? `/api/health?since=${since}` : "/api/health"),
    readAudit: async (limit = 20) => {
      const body = await getJson(`/api/audit?limit=${limit}`);
      if (!Array.isArray(body?.entries)) throw new Error("the server sent no audit entries");
      return body.entries as AuditEntry[];
    },
    loadConfig: () => getJson("/api/config"),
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
    addableRepos: (targetId) => list(`/api/repos/addable?target=${encodeURIComponent(targetId)}`),
    changeRepo: (change, onLine) => stream("/api/repos/change", change, onLine),
    hostRunnerStatus: () => getJson("/api/host-runner"),
    checkHostRunner: (input) => sendJson("/api/host-runner/check", "POST", input),
    addHostRunner: (input, onLine) => stream("/api/host-runner/add", input, onLine),
    removeHostRunner: (name, onLine) => stream("/api/host-runner/remove", { name }, onLine),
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

/** Whether this browser tab is looking around with sample data, from the first run's third choice. */
export let preview = false;

/** Decide where the data comes from. Called once, at start. */
export async function chooseSource() {
  // The browser version's preview makes everything up in the page, as the desktop demo does,
  // while the server keeps watching nothing. The desktop app ignores it.
  preview = !tauri && previewRequested(typeof sessionStorage === "undefined" ? null : sessionStorage);
  demo = preview
    ? "1"
    : tauri
      ? await tauri.core.invoke<string | null>("demo_mode").catch(() => null)
      : await serverDemo();
  // The server's demo answers its own API with fictional data, so the page keeps talking to it.
  source = preview || (tauri && demo) ? await demoSource() : !tauri ? serverSource() : await tauriSource(tauri);
  sourceChosen();
}

/** Look around with sample data, in this tab until it is closed or the preview is ended. */
export function startPreview() {
  sessionStorage.setItem(PREVIEW_KEY, "1");
  location.reload();
}

/** Back to the real (empty) setup. */
export function endPreview() {
  sessionStorage.removeItem(PREVIEW_KEY);
  location.reload();
}

export const readHistory = () => ready.then(() => source.readHistory());
export const readHealth = (since?: number) => ready.then(() => source.readHealth(since));
export const readAudit = (limit?: number) => ready.then(() => source.readAudit(limit));
export const saveConfig = (next: Config) => ready.then(() => source.saveConfig(next));
export const addableRepos = (targetId: string) => ready.then(() => source.addableRepos(targetId));
export const changeRepo = (change: RepoChange, onLine: (line: string) => void) =>
  ready.then(() => source.changeRepo(change, onLine));
export const hostRunnerStatus = () => ready.then(() => source.hostRunnerStatus());
export const checkHostRunner = (input: HostRunnerInput) => ready.then(() => source.checkHostRunner(input));
export const addHostRunner = (input: HostRunnerInput, onLine: (line: string) => void) =>
  ready.then(() => source.addHostRunner(input, onLine));
export const removeHostRunner = (name: string, onLine: (line: string) => void) =>
  ready.then(() => source.removeHostRunner(name, onLine));
