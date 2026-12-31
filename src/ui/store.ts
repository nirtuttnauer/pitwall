// The store: the app's state and everything that changes it, outside React. This file is
// the one the screens import from; the parts live in ./store/. It also holds the start-up
// wiring: choose a data source, load the targets, then poll.

import { errorText } from "@/lib/utils";
import { emptyConfig } from "../config.js";
import { sameState } from "../state-feed.js";
import { failureReasons, parseReplayHash } from "./logic";
import { sendPanel } from "./store/chrome";
import { notifyFinished, notifyTargets, setupNotifications } from "./store/notify";
import { chooseSource, demo, preview, source } from "./store/source";
import { getState, set } from "./store/state";
import { checkForUpdate } from "./store/updates";
import { openReplay } from "./store/view";
import { tauri } from "./tauri";
import type { Config, Screen } from "./types";

export { act, closeLog, latestJob, openExternal, openLog, sweep } from "./store/actions";
export { type PanelPayload, updateChrome } from "./store/chrome";
export { setupNotifications } from "./store/notify";
export { type Action, endPreview, readAudit, readHealth, readHistory, saveConfig, startPreview } from "./store/source";
export { now, type State, saved, useStore } from "./store/state";
export { checkNow, installUpdate, setAutoUpdate } from "./store/updates";
export {
  openMachine,
  openPullRequest,
  openSettings,
  setAuthorFilter,
  setFollowed,
  setNotify,
  setPrs,
  setQueueOpen,
  setQueuePush,
  setScreen,
  setShortcutsOpen,
  setTargetDialog,
  setTheme,
  setWindow,
  togglePr,
} from "./store/view";
export { tauri };

/** Pick the data source, load the targets and start polling. Call once. */
export async function start() {
  await chooseSource();
  // If the saved targets can't be read, say so: starting empty in silence would invite saving over them.
  const config = await source.loadConfig().catch((e) => {
    set({ configError: errorText(e) });
    return emptyConfig() as Config;
  });
  // With nothing to watch yet, start on Now, where the first run offers its three ways in.
  const first = !config.targets.length ? { screen: "now" as Screen } : {};
  set({ config, demo: !!demo, preview, ...first, ...(demo === "insights" ? { screen: "insights" as Screen } : {}) });
  // A shared replay link ("#replay=2026-12-10T14:32") opens that moment.
  const at = parseReplayHash(location.hash);
  if (at) openReplay(at.day, at.t);
  source.begin?.();
  const loadHistory = () =>
    Promise.all([source.readHistory(), source.readHealth()])
      .then(([history, health]) =>
        set({
          history,
          health,
          historyError: null,
          reasons: Object.fromEntries(failureReasons(history, health)),
        }),
      )
      .catch((e) => set({ historyError: errorText(e) }));
  loadHistory();
  setInterval(loadHistory, 5 * 60_000);
  setupNotifications();
  checkForUpdate();
  setInterval(checkForUpdate, 3600_000);
  // The menu bar panel asks for what we have when it opens.
  tauri?.event.listen("pitwall:panel-ready", () => sendPanel(true));
  poll();
}

// How often to read the state. The desktop app reads its own memory, so it can afford every
// second; the browser asks the server. A hidden tab still polls (notifications depend on it),
// just less often, and catches up the moment it is shown again.
const EVERY = tauri ? 1000 : 2000;
const HIDDEN_EVERY = 10_000;
let failures = 0;
let timer: ReturnType<typeof setTimeout> | undefined;
let polling = false;

async function poll() {
  if (polling) return;
  polling = true;
  clearTimeout(timer);
  try {
    const data = await source.readState();
    failures = 0;
    const nextSkew = data.now - Date.now();
    const curSkew = getState().skew;
    const skew = Math.abs(nextSkew - curSkew) > 1000 ? nextSkew : curSkew;
    const cur = getState();
    // Nothing new: leave the screen alone. The desktop app's poller changes its state in place,
    // so there it can't be told this way.
    if (tauri || !sameState(cur.data, data)) set({ data, skew, serverDown: false });
    else if (skew !== cur.skew || cur.serverDown) set({ skew, serverDown: false });
    sendPanel();
    // Sample data's made-up jobs mustn't pop up as real notifications.
    if (!preview) {
      notifyFinished(data);
      notifyTargets(data);
    }
  } catch {
    // One missed answer is a blip (a restart, a busy machine); two in a row is news.
    if (++failures >= 2) set({ serverDown: true });
  } finally {
    polling = false;
  }
  timer = setTimeout(poll, document.hidden ? HIDDEN_EVERY : EVERY);
}

document.addEventListener("visibilitychange", () => {
  if (!document.hidden) poll();
});
// Back online (or the laptop woke up): don't wait out the timer.
window.addEventListener("online", () => poll());
