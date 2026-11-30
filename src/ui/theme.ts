// shadcn switches themes with a .dark class; Pitwall follows the system setting.
const dark = matchMedia("(prefers-color-scheme: dark)");
const apply = () => document.documentElement.classList.toggle("dark", dark.matches);
apply();
dark.addEventListener("change", apply);
if (window.__TAURI__) document.documentElement.classList.add("tauri");
