const $ = (id) => document.getElementById(id);
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const DAY = 864e5;
let data = null, skew = 0;
const open = new Set();

const t = (s) => (s ? Date.parse(s) : NaN);
const now = () => Date.now() + skew;

function dur(ms) {
  if (!isFinite(ms) || ms < 0) return "—";
  const s = Math.round(ms / 1000);
  if (s < 60) return `${s}s`;
  const m = Math.floor(s / 60);
  if (m < 60) return `${m}m ${String(s % 60).padStart(2, "0")}s`;
  return `${Math.floor(m / 60)}h ${String(m % 60).padStart(2, "0")}m`;
}
function clock(ms) {
  if (!isFinite(ms) || ms < 0) return "0:00";
  const s = Math.floor(ms / 1000), h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60);
  return (h ? `${h}:${String(m).padStart(2, "0")}` : `${m}`) + `:${String(s % 60).padStart(2, "0")}`;
}
function ago(ms) {
  const d = now() - ms;
  if (!isFinite(d)) return "—";
  if (d < 60e3) return "just now";
  if (d < 3600e3) return `${Math.floor(d / 60e3)}m ago`;
  if (d < DAY) return `${Math.floor(d / 3600e3)}h ago`;
  return `${Math.floor(d / DAY)}d ago`;
}
const pct = (xs, p) => { if (!xs.length) return NaN; const s = [...xs].sort((a, b) => a - b); return s[Math.min(s.length - 1, Math.floor(p * s.length))]; };

const kind = (j) =>
  j.status === "in_progress" ? "running" :
  j.status === "queued" || j.status === "waiting" || j.status === "pending" ? "queued" :
  j.conclusion === "success" ? "success" :
  j.conclusion === "failure" || j.conclusion === "timed_out" ? "failure" : "other";
const label = (j) => ({ running: "running", queued: "queued", success: "passed", failure: "failed" }[kind(j)] || j.conclusion || j.status);
const waitMs = (j) => t(j.startedAt) - t(j.createdAt);
const runMs = (j) => t(j.completedAt) - t(j.startedAt);

function stats(jobs) {
  const done = jobs.filter((j) => j.status === "completed" && j.conclusion !== "skipped" && j.conclusion !== "cancelled");
  const passed = done.filter((j) => j.conclusion === "success").length;
  const waits = jobs.filter((j) => j.startedAt).map(waitMs).filter((x) => x >= 0);
  const runs = done.map(runMs).filter((x) => x >= 0);
  return { total: jobs.length, done: done.length, passed, failed: done.length - passed,
    passRate: done.length ? passed / done.length : NaN,
    waitP50: pct(waits, .5), waitP90: pct(waits, .9), runP50: pct(runs, .5), busyMs: runs.reduce((a, b) => a + b, 0) };
}

function render() {
  if (!data) return;
  const { pi, github, repos } = data;
  const all = Object.entries(data.jobs).flatMap(([full, js]) => js.map((j) => ({ ...j, repo: full.split("/")[1] })));
  const byRunner = Object.fromEntries(all.filter((j) => j.runner).map((j) => [j.runner, j]));

  // Connection state
  $("host").textContent = `· ${pi.host || "my-pi"}`;
  $("l-pi").className = "link " + (pi.ok ? "ok" : pi.checkedAt ? "bad" : "");
  $("l-gh").className = "link " + (github.ok ? "ok" : github.checkedAt ? "bad" : "");
  $("l-pi").title = pi.ok ? `Checked ${ago(pi.checkedAt)}` : pi.error;
  $("l-gh").title = github.ok ? `Checked ${ago(github.checkedAt)} · ${github.rateRemaining ?? "?"} API calls left this hour` : github.error;
  const errs = [!pi.ok && pi.checkedAt && `Can't reach the Pi (${pi.error}).`, !github.ok && github.checkedAt && `GitHub: ${github.error}`].filter(Boolean);
  $("err").hidden = !errs.length; $("err").textContent = errs.join(" ");

  // Running slots: one card per live runner pod, padded to the Pi-wide capacity
  const running = all.filter((j) => kind(j) === "running");
  const pods = pi.pods.filter((p) => p.phase === "Running" || p.phase === "Pending");
  const cards = pods.map((p) => ({ pod: p, job: byRunner[p.name] }));
  for (const j of running) if (!cards.some((c) => c.job?.id === j.id)) cards.push({ job: j });
  const slots = Math.max(pi.slots || 2, cards.length);
  $("slot-count").textContent = `${cards.length} of ${slots}`;
  let html = "";
  for (let i = 0; i < slots; i++) {
    const c = cards[i];
    if (!c) { html += `<div class="slot idle"><div>Idle</div><div class="clock">free</div></div>`; continue; }
    const { job, pod } = c;
    const since = t(job?.startedAt) || t(pod?.startedAt);
    html += `<div class="slot busy">
      <div class="repo">${esc(job?.repo || pod.repo)}</div>
      <div class="clock num" data-since="${since}">${clock(now() - since)}</div>
      <div class="job">${job ? `<a href="${esc(job.url)}" target="_blank">${esc(job.name)}</a>` : "Starting runner…"}</div>
      <div class="meta mono">${job ? `${esc(job.branch)} · ${esc(job.workflow)}` : esc(pod.name)}</div>
    </div>`;
  }
  $("slots").innerHTML = html;

  // Queue: oldest first, so position 1 is next to start
  const queued = all.filter((j) => kind(j) === "queued").sort((a, b) => t(a.createdAt) - t(b.createdAt));
  $("queue-count").textContent = queued.length ? `${queued.length} waiting · oldest ${dur(now() - t(queued[0].createdAt))}` : "";
  $("queue").innerHTML = queued.length
    ? `<ol>${queued.map((j, i) => {
        const w = now() - t(j.createdAt);
        return `<li><span class="pos num">${i + 1}</span>
          <div class="what"><b>${esc(j.repo)}</b> · <a href="${esc(j.url)}" target="_blank">${esc(j.name)}</a><div class="mono">${esc(j.branch)} · ${esc(j.event)}</div></div>
          <span class="wait num ${w > 10 * 60e3 ? "long" : ""}" data-since="${t(j.createdAt)}" data-fmt="dur">${dur(w)}</span></li>`;
      }).join("")}</ol>`
    : `<div class="empty">Nothing waiting.</div>`;

  // 24h metrics
  const day = all.filter((j) => now() - t(j.createdAt) < DAY);
  const s = stats(day);
  const util = s.busyMs / (DAY * slots);
  const m = (v, k, unit = "") => `<div class="metric"><div class="v num">${v}${unit ? `<small>${unit}</small>` : ""}</div><div class="k">${k}</div></div>`;
  $("metrics").innerHTML =
    m(s.total, `jobs · ${s.failed} failed`) +
    m(isFinite(s.passRate) ? Math.round(s.passRate * 100) : "—", "pass rate", isFinite(s.passRate) ? "%" : "") +
    m(dur(s.waitP50), "typical wait") +
    m(dur(s.waitP90), "slowest 10% wait") +
    m(dur(s.runP50), "typical run") +
    m(isFinite(util) ? Math.round(util * 100) : "—", `Pi busy · ${dur(s.busyMs)}`, "%");

  // Repos
  $("repos").innerHTML = repos.map(({ owner, name }) => {
    const js = data.jobs[`${owner}/${name}`] || [];
    const st = stats(js);
    const last = js[0];
    const strip = Array.from({ length: 12 }, (_, i) => js[11 - i]).map((j) => `<i class="${j ? kind(j) : "none"}" title="${j ? esc(`${j.name} · ${label(j)} · ${ago(t(j.createdAt))}`) : ""}"></i>`).join("");
    const isOpen = open.has(name);
    const row = `<tr class="repo ${isOpen ? "open" : ""}" data-repo="${esc(name)}">
      <td>${esc(name)}</td>
      <td>${last ? `<span class="latest"><span class="chip ${kind(last)}">${label(last)}</span><span class="dim mono">${esc(last.branch)}</span></span>` : `<span class="dim">no Pi jobs yet</span>`}</td>
      <td><span class="strip">${strip}</span></td>
      <td class="r num">${isFinite(st.passRate) ? Math.round(st.passRate * 100) + "%" : "—"}</td>
      <td class="r num hide-sm">${dur(st.runP50)}</td>
      <td class="r num hide-sm">${dur(st.waitP50)}</td>
      <td class="r dim hide-xs">${last ? ago(t(last.createdAt)) : "—"}</td></tr>`;
    if (!isOpen) return row;
    const detail = js.length ? `<table class="jobs">${js.map((j) => `<tr>
        <td><span class="chip ${kind(j)}">${label(j)}</span></td>
        <td><a href="${esc(j.url)}" target="_blank">${esc(j.name)}</a></td>
        <td class="title">${esc(j.title)}</td>
        <td class="mono dim">${esc(j.branch)}</td>
        <td class="r num dim" title="waited before starting">${j.startedAt ? "waited " + dur(waitMs(j)) : ""}</td>
        <td class="r num">${j.completedAt ? dur(runMs(j)) : j.startedAt ? dur(now() - t(j.startedAt)) + "…" : ""}</td>
        <td class="r dim">${ago(t(j.createdAt))}</td></tr>`).join("")}</table>`
      : `<div class="empty">No jobs with the <span class="mono">${esc(data.label)}</span> label in the last ${15} runs.</div>`;
    return row + `<tr class="detail"><td colspan="7">${detail}</td></tr>`;
  }).join("") || `<tr><td colspan="7" class="dim">Waiting for the Pi to list its repos…</td></tr>`;

  $("note").textContent = `Jobs labelled ${data.label} from each repo's last 15 runs. Pi checked ${ago(pi.checkedAt)}, GitHub ${ago(github.checkedAt)}.`;
}

// Live clocks without re-rendering the whole page
setInterval(() => {
  document.querySelectorAll("[data-since]").forEach((el) => {
    const d = now() - Number(el.dataset.since);
    el.textContent = el.dataset.fmt === "dur" ? dur(d) : clock(d);
  });
}, 1000);

$("repos").addEventListener("click", (e) => {
  const tr = e.target.closest("tr.repo");
  if (!tr || e.target.closest("a")) return;
  const r = tr.dataset.repo;
  open.has(r) ? open.delete(r) : open.add(r);
  render();
});

// ---------- Data source ----------
// In the Tauri app the poller runs right here, with Rust doing the SSH and `gh` calls.
// In a browser, server.js runs the poller and this page reads /api/state.

const tauri = window.__TAURI__;
let readState;

if (tauri) {
  document.documentElement.classList.add("tauri");
  const { invoke } = tauri.core;
  const { createPoller } = await import("./poller.js");
  const poller = createPoller({
    piSnapshot: () => invoke("pi_snapshot"),
    ghToken: () => invoke("gh_token"),
  });
  poller.start();
  readState = async () => ({ ...poller.state, now: Date.now() });

  // Links open in the default browser, not inside the app window.
  document.addEventListener("click", (e) => {
    const a = e.target.closest("a[href^='https://']");
    if (!a) return;
    e.preventDefault();
    invoke("plugin:opener|open_url", { url: a.href });
  });
} else {
  readState = async () => (await fetch("/api/state", { cache: "no-store" })).json();
}

// Window title and Dock badge follow the queue (app only).
let lastSummary = "";
function updateChrome() {
  if (!tauri || !data) return;
  const all = Object.values(data.jobs).flat();
  const running = all.filter((j) => kind(j) === "running").length;
  const queued = all.filter((j) => kind(j) === "queued").length;
  const summary = `${running}/${queued}`;
  if (summary === lastSummary) return;
  lastSummary = summary;
  const win = tauri.window.getCurrentWindow();
  win.setTitle(running || queued ? `Pi CI · ${running} running · ${queued} queued` : "Pi CI").catch(() => {});
  win.setBadgeCount(queued || undefined).catch(() => {});
}

async function poll() {
  try {
    data = await readState();
    skew = data.now - Date.now();
    render();
    updateChrome();
  } catch {
    $("err").hidden = false; $("err").textContent = "The Pi CI server isn't running (start it with: npm start).";
  }
  setTimeout(poll, tauri ? 1000 : 3000);
}
poll();
