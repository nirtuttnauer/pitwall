// Pitwall page: picks a data source, builds the model, and patches each section.

import { buildModel, kind, stepInfo, runMs } from "./model.js";
import { dur } from "./format.js";
import * as view from "./views.js";
import { emptyConfig, validateConfig } from "./config.js";
import { initSettings, openSettings } from "./settings.js";
import { runAction } from "./actions.js";
import { excerpt } from "./log.js";
import { buildInsights } from "./insights.js";
import { insights as insightsView } from "./insights-view.js";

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
const ui = { pending: new Map(), armed: null, error: null }; // action feedback, see views.js
const now = () => Date.now() + skew;

// ---------- Data source + config ----------
// In the Tauri app the poller runs here, with Rust doing SSH, `gh` and the config file.
// In a browser, server.js runs the poller and this page talks to its /api endpoints.

const tauri = window.__TAURI__;
let config = emptyConfig();
let readState, loadConfig, saveConfig, doAction, fetchLog, readHistory;

let forcedScreen = null;
const demo = tauri ? await tauri.core.invoke("demo_mode").catch(() => null) : null;

if (demo) {
  // Fictional data (PITWALL_DEMO): no ssh, no GitHub, nothing saved.
  document.documentElement.classList.add("tauri");
  const d = await import("./demo.js");
  config = d.demoConfig();
  readState = async () => d.demoState(Date.now());
  readHistory = async () => d.demoHistory(Date.now());
  loadConfig = async () => config;
  saveConfig = async () => { throw new Error("This is the demo: targets aren't saved."); };
  doAction = async () => { throw new Error("this is the demo, so nothing was changed"); };
  fetchLog = async () => d.demoLog();
  if (demo === "insights") forcedScreen = "insights";
} else if (tauri) {
  document.documentElement.classList.add("tauri");
  const { invoke } = tauri.core;
  const { createPoller } = await import("./poller.js");
  const { parseLines, toLines, prune } = await import("./history.js");
  // History lives in a file next to the config: load, drop what's older than 90 days, append as jobs finish.
  let history = [];
  try {
    const loaded = parseLines(await invoke("history_load"));
    history = prune(loaded, Date.now());
    if (history.length !== loaded.length) await invoke("history_save", { lines: toLines(history) });
  } catch {}
  readHistory = async () => history;
  const poller = createPoller({
    piSnapshot: (hosts) => invoke("pi_snapshot", { hosts }),
    ghToken: () => invoke("gh_token"),
    getConfig: () => config,
    recorded: history.map((r) => r.id),
    onHistory: (records) => {
      history.push(...records);
      invoke("history_append", { lines: toLines(records) }).catch(() => {});
    },
  });
  loadConfig = async () => validateConfig(await invoke("load_config")).config;
  saveConfig = async (next) => {
    await invoke("save_config", { config: next });
    config = next;
    poller.reload();
  };
  readState = async () => ({ ...poller.state, now: Date.now() });
  doAction = (req) => runAction(poller, req);
  fetchLog = (repo, jobId) => {
    const [owner, name] = repo.split("/");
    return invoke("job_log", { owner, repo: name, jobId });
  };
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
  doAction = async (req) => {
    const res = await fetch("/api/action", { method: "POST", headers: { "Content-Type": "application/json", "X-Pitwall": "1" }, body: JSON.stringify(req) });
    if (!res.ok) throw new Error((await res.json()).error ?? `server ${res.status}`);
  };
  fetchLog = async (repo, jobId) => {
    const res = await fetch(`/api/log?repo=${encodeURIComponent(repo)}&job=${jobId}`, { cache: "no-store" });
    if (!res.ok) throw new Error((await res.json()).error ?? `server ${res.status}`);
    return res.text();
  };
  readHistory = async () => (await fetch("/api/history", { cache: "no-store" })).json();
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
  const errs = [ui.error, !github.ok && github.checkedAt ? github.error : github.warning].filter(Boolean);
  patch($("alert"), errs.map((e) => `<p>${e.replace(/[<>&]/g, "")}</p>`).join(""));
  $("alert").hidden = !errs.length;

  // Sections
  const nodeCount = m.targets.reduce((n, T) => n + T.nodes.length, 0);
  $("bay-count").textContent = nodeCount > 1 ? `${nodeCount} nodes` : "";
  patch($("hero"), view.hero(m));
  patch($("fleet"), view.fleet(m, ui));
  const pushes = new Set(m.targets.flatMap((T) => T.queue.map((x) => x.job.runId))).size;
  $("queue-count").textContent = m.queueCount ? `${m.queueCount} job${m.queueCount === 1 ? "" : "s"} from ${pushes} push${pushes === 1 ? "" : "es"}` : "";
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
    patch($("repos"), view.repos(m, open, showAll, ui));
  }
  const checked = Math.max(0, github.checkedAt || 0, ...data.targets.map((T) => T.checkedAt || 0));
  if (checked) $("updated").dataset.ago = checked;

  updateChrome(m);
  sendPanel(m);
  notifyFinished();
}

// The menu bar panel (app only) shows the headline and Activity; it is fed from here.
let lastPanel = "";
function sendPanel(m, force = false) {
  if (!tauri) return;
  const payload = { hero: view.hero(m), metrics: $("metrics")._html ?? "", timeline: $("timeline")._html ?? "", window: windowKey, skew };
  const key = JSON.stringify(payload);
  if (key === lastPanel && !force) return;
  lastPanel = key;
  tauri.event.emitTo("panel", "pitwall:panel", payload).catch(() => {});
}
if (tauri) tauri.event.listen("pitwall:panel-ready", () => { lastPanel = ""; render(); });

const sig = (lanes) => lanes.map((l) => l.map((s) => `${s.job.id}:${s.job.kind}:${s.end}`).join(",")).join("|");

// Window title and Dock badge follow the queue (app only).
let lastChrome = "";
function updateChrome(m) {
  if (!tauri) return;
  const runningJobs = m.targets.flatMap((T) => T.nodes.flatMap((n) => n.bays)).filter((b) => b.job).map((b) => `▶ ${b.job.repo} · ${b.job.name}`);
  const queuedJobs = m.targets.flatMap((T) => T.queue).map((q) => `◦ ${q.job.repo} · ${q.job.name}`);
  const lines = [...runningJobs, ...queuedJobs.slice(0, 6), ...(queuedJobs.length > 6 ? [`+ ${queuedJobs.length - 6} more queued`] : [])];
  const key = `${m.runningCount}/${m.queueCount}/${lines.join("|")}`;
  if (key === lastChrome) return;
  lastChrome = key;
  const title = m.runningCount || m.queueCount ? `${m.runningCount} · ${m.queueCount}` : "";
  tauri.core.invoke("update_tray", { title, lines: lines.length ? lines : ["Nothing running"] }).catch(() => {});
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

// ---------- Actions: re-run, cancel, log ----------

const PENDING_LABEL = { rerunJob: "Re-queued", cancelRun: "Cancelling…" };
let armTimer;

async function onAction(btn) {
  const action = btn.dataset.act, repo = btn.dataset.repo, id = Number(btn.dataset.id);
  if (action === "log") return openLog(repo, Number(btn.dataset.job));
  const key = `${action}:${id}`;
  // Cancelling takes two clicks; the first arms the button for a few seconds.
  if (action === "cancelRun" && ui.armed !== key) {
    ui.armed = key;
    clearTimeout(armTimer);
    armTimer = setTimeout(() => { ui.armed = null; render(); }, 4000);
    return render();
  }
  ui.armed = null;
  ui.error = null;
  ui.pending.set(key, PENDING_LABEL[action]);
  render();
  try {
    await doAction({ action, repo, id });
    setTimeout(() => { ui.pending.delete(key); render(); }, 20_000); // by then the poll shows the real state
  } catch (e) {
    ui.pending.delete(key);
    ui.error = `Couldn't ${action === "cancelRun" ? "cancel that run" : "re-run that job"}: ${String(e?.message ?? e)}`;
    setTimeout(() => { ui.error = null; render(); }, 10_000);
    render();
  }
}

async function openLog(repo, jobId) {
  const job = Object.values(data.jobs).flat().find((j) => j.id === jobId);
  const failed = job?.steps?.find((s) => s.conclusion === "failure")?.name;
  $("log-title").textContent = job ? `${repo.split("/")[1]} · ${job.name}` : "Job log";
  $("log-sub").textContent = [job?.branch, failed && `failed at ${failed}`].filter(Boolean).join(" · ");
  $("log-link").href = job?.url ?? "#";
  $("log-body").innerHTML = `<p class="log-empty">Loading the log…</p>`;
  $("log").showModal();
  try {
    $("log-body").innerHTML = view.logBody(excerpt(await fetchLog(repo, jobId)));
    $("log-first-error")?.scrollIntoView({ block: "center" });
  } catch (e) {
    $("log-body").innerHTML = `<p class="log-empty"></p>`;
    $("log-body").firstChild.textContent = String(e?.message ?? e);
  }
}
$("log").addEventListener("click", (e) => {
  if (e.target === $("log") || e.target.closest("[data-close]")) $("log").close();
});

document.addEventListener("click", (e) => {
  if (e.target.closest("[data-open-settings]")) return showSettings();
  if (e.target.closest("[data-open-queue]")) return setRail(true);
  const actBtn = e.target.closest("[data-act]");
  if (actBtn) return onAction(actBtn);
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

// ---------- Screens: Now and Insights ----------

let screen = forcedScreen ?? store.get("pitwall:screen", "now");
let historyTimer;

async function renderInsights() {
  if (screen !== "insights") return;
  try {
    const history = await readHistory();
    patch($("screen-insights"), insightsView(buildInsights(history, now()), now()));
  } catch {
    patch($("screen-insights"), `<div class="card onboard"><b>Couldn't load history</b></div>`);
  }
}

function setScreen(next) {
  screen = next === "insights" ? "insights" : "now";
  if (!forcedScreen) store.set("pitwall:screen", screen);
  $("screen-now").hidden = screen !== "now";
  $("screen-insights").hidden = screen !== "insights";
  for (const b of $("screens").querySelectorAll("button")) b.setAttribute("aria-pressed", String(b.dataset.screen === screen));
  clearInterval(historyTimer);
  if (screen === "insights") {
    renderInsights();
    historyTimer = setInterval(renderInsights, 60_000);
  }
}
$("screens").addEventListener("click", (e) => {
  const b = e.target.closest("[data-screen]");
  if (b) setScreen(b.dataset.screen);
});
setScreen(screen);

// Hover cards for charts: any element with data-tip="Title|value|detail".
const tip = $("tip");
function showTip(el, x, y) {
  const [title, value, detail] = el.dataset.tip.split("|");
  tip.replaceChildren();
  for (const [cls, text] of [["tip-sub", title], ["tip-value num", value], ["tip-sub dim", detail]]) {
    if (!text) continue;
    const d = document.createElement("div");
    d.className = cls;
    d.textContent = text;
    tip.append(d);
  }
  tip.hidden = false;
  const r = tip.getBoundingClientRect();
  tip.style.transform = `translate(${Math.min(window.innerWidth - r.width - 12, Math.max(12, x - r.width / 2))}px, ${y - r.height - 12 < 8 ? y + 18 : y - r.height - 12}px)`;
}
$("screen-insights").addEventListener("pointermove", (e) => {
  const el = e.target.closest("[data-tip]");
  if (!el) return (tip.hidden = true);
  showTip(el, e.clientX, e.clientY);
});
$("screen-insights").addEventListener("pointerleave", () => (tip.hidden = true));
$("screen-insights").addEventListener("focusin", (e) => {
  const el = e.target.closest("[data-tip]");
  if (!el) return;
  const b = el.getBoundingClientRect();
  showTip(el, b.left + b.width / 2, b.top);
});
$("screen-insights").addEventListener("focusout", () => (tip.hidden = true));

// Timeline hover card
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

// ---------- Updates (app only) ----------
// Checks GitHub Releases at start and every 6 hours; installing is always the user's click.

async function checkForUpdate() {
  if (!tauri || demo) return;
  try {
    const version = await tauri.core.invoke("check_update");
    $("update").hidden = !version;
    if (version) $("update").textContent = `Update to ${version}`;
  } catch {} // offline, or no release published yet
}
$("update").addEventListener("click", async () => {
  $("update").disabled = true;
  $("update").textContent = "Updating…";
  try {
    await tauri.core.invoke("install_update"); // restarts the app when done
  } catch (e) {
    $("update").disabled = false;
    $("update").textContent = "Update failed, try again";
    ui.error = `Couldn't update: ${String(e?.message ?? e)}`;
    render();
  }
});
checkForUpdate();
setInterval(checkForUpdate, 6 * 3600_000);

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
