// Updates (desktop app only): checks GitHub Releases at start and every 6 hours.
// Installing is always the user's click.

import { errorText } from "@/lib/utils";
import { tauri } from "../tauri";
import { set, showError, state } from "./state";

export async function checkForUpdate() {
  if (!tauri || state.demo) return false;
  try {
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
  set({ updateCheck: (await checkForUpdate()) ? "current" : "failed" });
}

export async function installUpdate() {
  if (!state.update) return;
  set({ update: { ...state.update, busy: true, failed: false } });
  try {
    await tauri?.core.invoke("install_update"); // restarts the app when done
  } catch (e) {
    set({ update: { ...state.update, busy: false, failed: true } });
    showError(`Couldn't update: ${errorText(e)}`);
  }
}
