// Pi CI page: picks a data source, builds the model, and patches each section.

import { buildModel, kind, stepInfo, runMs } from "./model.js";
import { dur } from "./format.js";
import * as view from "./views.js";

const $ = (id) => document.getElementById(id);
const store = {
  get: (k, d) => { try { return localStorage.getItem(k) ?? d; } catch { return d; } },
  set: (k, v) => { try { localStorage.setItem(k, v); } catch {} },
};

let data = null;
let skew = 0;
let windowKey = store.get("pi-ci:window", "6h");
const open = new Set();
const showAll = new Set();
const now = () => Date.now() + skew;

// ---------- Data source ----------
// In the Tauri app the poller runs here, with Rust doing the SSH and `gh` calls.
// In a browser, server.js runs the poller and this page reads /api/state.

const tauri = window.__TAURI__;
let readState;

if (tauri) {
  document.documentElement.classList.add("tauri");
  const { invoke } = tauri.core;
  const { createPoller } = await import("./poller.js");
  const poller = createPoller({ piSnapshot: () => invoke("pi_snapshot"), ghToken: () => invoke("gh_token") });
  poller.start();
  readState = async () => ({ ...poller.state, now: Date.now() });
} else {
  readState = async () => {
    const res = await fetch("/api/state", { cache: "no-store" });
    if (!res.ok) throw new Error(`server ${res.status}`);
    return res.json();
  };
}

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
  const { pi, github } = data;

  // Connection
  $("host").textContent = pi.host || "my-pi";
  patch($("vitals"), pi.ok ? view.vitals(pi.vitals) : "");
  setLink($("l-pi"), pi, `Pi reachable over ${pi.host}`);
  setLink($("l-gh"), github, `GitHub · ${github.rateRemaining ?? "?"} API calls left this hour`);
  const errs = [
    !pi.ok && pi.checkedAt && `Can't reach the Pi — ${pi.error}`,
    !github.ok && github.checkedAt && `GitHub — ${github.error}`,
  ].filter(Boolean);
  patch($("alert"), errs.map((e) => `<p>${e.replace(/[<>&]/g, "")}</p>`).join(""));
  $("alert").hidden = !errs.length;

  // Sections
  $("bay-count").textContent = `${m.runningCount} of ${m.bays.length} busy`;
  patch($("bays"), view.bays(m));
  $("queue-count").textContent = m.queue.length ? `${m.queue.length} waiting` : "";
  $("queue-badge").textContent = m.queue.length || "";
  patch($("queue"), view.queue(m));
  patch($("windows"), view.activityHead(windowKey));
  const tl = $("timeline");
  if (!github.checkedAt) {
    // First GitHub fetch still running: show placeholders, not zeros.
    patch($("metrics"), view.skeleton.stats());
    patch(tl, view.skeleton.timeline(m.slots));
    tl._sig = null;
    patch($("repos"), view.skeleton.repos());
  } else {
    patch($("metrics"), view.metrics(m));
    // Bar positions depend on the time, so redraw the timeline once a minute or when jobs change.
    const tlSig = `${windowKey}|${Math.floor(t / 60e3)}|${sig(m.lanes)}`;
    if (tl._sig !== tlSig) {
      tl._sig = tlSig;
      patch(tl, view.timeline(m, t));
    }
    patch($("repos"), view.repos(m, open, showAll));
  }
  const checked = Math.max(pi.checkedAt || 0, github.checkedAt || 0);
  if (checked) $("updated").dataset.ago = checked;

  updateChrome(m);
  notifyFinished();
}

const sig = (lanes) => lanes.map((l) => l.map((s) => `${s.job.id}:${s.job.kind}:${s.end}`).join(",")).join("|");

function setLink(el, src, okTitle) {
  el.className = "link " + (src.ok ? "ok" : src.checkedAt ? "bad" : "wait");
  el.title = src.ok ? okTitle : src.error;
}

// Window title and Dock badge follow the queue (app only).
let lastChrome = "";
function updateChrome(m) {
  if (!tauri) return;
  const key = `${m.runningCount}/${m.queue.length}`;
  if (key === lastChrome) return;
  lastChrome = key;
  const win = tauri.window.getCurrentWindow();
  win.setTitle(m.runningCount || m.queue.length ? `Pi CI · ${m.runningCount} running · ${m.queue.length} queued` : "Pi CI").catch(() => {});
  win.setBadgeCount(m.queue.length || undefined).catch(() => {});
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
  if (remember && !narrow.matches) store.set("pi-ci:rail", open ? "open" : "closed");
}
const railOpen = () => !document.documentElement.classList.contains("rail-closed");
setRail(narrow.matches ? false : store.get("pi-ci:rail", "open") === "open", false);
narrow.addEventListener("change", (e) => setRail(e.matches ? false : store.get("pi-ci:rail", "open") === "open", false));
$("rail-toggle").addEventListener("click", () => setRail(!railOpen()));
$("rail-close").addEventListener("click", () => setRail(false));
$("scrim").addEventListener("click", () => setRail(false));

// ---------- Interaction ----------

document.addEventListener("click", (e) => {
  const win = e.target.closest("[data-window]");
  if (win) {
    windowKey = win.dataset.window;
    store.set("pi-ci:window", windowKey);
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
$("timeline").addEventListener("click", (e) => {
  const s = view.timelineSpans[+e.target.closest(".tl-bar")?.dataset.i];
  if (!s) return;
  if (tauri) tauri.core.invoke("plugin:opener|open_url", { url: s.job.url });
  else window.open(s.job.url, "_blank", "noreferrer");
});

// ---------- Loops ----------

setInterval(() => view.tick(document.body, now()), 1000);

async function poll() {
  try {
    data = await readState();
    skew = data.now - Date.now();
    render();
  } catch {
    $("alert").hidden = false;
    patch($("alert"), "<p>The Pi CI server isn't running. Start it with <code>npm start</code>.</p>");
  }
  setTimeout(poll, tauri ? 1000 : 3000);
}
poll();
