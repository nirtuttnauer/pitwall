// Updates. Every merge to main is released (tag-release.yml), so the desktop app checks GitHub
// Releases at start and every hour. It installs a signed update on the user's click or, with
// "Install updates automatically" on (the default), by itself the next time its window is
// hidden or loses focus, so a restart never interrupts someone reading it. The browser
// version's server does the checking (see src/updates.js); the page shows what it found and
// links the release, since updating there means a new image or a `git pull`.

import { errorText } from "@/lib/utils";
import { tauri } from "../tauri";
import { saved, set, showError, state } from "./state";

type Info = { update?: { version: string; url: string } | null; updateChecked?: boolean };

/** Take what the browser version's server knows. False if it hasn't reached GitHub yet. */
function fromServer(info: Info) {
  const u = info.update;
  set({ update: u ? { version: u.version, url: u.url, busy: false, failed: false } : null });
  return !!info.updateChecked;
}

export async function checkForUpdate(force = false) {
  if (state.demo) return false;
  try {
    if (!tauri) {
      const res = await fetch(force ? "/api/check-update" : "/api/info", {
        method: force ? "POST" : "GET",
        cache: "no-store",
      });
      return res.ok && fromServer(await res.json());
    }
    const version = await tauri.core.invoke<string | null>("check_update");
    if (version && state.update?.version === version) return true; // keep busy/failed as they are
    set({ update: version ? { version, busy: false, failed: false } : null });
    if (version) installWhenIdle();
    return true;
  } catch {
    return false; // offline, or no release published yet
  }
}

/** The "Check for updates" button: the same check, with its outcome shown. */
export async function checkNow() {
  set({ updateCheck: "checking" });
  set({ updateCheck: (await checkForUpdate(true)) ? "current" : "failed" });
}

/** Whether the window is out of the way: hidden (menu bar only), minimized or behind another app. */
const idle = () => document.hidden || !document.hasFocus();
let waiting = false;

/** With automatic updates on, install now if the window isn't in use, or as soon as it isn't. */
export function installWhenIdle() {
  if (!tauri || !state.autoUpdate || !state.update || state.update.busy || state.update.failed) return;
  if (idle()) {
    installUpdate();
    return;
  }
  if (waiting) return;
  waiting = true;
  const later = () => {
    if (!idle()) return;
    waiting = false;
    document.removeEventListener("visibilitychange", later);
    window.removeEventListener("blur", later);
    installWhenIdle();
  };
  document.addEventListener("visibilitychange", later);
  window.addEventListener("blur", later);
}

export function setAutoUpdate(on: boolean) {
  saved.set("pitwall:auto-update", on ? "1" : "0");
  set({ autoUpdate: on });
  if (on) installWhenIdle();
}

export async function installUpdate() {
  if (!state.update || !tauri || state.update.busy) return;
  set({ update: { ...state.update, busy: true, failed: false } });
  try {
    await tauri.core.invoke("install_update"); // restarts the app when done
  } catch (e) {
    set({ update: { ...state.update, busy: false, failed: true } });
    showError(`Couldn't update: ${errorText(e)}`);
  }
}
