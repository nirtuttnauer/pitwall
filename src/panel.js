// The menu bar panel. It does no polling of its own: the main window sends the rendered
// headline, stats and timeline, and this page keeps their clocks ticking.

import { tick } from "./views.js";

const { event, core, window: win, dpi } = window.__TAURI__;
const root = document.getElementById("panel");
const $ = (id) => document.getElementById(id);
let skew = 0; // the main window's clock minus ours (the demo shifts time)

function fit() {
  const h = Math.ceil(root.getBoundingClientRect().height);
  win.getCurrentWindow().setSize(new dpi.LogicalSize(420, h)).catch(() => {});
}

await event.listen("pitwall:panel", ({ payload }) => {
  skew = payload.skew;
  $("p-window").textContent = `last ${payload.window}`;
  $("p-hero").innerHTML = payload.hero;
  $("p-metrics").innerHTML = payload.metrics;
  $("p-timeline").innerHTML = payload.timeline;
  tick(root, Date.now() + skew);
  fit();
});
setInterval(() => tick(root, Date.now() + skew), 1000);
$("p-open").addEventListener("click", () => core.invoke("open_main"));
document.addEventListener("keydown", (e) => { if (e.key === "Escape") win.getCurrentWindow().hide(); });
event.emit("pitwall:panel-ready"); // ask the main window for what it has now
