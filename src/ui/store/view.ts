// What is on screen and how: the screen, the time window, the queue, the appearance, and the
// Pull requests screen's own state. The lasting ones are saved between visits.

import { QUEUE_BESIDE, queueKey, queueOnScreen } from "../../layout.js";
import { changeKey } from "../changes";
import { saveTheme } from "../theme";
import type { AuthorFilter, Notify, Screen, Theme, WindowKey } from "../types";
import { resetChrome, sendPanel } from "./chrome";
import { setupNotifications } from "./notify";
import { demo } from "./source";
import { type State, saved, set, state } from "./state";

export function setWindow(windowKey: WindowKey) {
  saved.set("pitwall:window", windowKey);
  set({ windowKey });
  sendPanel(true);
}
/** Show only jobs by people, bots or agents on the wall ("all" for everyone's). */
export function setAuthorFilter(authorFilter: AuthorFilter) {
  saved.set("pitwall:authors", authorFilter);
  set({ authorFilter });
}
/** Whether the queue sits beside the page (wide windows) rather than in a drawer over it. */
export const queueBeside = () =>
  typeof matchMedia === "function" && matchMedia(`(min-width: ${QUEUE_BESIDE}px)`).matches;
/** Moving to a screen brings back the queue as it was last left on that screen. */
const onScreen = (screen: Screen) => ({ screen, queueOpen: queueOnScreen(saved.get, screen, queueBeside()) });

export function setScreen(screen: Screen) {
  if (demo !== "insights" && screen !== "settings") saved.set("pitwall:screen", screen);
  set(onScreen(screen));
}
/** Show a target's machine health: what a node in the sidebar opens. */
export function openMachine(target: string) {
  saved.set("pitwall:machine", target);
  if (demo !== "insights") saved.set("pitwall:screen", "machine");
  set({ ...onScreen("machine"), machine: target });
}
/** Replay a moment of history: a day, and a time in it (or its first job when null). */
export function openReplay(day: number, t: number | null = null) {
  if (demo !== "insights") saved.set("pitwall:screen", "replay");
  set({ ...onScreen("replay"), replayAt: { day, t } });
}
/** Open or close the queue. Beside the page the choice is kept for the screen it was made on; a drawer is not remembered. */
export function setQueueOpen(queueOpen: boolean, remember = queueBeside()) {
  if (remember) saved.set(queueKey(state.screen), queueOpen ? "open" : "closed");
  set({ queueOpen });
}
export const setShortcutsOpen = (shortcutsOpen: boolean) => set({ shortcutsOpen });
export const setTargetDialog = (targetDialog: State["targetDialog"]) => set({ targetDialog });
/** Go to Settings, optionally straight into adding a target of one kind (a Kubernetes cluster unless said). */
export const openSettings = (addTarget = false, newTargetSource: State["newTargetSource"] = "ssh") =>
  set({ ...onScreen("settings"), ...(addTarget ? { targetDialog: "new" as const, newTargetSource } : {}) });
export function setTheme(theme: Theme) {
  saveTheme(theme);
  set({ theme });
}
export function setNotify(notify: Notify) {
  saved.set("pitwall:notify", notify);
  set({ notify });
  // In a browser, turning them on is the moment to ask for permission.
  if (notify !== "off") setupNotifications(true);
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
  set({
    ...onScreen("prs"),
    prs: { filter: "all", search: "", open: [...new Set([...state.prs.open, key])], focus: key },
  });
}

export function setFollowed(followed: string | null) {
  saved.set("pitwall:followed", followed ?? "");
  set({ followed });
  // Following means a notification when the run ends, so ask now, from the click.
  if (followed) setupNotifications(true);
  resetChrome();
  sendPanel(true);
}
