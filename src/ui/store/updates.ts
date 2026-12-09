// Updates. The desktop app checks GitHub Releases at start and every 6 hours and installs a
// signed update on the user's click. The browser version's server does the checking (see
// src/updates.js); the page shows what it found and links the release, since updating there
// means a new image or a `git pull`.

import { errorText } from "@/lib/utils";
import { tauri } from "../tauri";
import { set, showError, state } from "./state";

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
    set({ update: version ? { version, busy: false, failed: false } : null });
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

export async function installUpdate() {
  if (!state.update || !tauri) return;
  set({ update: { ...state.update, busy: true, failed: false } });
  try {
    await tauri.core.invoke("install_update"); // restarts the app when done
  } catch (e) {
    set({ update: { ...state.update, busy: false, failed: true } });
    showError(`Couldn't update: ${errorText(e)}`);
  }
}
