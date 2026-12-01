// shadcn switches themes with a .dark class; Pitwall follows the system unless told otherwise.
import { tauri } from "./tauri";
import type { Theme } from "./types";

const KEY = "pitwall:theme";
const system = matchMedia("(prefers-color-scheme: dark)");

export function savedTheme(): Theme {
  try {
    const t = localStorage.getItem(KEY);
    return t === "light" || t === "dark" ? t : "system";
  } catch {
    return "system";
  }
}

export function applyTheme(theme: Theme = savedTheme()) {
  document.documentElement.classList.toggle("dark", theme === "dark" || (theme === "system" && system.matches));
}

export function saveTheme(theme: Theme) {
  try {
    localStorage.setItem(KEY, theme);
  } catch {
    /* private mode */
  }
  applyTheme(theme);
}

applyTheme();
system.addEventListener("change", () => applyTheme());
// The menu bar panel is another window: it follows a change made in the main one.
window.addEventListener("storage", (e) => {
  if (e.key === KEY) applyTheme();
});
if (tauri) document.documentElement.classList.add("tauri");
