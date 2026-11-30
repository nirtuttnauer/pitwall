// Pitwall page: picks a data source, builds the model, and patches each section.

import { buildModel, kind, stepInfo, runMs } from "./model.js";
import { dur } from "./format.js";
import * as view from "./views.js";
import { emptyConfig, validateConfig } from "./config.js";
import { initSettings, openSettings } from "./settings.js";

const $ = (id) => document.getElementById(id);
const store = {
  get: (k, d) => { try { return localStorage.getItem(k) ?? d; } catch { return d; } },
  set: (k, v) => { try { localStorage.setItem(k, v); } catch {} },
};

let data = null;
let skew = 0;
let windowKey = store.get("pitwall:window", "6h");
const open = new Set();
const showAll = new Set();
const now = () => Date.now() + skew;

// ---------- Data source + config ----------
// In the Tauri app the poller runs here, with Rust doing SSH, `gh` and the config file.
// In a browser, server.js runs the poller and this page talks to its /api endpoints.

const tauri = window.__TAURI__;
let config = emptyConfig();
let readState, loadConfig, saveConfig;

if (tauri) {
  document.documentElement.classList.add("tauri");
  const { invoke } = tauri.core;
  const { createPoller } = await import("./poller.js");
  const poller = createPoller({
    piSnapshot: (hosts) => invoke("pi_snapshot", { hosts }),
    ghToken: () => invoke("gh_token"),
    getConfig: () => config,
  });
  loadConfig = async () => validateConfig(await invoke("load_config")).config;
  saveConfig = async (next) => {
    await invoke("save_config", { config: next });
    config = next;
    poller.reload();
  };
  readState = async () => ({ ...poller.state, now: Date.now() });
  config = await loadConfig().catch(() => emptyConfig());
  poller.start();
} else {
  loadConfig = async () => (await fetch("/api/config", { cache: "no-store" })).json();
  saveConfig = async (next) => {
    const res = await fetch("/api/config", {
      method: "PUT",
      headers: { "Content-Type": "application/json", "X-Pitwall": "1" },
      body: JSON.stringify(next),
    });
    const body = await res.json();
    if (!res.ok) throw body.errors ? { errors: body.errors } : new Error(body.error ?? `server ${res.status}`);
    config = body;
  };
  readState = async () => {
    const res = await fetch("/api/state", { cache: "no-store" });
    if (!res.ok) throw new Error(`server ${res.status}`);
    return res.json();
  };
  config = await loadConfig().catch(() => emptyConfig());
}

initSettings($("settings"), saveConfig);
const showSettings = () => openSettings(config, { addFirst: true });
if (!config.targets.length) showSettings();

// ---------- Rendering ----------

/** Replace a section's HTML only when it changed, so hover and focus survive. */
function patch(el, html) {
  if (el._html === html) return;
  el._html = html;
  el.innerHTML = html;
  view.tick(el, now());
}

function render() {
  if (!data) return;
  const t = now();
  const m = buildModel(data, t, view.windowMs(windowKey));
  const { github } = data;

  // Connection
  patch($("links"), view.links(m, github));
  const errs = !github.ok && github.checkedAt ? [github.error] : github.warning ? [github.warning] : [];
  patch($("alert"), errs.map((e) => `<p>${e.replace(/[<>&]/g, "")}</p>`).join(""));
  $("alert").hidden = !errs.length;

  // Sections
  $("bay-count").textContent = m.targets.length ? `${m.runningCount} of ${m.totalSlots} busy` : "";
  patch($("fleet"), view.fleet(m));
  $("queue-count").textContent = m.queueCount ? `${m.queueCount} waiting` : "";
  $("queue-badge").textContent = m.queueCount || "";
  patch($("queue"), view.queue(m));
  patch($("windows"), view.activityHead(windowKey));
  const tl = $("timeline");
  if (!github.checkedAt) {
    // First GitHub fetch still running: show placeholders, not zeros.
    patch($("metrics"), view.skeleton.stats());
    patch(tl, view.skeleton.timeline(Math.min(m.totalSlots, 4)));
    tl._sig = null;
    patch($("repos"), view.skeleton.repos());
  } else {
    patch($("metrics"), view.metrics(m));
    // Bar positions depend on the time, so redraw the timeline once a minute or when jobs change.
    const tlSig = `${windowKey}|${Math.floor(t / 60e3)}|${m.targets.map((T) => T.name + sig(T.lanes)).join("#")}`;
    if (tl._sig !== tlSig) {
      tl._sig = tlSig;
      patch(tl, view.timeline(m, t));
    }
    patch($("repos"), view.repos(m, open, showAll));
  }
  const checked = Math.max(0, github.checkedAt || 0, ...data.targets.map((T) => T.checkedAt || 0));
  if (checked) $("updated").dataset.ago = checked;

  updateChrome(m);
  notifyFinished();
}

const sig = (lanes) => lanes.map((l) => l.map((s) => `${s.job.id}:${s.job.kind}:${s.end}`).join(",")).join("|");

// Window title and Dock badge follow the queue (app only).
let lastChrome = "";
function updateChrome(m) {
  if (!tauri) return;
  const key = `${m.runningCount}/${m.queueCount}`;
  if (key === lastChrome) return;
  lastChrome = key;
  const win = tauri.window.getCurrentWindow();
  win.setTitle(m.runningCount || m.queueCount ? `Pitwall · ${m.runningCount} running · ${m.queueCount} queued` : "Pitwall").catch(() => {});
  win.setBadgeCount(m.queueCount || undefined).catch(() => {});
}

// ---------- Notifications (app only) ----------
// One per job that finishes while the app watches it run. History never notifies.

const lastKind = new Map(); // job id -> kind at the previous poll
let notifyReady = false;

async function setupNotifications() {
  if (!tauri) return;
  const { invoke } = tauri.core;
  try {
    let granted = await invoke("plugin:notification|is_permission_granted");
    if (!granted) granted = (await invoke("plugin:notification|request_permission")) === "granted";
    notifyReady = !!granted;
  } catch {
    notifyReady = false;
  }
}
setupNotifications();

function notifyFinished() {
  if (!tauri || !data?.github.checkedAt) return;
  const first = lastKind.size === 0;
  for (const [full, jobs] of Object.entries(data.jobs)) {
    for (const j of jobs) {
      const k = kind(j), prev = lastKind.get(j.id);
      lastKind.set(j.id, k);
      if (first || !notifyReady || !(prev === "running" || prev === "queued")) continue;
      if (k !== "success" && k !== "failure") continue;
      const repo = full.split("/")[1];
      const failedAt = stepInfo(j)?.failed;
      tauri.core.invoke("plugin:notification|notify", {
        options: {
          title: `${k === "success" ? "Passed" : "Failed"}: ${repo} · ${j.name}`,
          body: k === "failure" && failedAt ? `Failed at ${failedAt} · ${j.branch}` : `${j.branch} · ran ${dur(runMs(j))}`,
        },
      }).catch(() => {});
    }
  }
}

// ---------- Queue rail ----------
// Beside the dashboard on wide windows, a drawer over it on narrow ones. The choice is
// remembered; with none saved it starts open only when there's room for it.

const narrow = matchMedia("(max-width: 1080px)");
function setRail(open, remember = true) {
  document.documentElement.classList.toggle("rail-closed", !open);
  $("rail-toggle").setAttribute("aria-expanded", String(open));
  $("rail").inert = !open;
  if (remember && !narrow.matches) store.set("pitwall:rail", open ? "open" : "closed");
}
const railOpen = () => !document.documentElement.classList.contains("rail-closed");
setRail(narrow.matches ? false : store.get("pitwall:rail", "open") === "open", false);
narrow.addEventListener("change", (e) => setRail(e.matches ? false : store.get("pitwall:rail", "open") === "open", false));
$("rail-toggle").addEventListener("click", () => setRail(!railOpen()));
$("rail-close").addEventListener("click", () => setRail(false));
$("scrim").addEventListener("click", () => setRail(false));

// ---------- Interaction ----------

$("settings-open").addEventListener("click", showSettings);

document.addEventListener("click", (e) => {
  if (e.target.closest("[data-open-settings]")) return showSettings();
  const win = e.target.closest("[data-window]");
  if (win) {
    windowKey = win.dataset.window;
    store.set("pitwall:window", windowKey);
    return render();
  }
  const a = e.target.closest("a[href^='https://']");
  if (a && tauri) {
    e.preventDefault(); // open in the default browser, not inside the app window
    tauri.core.invoke("plugin:opener|open_url", { url: a.href });
    return;
  }
  const more = e.target.closest("[data-more]");
  if (more) {
    showAll.add(more.dataset.more);
    return render();
  }
  const row = !a && e.target.closest(".r-row");
  if (row) toggle(row.dataset.repo);
});

document.addEventListener("keydown", (e) => {
  // Shortcuts never fire while typing or while the settings dialog is open.
  if (e.target.closest?.("input, textarea, select, dialog")) return;
  if (e.key === "," && e.metaKey) { e.preventDefault(); return showSettings(); }
  if (e.key.toLowerCase() === "q" && !e.metaKey && !e.ctrlKey && !e.altKey) return setRail(!railOpen());
  if (e.key === "Escape" && narrow.matches && railOpen()) return setRail(false);
  const row = e.target.closest?.(".r-row");
  if (row && (e.key === "Enter" || e.key === " ")) { e.preventDefault(); toggle(row.dataset.repo); }
});

function toggle(repo) {
  if (open.has(repo)) {
    open.delete(repo);
    showAll.delete(repo);
  } else {
    open.add(repo);
  }
  render();
  document.querySelector(`.r-row[data-repo="${CSS.escape(repo)}"]`)?.focus();
}

// Timeline hover card
const tip = $("tip");
$("timeline").addEventListener("pointermove", (e) => {
  const bar = e.target.closest(".tl-bar");
  if (!bar) return (tip.hidden = true);
  const s = view.timelineSpans[+bar.dataset.i];
  if (!s) return;
  tip.innerHTML = view.tooltip(s, now());
  tip.hidden = false;
  const r = tip.getBoundingClientRect();
  const x = Math.min(window.innerWidth - r.width - 12, Math.max(12, e.clientX - r.width / 2));
  const y = e.clientY - r.height - 14 < 8 ? e.clientY + 18 : e.clientY - r.height - 14;
  tip.style.transform = `translate(${x}px, ${y}px)`;
});
$("timeline").addEventListener("pointerleave", () => (tip.hidden = true));
$("timeline").addEventListener("focusin", (e) => {
  const bar = e.target.closest(".tl-bar");
  const s = bar && view.timelineSpans[+bar.dataset.i];
  if (!s) return;
  tip.innerHTML = view.tooltip(s, now());
  tip.hidden = false;
  const b = bar.getBoundingClientRect(), r = tip.getBoundingClientRect();
  const x = Math.min(window.innerWidth - r.width - 12, Math.max(12, b.left + b.width / 2 - r.width / 2));
  tip.style.transform = `translate(${x}px, ${Math.max(8, b.top - r.height - 10)}px)`;
});
$("timeline").addEventListener("focusout", () => (tip.hidden = true));

// ---------- Loops ----------

setInterval(() => view.tick(document.body, now()), 1000);

async function poll() {
  try {
    data = await readState();
    skew = data.now - Date.now();
    render();
  } catch {
    $("alert").hidden = false;
    patch($("alert"), "<p>The Pitwall server isn't running. Start it with <code>npm start</code>.</p>");
  }
  setTimeout(poll, tauri ? 1000 : 3000);
}
poll();
