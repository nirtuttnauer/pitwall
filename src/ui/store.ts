// App state and side effects, outside React. Picks a data source (the Tauri app, the
// browser server, or the demo), polls it, and exposes the actions the screens call.
// Components read it with useStore().

import { useSyncExternalStore } from "react";
import { emptyConfig, validateConfig } from "../config.js";
import { runAction } from "../actions.js";
import { runnerPodFor } from "../livelog.js";
import { failureReasons, healthLines, logSections, parseHealth, pruneHealth, REASON_LABEL } from "./logic";
import { kind, stepInfo, runMs } from "../model.js";
import { dur } from "../format.js";
import { saveTheme, savedTheme } from "./theme";
import type { Reason } from "./logic";
import { changeKey, changeName, groupChanges, startsIn, type Change } from "./changes";
import type {
  Config,
  HealthSample,
  HistoryRecord,
  Job,
  LogView,
  Model,
  Notify,
  RawState,
  Screen,
  Theme,
  WindowKey,
} from "./types";

export const tauri = window.__TAURI__;

const saved = {
  get: (k: string, d: string) => {
    try {
      return localStorage.getItem(k) ?? d;
    } catch {
      return d;
    }
  },
  set: (k: string, v: string) => {
    try {
      localStorage.setItem(k, v);
    } catch {
      /* private mode */
    }
  },
};

export interface State {
  data: RawState | null;
  /** The data source's clock minus ours (the demo shifts time). */
  skew: number;
  config: Config;
  serverDown: boolean;
  /** Why the saved targets could not be read, if they could not. */
  configError: string | null;
  error: string | null;
  /** "action:id" -> label while GitHub catches up. */
  pending: Record<string, string>;
  /** The cancel waiting for its second click. */
  armed: string | null;
  windowKey: WindowKey;
  screen: Screen;
  queueOpen: boolean;
  /** The target being edited on the Settings screen: its index, or "new". */
  targetDialog: number | "new" | null;
  theme: Theme;
  notify: Notify;
  log: LogView | null;
  /** Finished-job records, for estimates; refreshed every few minutes. */
  history: HistoryRecord[];
  /** The hosts' health samples, refreshed with history. */
  health: HealthSample[];
  /** Why failed jobs failed, where history and health can tell: job id -> "starved" | "flaky" | "broken". */
  reasons: Record<number, Reason>;
  /** The Pull requests screen: its filter, search and opened rows, kept while you are elsewhere. */
  prs: { filter: string; search: string; open: string[]; focus: string | null };
  /** Queue pushes opened or closed by hand, by run id. Untouched ones follow the default: only the head is open. */
  queuePushes: Record<number, boolean>;
  /** The pull request (or branch) being followed: a key from changeKey(), or null. */
  followed: string | null;
  /** Outdated runs are being cancelled. */
  sweeping: boolean;
  shortcutsOpen: boolean;
  update: { version: string; busy: boolean; failed: boolean } | null;
  /** The last manual "check for updates". */
  updateCheck: "idle" | "checking" | "current" | "failed";
  demo: boolean;
}

let state: State = {
  data: null,
  skew: 0,
  config: emptyConfig() as Config,
  serverDown: false,
  configError: null,
  error: null,
  pending: {},
  armed: null,
  windowKey: saved.get("pitwall:window", "6h") === "24h" ? "24h" : "6h",
  screen: ((v) => (v === "insights" || v === "prs" ? v : "now"))(saved.get("pitwall:screen", "now")),
  queueOpen: saved.get("pitwall:rail", "open") === "open",
  targetDialog: null,
  theme: savedTheme(),
  notify: ((n) => (n === "failures" || n === "off" ? n : "all"))(saved.get("pitwall:notify", "all")),
  log: null,
  history: [],
  health: [],
  reasons: {},
  prs: { filter: "all", search: "", open: [], focus: null },
  queuePushes: {},
  followed: saved.get("pitwall:followed", "") || null,
  sweeping: false,
  shortcutsOpen: false,
  update: null,
  updateCheck: "idle",
  demo: false,
};

const listeners = new Set<() => void>();
function set(patch: Partial<State>) {
  state = { ...state, ...patch };
  for (const f of listeners) f();
}
const subscribe = (f: () => void) => {
  listeners.add(f);
  return () => {
    listeners.delete(f);
  };
};
export const useStore = () => useSyncExternalStore(subscribe, () => state);
export const now = () => Date.now() + state.skew;

// ---------- Data source ----------
// In the Tauri app the poller runs in this page, with Rust doing SSH, `gh` and the config
// file. In a browser, server.js runs the poller and the page talks to its /api endpoints.

export type Action = "rerunJob" | "rerunFailed" | "cancelRun";
type ActionRequest = { action: Action; repo: string; id: number };
interface Source {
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

let demo: string | null = null;
let source: Source;
// Screens can ask for data before the source is chosen (the app opens on the screen it was
// left on), so everything that uses it waits for this.
let sourceChosen!: () => void;
const ready = new Promise<void>((resolve) => {
  sourceChosen = resolve;
});

async function demoSource(): Promise<Source> {
  // Fictional data (PITWALL_DEMO): no ssh, no GitHub, nothing saved.
  const d = await import("../demo.js");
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

async function tauriSource(): Promise<Source> {
  const { invoke } = tauri.core;
  const { createPoller } = await import("../poller.js");
  const { parseLines, toLines, prune } = await import("../history.js");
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
  const poller: any = createPoller({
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
  } as any);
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

/** Pick the data source, load the targets and start polling. Call once. */
export async function start() {
  demo = tauri ? await tauri.core.invoke("demo_mode").catch(() => null) : null;
  source = demo ? await demoSource() : tauri ? await tauriSource() : serverSource();
  sourceChosen();
  // If the saved targets can't be read, say so: starting empty in silence would invite saving over them.
  const config = await source.loadConfig().catch((e) => {
    set({ configError: String(e?.message ?? e) });
    return emptyConfig() as Config;
  });
  // With nothing to watch yet, start on Settings with a blank target open.
  const first = !config.targets.length ? { screen: "settings" as Screen, targetDialog: "new" as const } : {};
  set({ config, demo: !!demo, ...first, ...(demo === "insights" ? { screen: "insights" as Screen } : {}) });
  source.begin?.();
  const loadHistory = () =>
    Promise.all([source.readHistory(), source.readHealth()])
      .then(([history, health]) =>
        set({ history, health, reasons: Object.fromEntries(failureReasons(history, health)) }),
      )
      .catch(() => {});
  loadHistory();
  setInterval(loadHistory, 5 * 60_000);
  setupNotifications();
  checkForUpdate();
  setInterval(checkForUpdate, 6 * 3600_000);
  if (tauri)
    tauri.event.listen("pitwall:panel-ready", () => {
      lastPanel = "";
      sendPanel();
    });
  poll();
}

async function poll() {
  try {
    const data = await source.readState();
    set({ data, skew: data.now - Date.now(), serverDown: false });
    sendPanel();
    notifyFinished(data);
  } catch {
    set({ serverDown: true });
  }
  setTimeout(poll, tauri ? 1000 : 3000);
}

export const readHistory = () => ready.then(() => source.readHistory());
export const readHealth = () => ready.then(() => source.readHealth());
export const saveConfig = (next: Config) => ready.then(() => source.saveConfig(next));

// ---------- Preferences ----------

export function setWindow(windowKey: WindowKey) {
  saved.set("pitwall:window", windowKey);
  set({ windowKey });
  lastPanel = "";
  sendPanel();
}
export function setScreen(screen: Screen) {
  if (demo !== "insights" && screen !== "settings") saved.set("pitwall:screen", screen);
  set({ screen });
}
export function setQueueOpen(queueOpen: boolean, remember = true) {
  if (remember) saved.set("pitwall:rail", queueOpen ? "open" : "closed");
  set({ queueOpen });
}
export const setShortcutsOpen = (shortcutsOpen: boolean) => set({ shortcutsOpen });
export const setTargetDialog = (targetDialog: State["targetDialog"]) => set({ targetDialog });
/** Go to Settings, optionally straight into adding a target. */
export const openSettings = (addTarget = false) =>
  set({ screen: "settings", ...(addTarget ? { targetDialog: "new" as const } : {}) });
export function setTheme(theme: Theme) {
  saveTheme(theme);
  set({ theme });
}
export function setNotify(notify: Notify) {
  saved.set("pitwall:notify", notify);
  set({ notify });
}

// ---------- Actions: re-run, cancel, log ----------

const PENDING_LABEL: Record<Action, string> = {
  rerunJob: "Re-queued",
  rerunFailed: "Re-queued",
  cancelRun: "Cancelling…",
};
const FAILED_TO: Record<Action, string> = {
  rerunJob: "re-run that job",
  rerunFailed: "re-run the failed jobs",
  cancelRun: "cancel that run",
};
let armTimer: ReturnType<typeof setTimeout>;

function dropPending(key: string) {
  const { [key]: _gone, ...pending } = state.pending;
  set({ pending });
}

export async function act(action: Action, repo: string, id: number) {
  const key = `${action}:${id}`;
  // Cancelling takes two clicks; the first arms the button for a few seconds.
  if (action === "cancelRun" && state.armed !== key) {
    clearTimeout(armTimer);
    armTimer = setTimeout(() => set({ armed: null }), 4000);
    return set({ armed: key });
  }
  set({ armed: null, error: null, pending: { ...state.pending, [key]: PENDING_LABEL[action] } });
  try {
    await source.doAction({ action, repo, id });
    setTimeout(() => dropPending(key), 20_000); // by then the poll shows the real state
  } catch (e: any) {
    dropPending(key);
    showError(`Couldn't ${FAILED_TO[action]}: ${String(e?.message ?? e)}`);
  }
}

function showError(error: string) {
  set({ error });
  setTimeout(() => {
    if (state.error === error) set({ error: null });
  }, 10_000);
}

const LIVE_EVERY = 6000;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const findJob = (id: number) =>
  state.data
    ? Object.values(state.data.jobs)
        .flat()
        .find((j) => j.id === id)
    : undefined;

/** Open a job's log. A running job is read live from its runner and refreshed until it ends. */
export async function openLog(job: Job) {
  const failed = job.steps?.find((s) => s.conclusion === "failure")?.name;
  const view: LogView = {
    jobId: job.id,
    live: job.kind === "running",
    title: `${job.repo} · ${job.name}`,
    sub: [job.branch, failed && `failed at ${failed}`].filter(Boolean).join(" · "),
    url: job.url,
    sections: null,
    error: null,
  };
  set({ log: view });
  const showing = () => state.log?.jobId === view.jobId && state.log.live === view.live;
  try {
    if (!view.live) {
      const text = await source.fetchLog(job.repoFull, job.id);
      if (showing()) set({ log: { ...view, sections: logSections(text, job.steps ?? []) } });
      return;
    }
    while (showing()) {
      // The job's steps move on while we watch, so read them fresh each time.
      // Nobody is looking: don't make the runner's host do the work.
      if (document.hidden) {
        await sleep(1000);
        continue;
      }
      const fresh = findJob(job.id);
      if (fresh && fresh.status !== "in_progress") return openLog({ ...job, ...fresh, kind: kind(fresh) } as Job); // finished: show GitHub's full log
      const text = await source.fetchLiveLog(job.id);
      if (!showing()) return;
      set({ log: { ...view, sections: logSections(text, fresh?.steps ?? job.steps ?? []) } });
      await sleep(LIVE_EVERY);
    }
  } catch (e: any) {
    if (showing()) set({ log: { ...view, sections: state.log?.sections ?? null, error: String(e?.message ?? e) } });
  }
}
export const closeLog = () => set({ log: null });

/** Cancel every outdated run, one at a time, then let the next poll show the shorter queue. */
export async function sweep(runs: { repoFull: string; runId: number }[]) {
  set({ sweeping: true, error: null });
  let failed = 0,
    reason = "";
  for (const r of runs) {
    try {
      await source.doAction({ action: "cancelRun", repo: r.repoFull, id: r.runId });
    } catch (e: any) {
      failed++;
      reason = String(e?.message ?? e);
    }
  }
  set({ sweeping: false });
  if (failed) showError(`Couldn't cancel ${failed} of ${runs.length} outdated runs: ${reason}`);
}

export const setQueuePush = (runId: number, open: boolean) =>
  set({ queuePushes: { ...state.queuePushes, [runId]: open } });
export const setPrs = (patch: Partial<State["prs"]>) => set({ prs: { ...state.prs, ...patch } });
export function togglePr(key: string) {
  const open = state.prs.open.includes(key) ? state.prs.open.filter((k) => k !== key) : [...state.prs.open, key];
  setPrs({ open });
}
/** Jump to a pull request from anywhere: its row is shown, opened and scrolled to. */
export function openPullRequest(job: { repoFull: string; pr?: number | null; branch: string }) {
  const key = changeKey(job);
  set({ screen: "prs", prs: { filter: "all", search: "", open: [...new Set([...state.prs.open, key])], focus: key } });
}

/** The newest job GitHub still lists for a repo and job name (optionally only failed ones), for opening its log. */
export function latestJob(repoFull: string, name: string, failedOnly = false): Job | null {
  const j = (state.data?.jobs[repoFull] ?? []).find(
    (x) => x.name === name && x.startedAt && x.completedAt && (!failedOnly || kind(x) === "failure"),
  );
  return j ? ({ ...j, repoFull, repo: repoFull.split("/")[1], kind: kind(j) } as Job) : null;
}

export function setFollowed(followed: string | null) {
  saved.set("pitwall:followed", followed ?? "");
  set({ followed });
  lastChrome = "";
  lastPanel = "";
  sendPanel();
}

/** Open a link in the default browser; inside the app a plain link would load in the window. */
export function openExternal(e: { preventDefault: () => void }, url: string) {
  if (!tauri) return;
  e.preventDefault();
  tauri.core.invoke("plugin:opener|open_url", { url });
}

// ---------- Menu bar: title, right-click menu, panel (app only) ----------

/** The followed pull request with its latest run, if it still has jobs GitHub lists. */
export function followedChange(m: Model, followed: string | null): Change | null {
  if (!followed) return null;
  return groupChanges(m.activeRepos.flatMap((r) => r.jobs)).find((c) => c.key === followed) ?? null;
}

/** Where the followed pull request stands, in a few words: for the menu bar and the panel. */
export function followedStatus(m: Model, c: Change, now: number): string {
  const run = c.runs[0];
  if (run.kind === "running") return "running";
  if (run.kind !== "queued") return { failure: "failed", success: "passed", cancelled: "cancelled" }[run.kind];
  // Its place among the waiting pushes, and when its first job should start.
  const queue = m.targets.flatMap((T) => T.queue.map((q) => ({ q, busy: T.runningCount >= T.slots })));
  const pushes = [...new Set(queue.map((x) => x.q.job.runId))];
  const first = queue.filter((x) => x.q.job.runId === run.id).sort((a, b) => a.q.startsAt - b.q.startsAt)[0];
  const place = pushes.indexOf(run.id) + 1;
  return first ? `${place} of ${pushes.length} · ${startsIn(first.q, now, first.busy)}` : "waiting";
}

const followedTitle = (m: Model) => {
  const c = followedChange(m, state.followed);
  return c ? `${changeName(c)} · ${followedStatus(m, c, now()).replace(/ · in /, " · ")}`.slice(0, 24) : null;
};

let lastChrome = "";
/** The window title, Dock badge and menu bar item follow the queue. */
export function updateChrome(m: Model) {
  if (!tauri) return;
  const runningJobs = m.targets
    .flatMap((T) => T.nodes.flatMap((n) => n.bays))
    .flatMap((b) => (b.job ? [`▶ ${b.job.repo} · ${b.job.name}`] : []));
  const queuedJobs = m.targets.flatMap((T) => T.queue).map((q) => `◦ ${q.job.repo} · ${q.job.name}`);
  const lines = [
    ...runningJobs,
    ...queuedJobs.slice(0, 6),
    ...(queuedJobs.length > 6 ? [`+ ${queuedJobs.length - 6} more queued`] : []),
  ];
  const follow = followedTitle(m);
  const key = `${m.runningCount}/${m.queueCount}/${follow}/${lines.join("|")}`;
  if (key === lastChrome) return;
  lastChrome = key;
  const active = m.runningCount || m.queueCount;
  tauri.core
    .invoke("update_tray", {
      title: follow ?? (active ? `${m.runningCount} · ${m.queueCount}` : ""),
      lines: lines.length ? lines : ["Nothing running"],
    })
    .catch(() => {});
  const win = tauri.window.getCurrentWindow();
  win.setTitle(active ? `Pitwall · ${m.runningCount} running · ${m.queueCount} queued` : "Pitwall").catch(() => {});
  win.setBadgeCount(m.queueCount || undefined).catch(() => {});
}

export interface PanelPayload {
  data: RawState;
  windowKey: WindowKey;
  skew: number;
  followed: string | null;
}

let lastPanel = "";
/** Feed the menu bar panel whenever a target or GitHub has fresh data. */
function sendPanel() {
  const { data, windowKey, skew } = state;
  if (!tauri || !data) return;
  const key = `${windowKey}|${state.followed}|${data.github.checkedAt}|${data.targets.map((T) => T.checkedAt).join(",")}`;
  if (key === lastPanel) return;
  lastPanel = key;
  const payload: PanelPayload = { data, windowKey, skew, followed: state.followed };
  tauri.event.emitTo("panel", "pitwall:panel", payload).catch(() => {});
}

// ---------- Notifications (app only) ----------
// One per job that finishes while the app watches it run. History never notifies.

const lastKind = new Map<number, string>(); // job id -> kind at the previous poll
let notifyReady = false;

async function setupNotifications() {
  if (!tauri) return;
  try {
    let granted = await tauri.core.invoke("plugin:notification|is_permission_granted");
    if (!granted) granted = (await tauri.core.invoke("plugin:notification|request_permission")) === "granted";
    notifyReady = !!granted;
  } catch {
    notifyReady = false;
  }
}

let followedWas: string | null = null; // "<run id>:<state>" of the followed pull request at the previous poll

function notifyFinished(data: RawState) {
  if (!tauri || !data.github.checkedAt) return;
  const first = lastKind.size === 0;
  const notify = (title: string, body: string) =>
    tauri.core.invoke("plugin:notification|notify", { options: { title, body } }).catch(() => {});

  // The followed pull request gets one notification for its whole run, not one per job.
  const all = Object.entries(data.jobs).flatMap(([full, jobs]) =>
    jobs.map((j) => ({ ...j, repoFull: full, repo: full.split("/")[1], kind: kind(j) }) as Job),
  );
  const followed = state.followed ? groupChanges(all).find((c) => c.key === state.followed) : undefined;
  const run = followed?.runs[0];
  const quiet = new Set(run?.jobs.map((j) => j.id));
  if (followed && run) {
    const was = followedWas,
      is = `${run.id}:${run.kind}`;
    followedWas = is;
    const wasActive = was === `${run.id}:running` || was === `${run.id}:queued`;
    if (
      !first &&
      notifyReady &&
      wasActive &&
      (run.kind === "success" || run.kind === "failure" || run.kind === "cancelled")
    ) {
      const failed = run.jobs.filter((j) => j.kind === "failure").map((j) => j.name);
      notify(
        `${{ success: "Passed", failure: "Failed", cancelled: "Cancelled" }[run.kind]}: ${followed.repo} ${changeName(followed)}`,
        failed.length ? `Failed: ${failed.join(", ")}` : run.title,
      );
    }
  }

  for (const [full, jobs] of Object.entries(data.jobs)) {
    for (const j of jobs) {
      const k = kind(j),
        prev = lastKind.get(j.id);
      lastKind.set(j.id, k);
      if (quiet.has(j.id)) continue;
      if (first || !notifyReady || state.notify === "off" || !(prev === "running" || prev === "queued")) continue;
      if (k !== "failure" && !(k === "success" && state.notify === "all")) continue;
      const failedAt = stepInfo(j)?.failed;
      // The reason, if the history so far and the host's health can already tell.
      const record: HistoryRecord = {
        id: j.id,
        repo: full,
        name: j.name,
        branch: j.branch,
        sha: j.sha ?? null,
        target: j.targetId,
        result: j.conclusion,
        failed: failedAt ?? null,
        created: Date.parse(j.createdAt),
        started: Date.parse(j.startedAt ?? ""),
        completed: Date.parse(j.completedAt ?? ""),
      };
      const why = k === "failure" ? failureReasons([...state.history, record], state.health).get(j.id) : undefined;
      tauri.core
        .invoke("plugin:notification|notify", {
          options: {
            title: `${k === "success" ? "Passed" : "Failed"}: ${full.split("/")[1]} · ${j.name}`,
            body:
              k === "failure" && failedAt
                ? `Failed at ${failedAt}${why ? ` (${REASON_LABEL[why]})` : ""} · ${j.branch}`
                : `${j.branch} · ran ${dur(runMs(j))}`,
          },
        })
        .catch(() => {});
    }
  }
}

// ---------- Updates (app only) ----------
// Checks GitHub Releases at start and every 6 hours; installing is always the user's click.

async function checkForUpdate() {
  if (!tauri || demo) return false;
  try {
    const version = await tauri.core.invoke("check_update");
    set({ update: version ? { version, busy: false, failed: false } : null });
    return true;
  } catch {
    return false; // offline, or no release published yet
  }
}

/** The "Check for updates" button: the same check, with its outcome shown. */
export async function checkNow() {
  set({ updateCheck: "checking" });
  set({ updateCheck: (await checkForUpdate()) ? "current" : "failed" });
}

export async function installUpdate() {
  if (!state.update) return;
  set({ update: { ...state.update, busy: true, failed: false } });
  try {
    await tauri.core.invoke("install_update"); // restarts the app when done
  } catch (e: any) {
    set({ update: { ...state.update, busy: false, failed: true } });
    showError(`Couldn't update: ${String(e?.message ?? e)}`);
  }
}
