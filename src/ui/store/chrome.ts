// The app's chrome outside the page: the window title, the Dock badge, the menu bar item
// with its right-click menu, and the feed for the menu bar panel. In a browser, the tab's
// title and icon stand in for the first two.

import { changeName, followedChange, followedStatus } from "../changes";
import { setFaviconBadge } from "../favicon";
import { tauri } from "../tauri";
import type { Model, RawState, WindowKey } from "../types";
import { now, state } from "./state";

const followedTitle = (m: Model) => {
  const c = followedChange(m, state.followed);
  return c ? `${changeName(c)} · ${followedStatus(m, c, now()).replace(/ · in /, " · ")}`.slice(0, 24) : null;
};

let lastChrome = "";
/** Forget what was last sent, so the next update goes out even if nothing else changed. */
export const resetChrome = () => {
  lastChrome = "";
};
/** The window title, Dock badge and menu bar item follow the queue. */
export function updateChrome(m: Model) {
  if (!tauri) return updateTab(m);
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

function updateTab(m: Model) {
  const follow = followedTitle(m);
  const active = m.runningCount || m.queueCount;
  const title = follow
    ? `${follow} · Pitwall`
    : active
      ? `${m.runningCount} running · ${m.queueCount} queued · Pitwall`
      : "Pitwall";
  const key = `${title}/${m.queueCount}`;
  if (key === lastChrome) return;
  lastChrome = key;
  document.title = state.demo ? `${title} (demo)` : title;
  setFaviconBadge(m.queueCount);
}

export interface PanelPayload {
  data: RawState;
  windowKey: WindowKey;
  skew: number;
  followed: string | null;
}

let lastPanel = "";
/** Feed the menu bar panel whenever a target or GitHub has fresh data (or, forced, right now). */
export function sendPanel(force = false) {
  const { data, windowKey, skew } = state;
  if (!tauri || !data) return;
  const key = `${windowKey}|${state.followed}|${data.github.checkedAt}|${data.targets.map((T) => T.checkedAt).join(",")}`;
  if (key === lastPanel && !force) return;
  lastPanel = key;
  const payload: PanelPayload = { data, windowKey, skew, followed: state.followed };
  tauri.event.emitTo("panel", "pitwall:panel", payload).catch(() => {});
}
