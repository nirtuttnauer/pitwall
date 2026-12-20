// The app's state, outside React: one object, replaced on every change. Components read it
// with useStore(); the other files in this folder change it with set().

import { useSyncExternalStore } from "react";
import { emptyConfig } from "../../config.js";
import { QUEUE_BESIDE, queueOnScreen } from "../../layout.js";
import type { Reason } from "../logic";
import { savedTheme } from "../theme";
import type {
  AuthorFilter,
  Config,
  HealthSample,
  HistoryRecord,
  LogView,
  Notify,
  RawState,
  Screen,
  Theme,
  WindowKey,
} from "../types";

/** Preferences kept in the browser's storage; unavailable storage (private mode) just means defaults. */
export const saved = {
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
  /** Whose jobs the wall shows: everyone's, or only people's, bots' or agents'. Saved. */
  authorFilter: AuthorFilter;
  screen: Screen;
  /** The target whose machine health the Machine screen shows (its first target when unset). */
  machine: string | null;
  /** Whether the queue is showing. Beside the page it is remembered per screen; as a drawer it starts closed. */
  queueOpen: boolean;
  /** The target being edited on the Settings screen: its index, or "new". */
  targetDialog: number | "new" | null;
  /** The kind of runners a new target starts as: a Kubernetes cluster over SSH, or plain runners read from GitHub. */
  newTargetSource: "ssh" | "github";
  theme: Theme;
  notify: Notify;
  log: LogView | null;
  /** Finished-job records, for estimates; refreshed every few minutes. */
  history: HistoryRecord[];
  /** Why the last history read failed, or null: Replay says so instead of "nothing yet". */
  historyError: string | null;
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
  /** A newer release. `url` (its page) is set in the browser version, which can't install it. */
  update: { version: string; busy: boolean; failed: boolean; url?: string } | null;
  /** The moment the Replay screen shows, when a link or a click chose one (it keeps its own after that). */
  replayAt: { day: number; t: number | null } | null;
  /** The desktop app installs a newer release by itself, when its window isn't in use. */
  autoUpdate: boolean;
  /** The last manual "check for updates". */
  updateCheck: "idle" | "checking" | "current" | "failed";
  demo: boolean;
  /** Looking around with sample data in the browser, from the first run's third choice. */
  preview: boolean;
  /** Whether notifications can be shown (see notify.ts). */
  notifyPermission: NotificationPermission | "unsupported";
}

// A plugin's page is kept too: the page waits for its plugin, and falls back to Now if it never comes.
const firstScreen: Screen = ((v) =>
  v === "insights" || v === "prs" || v === "replay" || v === "machine" || v.startsWith("x:") ? (v as Screen) : "now")(
  saved.get("pitwall:screen", "now"),
);

export let state: State = {
  data: null,
  skew: 0,
  config: emptyConfig() as Config,
  serverDown: false,
  configError: null,
  error: null,
  pending: {},
  armed: null,
  windowKey: saved.get("pitwall:window", "6h") === "24h" ? "24h" : "6h",
  authorFilter: ((v) => (v === "human" || v === "bot" || v === "agent" ? v : "all"))(
    saved.get("pitwall:authors", "all"),
  ),
  screen: firstScreen,
  machine: saved.get("pitwall:machine", "") || null,
  queueOpen: queueOnScreen(
    saved.get,
    firstScreen,
    typeof matchMedia === "function" && matchMedia(`(min-width: ${QUEUE_BESIDE}px)`).matches,
  ),
  targetDialog: null,
  newTargetSource: "ssh",
  theme: savedTheme(),
  notify: ((n) => (n === "failures" || n === "off" ? n : "all"))(saved.get("pitwall:notify", "all")),
  log: null,
  history: [],
  historyError: null,
  health: [],
  reasons: {},
  prs: { filter: "all", search: "", open: [], focus: null },
  queuePushes: {},
  followed: saved.get("pitwall:followed", "") || null,
  sweeping: false,
  shortcutsOpen: false,
  update: null,
  replayAt: null,
  autoUpdate: saved.get("pitwall:auto-update", "1") === "1",
  updateCheck: "idle",
  demo: false,
  preview: false,
  notifyPermission: typeof Notification !== "undefined" ? Notification.permission : "unsupported",
};

const listeners = new Set<() => void>();
export function set(patch: Partial<State>) {
  state = { ...state, ...patch };
  for (const f of listeners) f();
}
export const subscribe = (f: () => void) => {
  listeners.add(f);
  return () => {
    listeners.delete(f);
  };
};
/** The latest state, for code outside React (plugins). */
export const getState = () => state;
export function useStore(): State;
export function useStore<T>(select: (s: State) => T): T;
export function useStore<T = State>(select?: (s: State) => T): T {
  return useSyncExternalStore(subscribe, () => (select ? select(state) : (state as unknown as T)));
}
export const now = () => Date.now() + state.skew;

/** Show an error at the top of the screen for a few seconds. */
export function showError(error: string) {
  set({ error });
  setTimeout(() => {
    if (state.error === error) set({ error: null });
  }, 10_000);
}
