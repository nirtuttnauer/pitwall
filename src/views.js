// Section renderers. Each returns an HTML string that only changes when its data does:
// anything that moves with the clock is left as a data-* attribute for tick() to fill.

import { esc, approx, hourLabel, pct, dur, ago, timeLabel, clock } from "./format.js";
import { KIND_LABEL, waitMs, runMs, stepInfo } from "./model.js";

const link = (href, text, cls = "") => `<a class="${cls}" href="${esc(href)}" target="_blank" rel="noreferrer">${esc(text)}</a>`;
const chip = (k) => `<span class="chip ${k}">${KIND_LABEL[k]}</span>`;

// ---------- Actions on a job ----------
// ui.pending: "action:id" -> label while GitHub catches up; ui.armed: the cancel waiting for a second click.

const ACT_LABEL = { rerunJob: "Re-run", cancelRun: "Cancel run", log: "Log" };
function act(ui, action, j, cls = "") {
  const id = action === "cancelRun" ? j.runId : j.id;
  const key = `${action}:${id}`;
  if (ui.pending.has(key)) return `<span class="act-note">${esc(ui.pending.get(key))}</span>`;
  const armed = ui.armed === key;
  return `<button type="button" class="act ${cls}${armed ? " armed" : ""}" data-act="${action}" data-repo="${esc(j.repoFull)}" data-id="${id}" data-job="${j.id}">${armed ? "Really cancel?" : ACT_LABEL[action]}</button>`;
}
function jobActions(ui, j) {
  if (j.kind === "failure") return act(ui, "log", j) + act(ui, "rerunJob", j);
  if (j.kind === "cancelled") return act(ui, "rerunJob", j);
  if (j.kind === "running" || j.kind === "queued") return act(ui, "cancelRun", j, "danger");
  return "";
}

// ---------- Fleet: targets › nodes › bays ----------

function bay(b, i, loading, ui) {
  const n = `<span class="bay-n">Bay ${i + 1}</span>`;
  const j = b.job;
  const st = j && stepInfo(j);
  // Steps are the truest progress; fall back to elapsed vs typical run time.
  const bar = st
    ? `<div class="steps" role="img" aria-label="Step ${st.currentIndex + 1} of ${st.total}">${st.steps
        .map((s) => `<i class="${s.status === "in_progress" ? "current" : s.conclusion === "failure" ? "failed" : s.status === "completed" ? "done" : "pending"}" title="${esc(s.name)}"></i>`)
        .join("")}</div>`
    : `<div class="track${Number.isFinite(b.expected) ? "" : " unknown"}"><i data-progress="${b.since}" data-exp="${b.expected}"></i></div>`;
  const u = b.pod?.usage;
  const useLine = u ? `<span class="bay-use num" title="This runner pod's CPU and memory right now">${(u.cpuM / 1000).toFixed(2)} cores · ${(u.mem / 2 ** 30).toFixed(1)} GB</span>` : "";
  const stepLine = st?.current
    ? `<div class="bay-step"><span class="num">${st.currentIndex + 1}/${st.total}</span><span class="bay-step-name">${esc(st.current)}</span></div>`
    : "";
  return `<article class="bay busy">
    <header>${n}<span class="bay-state"><span class="state"><i class="pulse"></i>${j ? "Running" : "Starting"}</span>${j ? act(ui, "cancelRun", j, "danger quiet") : ""}</span><span class="clock num" data-clock="${b.since}"></span></header>
    <div class="bay-body">
      <div class="bay-repo">${esc(b.repo)}</div>
      <div class="bay-job">${j ? link(j.url, j.name) : `<span class="dim">${loading ? "Loading job…" : "Starting runner…"}</span>`}</div>
      <div class="bay-meta">${j ? `<span class="branch">${esc(j.branch)}</span><span class="title">${esc(j.title)}</span>` : `<span class="branch">${esc(b.pod.name)}</span>`}</div>
    </div>
    ${stepLine}
    <footer>${bar}<div class="bay-foot">${useLine}<span class="eta num" data-left="${b.since}" data-exp="${b.expected}"></span></div></footer>
  </article>`;
}

const level = (x, warm, hot) => (x > hot ? "hot" : x > warm ? "warm" : "");
function meter(label, frac, title, warm = 0.8, hot = 0.92) {
  if (!Number.isFinite(frac)) return "";
  return `<span class="nmeter ${level(frac, warm, hot)}" title="${esc(title)}"><span class="vital-k">${label}</span><span class="nbar"><i style="width:${Math.round(Math.min(1, frac) * 100)}%"></i></span><span class="num">${pct(frac)}</span></span>`;
}

function nodeHead(n) {
  const u = n.usage;
  const v = n.vitals;
  const facts = [
    n.arch,
    `${Math.round(n.cpuM / 1000)} cores`,
    `${(n.mem / 2 ** 30).toFixed(0)} GB`,
    n.control && "control plane",
  ].filter(Boolean).join(" · ");
  const temp = v && Number.isFinite(v.tempMilliC) ? v.tempMilliC / 1000 : NaN;
  const vit = v
    ? `<span class="vital ${level(v.load / v.cpus, 0.9, 1.5)}" title="1-minute load average on ${v.cpus} cores"><span class="vital-k">load</span><span class="num">${v.load.toFixed(1)}</span></span>` +
      (Number.isFinite(temp) ? `<span class="vital ${level(temp, 65, 75)}" title="CPU temperature"><span class="vital-k">temp</span><span class="num">${Math.round(temp)}°</span></span>` : "")
    : "";
  const state = !n.ready ? `<span class="nstate bad">Not ready</span>` : !n.schedulable ? `<span class="nstate">Cordoned</span>` : "";
  return `<div class="node-head">
    <div class="node-id"><i class="ndot ${n.ready ? "ok" : "bad"}" aria-hidden="true"></i><b>${esc(n.name)}</b><span class="sr-only">${n.ready ? "ready" : "not ready"}</span><span class="dim">${esc(facts)}</span>${state}</div>
    <div class="node-stats">
      ${u ? meter("cpu", u.cpuM / n.cpuM, `${(u.cpuM / 1000).toFixed(1)} of ${(n.cpuM / 1000).toFixed(0)} cores in use`, 0.85, 0.95) : ""}
      ${u ? meter("mem", u.mem / n.mem, `${(u.mem / 2 ** 30).toFixed(1)} of ${(n.mem / 2 ** 30).toFixed(1)} GB in use`) : ""}
      ${vit}
      <span class="node-busy num">${n.busy}/${n.slots} busy</span>
    </div>
  </div>`;
}

/** Busy bays are cards; free ones are a quiet row of chips, so running work dominates. */
function nodeBays(n, T, m, ui) {
  if (!n.bays.length) return `<div class="no-bays dim">No bays: this node isn't taking runner pods.</div>`;
  const busy = n.bays.map((b, i) => ({ b, i })).filter((x) => !x.b.idle);
  const free = n.bays.map((b, i) => ({ b, i })).filter((x) => x.b.idle);
  const cards = busy.length ? `<div class="bays">${busy.map((x) => bay(x.b, x.i, m.loading, ui)).join("")}</div>` : "";
  if (!free.length) return cards;
  // A runner pod the scheduler can't place yet means a "free" bay is really waiting for CPU.
  const blocked = T.waiting.length > 0;
  const lastDone = free[0].b.lastDone;
  const note = blocked
    ? `<span class="free-note">a runner is queued and starts once a running pod frees its reserved CPU</span>`
    : !busy.length && Number.isFinite(lastDone) ? `<span class="free-note">last job finished <span data-ago="${lastDone}"></span></span>` : "";
  return `${cards}<div class="free-bays${blocked ? " blocked" : ""}">
    <span class="free-label">${blocked ? "Waiting for CPU" : free.length === n.bays.length ? "All free" : "Free"}</span>
    ${free.map((x) => `<span class="free-bay">Bay ${x.i + 1}</span>`).join("")}${note}
  </div>`;
}

/** The headline: what is running, what is waiting, and how the last job went. */
export function hero(m) {
  if (!m.targets.length) return "";
  const q = m.targets.flatMap((T) => T.queue);
  const free = m.totalSlots - m.runningCount;
  const cell = (value, label, sub) => `<div class="hero-cell"><div class="hero-v num">${value}</div><div class="hero-k">${label}</div><div class="hero-sub">${sub}</div></div>`;
  const next = q.length ? Math.min(...q.map((x) => x.startsAt)) : null;
  const oldest = q.length ? Math.min(...q.map((x) => x.since)) : null;
  const last = m.lastFinished;
  const busyCell = cell(`${m.runningCount}<small>/${m.totalSlots}</small>`, "bays busy", free > 0 ? `${free} free` : "all in use");
  // The Pi answers before GitHub does: show its bays now and hold the other cells' places.
  const holders = (n) => Array.from({ length: n }, () => `<div class="hero-cell">${sk("sk-hero")}${sk("sk-k")}</div>`).join("");
  if (m.loading) return m.targets.some((T) => T.ok) ? busyCell + holders(3) : holders(4);
  return (
    busyCell +
    cell(q.length, q.length === 1 ? "job waiting" : "jobs waiting", q.length ? `<span data-until="${next}"${free > 0 ? "" : ' data-busy="1"'}></span>` : "the queue is empty") +
    cell(q.length ? `<span data-elapsed="${oldest}" data-coarse="1"></span>` : "—", "longest wait", q.length ? `${esc(q[0].job.repo)} · ${esc(q[0].job.name)}` : "nothing is waiting") +
    (last
      ? `<div class="hero-cell hero-last"><div class="hero-v hero-word ${last.kind}">${KIND_LABEL[last.kind]}</div><div class="hero-k">last finished · <span data-ago="${Date.parse(last.completedAt)}"></span></div><div class="hero-sub">${esc(last.repo)} · ${link(last.url, last.name)}</div></div>`
      : "")
  );
}

export function fleet(m, ui) {
  if (!m.targets.length) {
    return `<div class="card onboard">
      <b>Add a runner target to get started</b>
      <span>A target is a Kubernetes cluster running Actions Runner Controller, reached over SSH. Pitwall reads its nodes, runner pods and repos from there.</span>
      <button type="button" class="btn primary" data-open-settings>Add a target</button>
    </div>`;
  }
  return m.targets
    .map((T) => {
      const head = m.multi || !T.ok
        ? `<div class="target-head"><h3>${esc(T.name)}</h3><span class="host">${esc(T.host ?? T.hosts[0])}</span><span class="dim">runs-on: <span class="mono">${esc(T.label)}</span></span>${
            T.ok ? `<span class="count">${T.runningCount} of ${T.slots} busy</span>` : ""
          }</div>`
        : "";
      if (!T.ok) {
        return `<section class="target">${head}<div class="card target-down">${
          T.checkedAt ? `<b>Can't reach ${esc(T.name)}</b><span class="mono">${esc(T.error)}</span>` : `<b>Connecting to ${esc(T.name)}…</b>`
        }</div></section>`;
      }
      const waiting = T.waiting.length
        ? `<div class="waiting-note">${T.waiting.length} runner pod${T.waiting.length > 1 ? "s" : ""} waiting for room on a node</div>`
        : "";
      const nodes = T.nodes.map((n) => `<div class="node">${nodeHead(n)}${nodeBays(n, T, m, ui)}</div>`).join("");
      return `<section class="target">${head}${nodes}${waiting}</section>`;
    })
    .join("");
}

// ---------- Queue ----------

/** Waiting jobs grouped by the push that queued them (one workflow run), oldest first. */
function queueList(q, allBusy) {
  const groups = [];
  for (const item of q) {
    const last = groups.at(-1);
    if (last && last.runId === item.job.runId) last.items.push(item);
    else groups.push({ runId: item.job.runId, items: [item] });
  }
  return `<ol class="q-list">${groups
    .map(({ items }, i) => {
      const j = items[0].job;
      return `<li>
      <span class="q-pos num">${i + 1}</span>
      <div class="q-main">
        <div class="q-line"><span class="q-repo">${esc(j.repo)}</span><span class="branch">${esc(j.branch)}</span><span class="q-wait num" data-elapsed="${items[0].since}" data-warn="3600000"></span></div>
        <div class="q-title" title="${esc(j.event.replace("_", " "))}">${esc(j.title)}</div>
        <ul class="q-jobs">${items
          .map(({ job, startsAt }) => `<li>${link(job.url, job.name, "q-job")}<span class="q-eta" data-until="${startsAt}"${allBusy ? ' data-busy="1"' : ""}></span></li>`)
          .join("")}</ul>
      </div>
    </li>`;
    })
    .join("")}</ol>`;
}

export function queue(m) {
  if (m.loading) return `<div class="q-empty"><b>Loading the queue…</b><span>Waiting for GitHub's first answer.</span></div>`;
  if (!m.queueCount) return `<div class="q-empty"><b>Nothing waiting</b><span>New jobs start as soon as a bay is free.</span></div>`;
  const allBusy = (T) => T.runningCount >= T.slots;
  if (!m.multi) return queueList(m.targets[0].queue, allBusy(m.targets[0]));
  return m.targets
    .filter((T) => T.queue.length)
    .map((T) => `<div class="q-group"><div class="q-group-head">${esc(T.name)}<span class="count">${T.queue.length}</span></div>${queueList(T.queue, allBusy(T))}</div>`)
    .join("");
}

// ---------- Activity: metrics + bay timeline ----------

const WINDOWS = { "6h": 6 * 3600e3, "24h": 24 * 3600e3 };
export const windowMs = (key) => WINDOWS[key] ?? WINDOWS["6h"];

export function activityHead(key) {
  return Object.keys(WINDOWS)
    .map((k) => `<button type="button" data-window="${k}" aria-pressed="${k === key}">${k}</button>`)
    .join("");
}

export function metrics(m) {
  const x = m.metrics;
  const stat = (value, label, sub = "", fill) => `<div class="stat">
      <div class="stat-v num">${value}</div>
      <div class="stat-k">${label}</div>
      ${fill !== undefined ? `<div class="meter"><i style="width:${Math.round(Math.min(1, Math.max(0, fill || 0)) * 100)}%"></i></div>` : ""}
      ${sub ? `<div class="stat-sub">${sub}</div>` : ""}
    </div>`;
  return (
    stat(x.jobs, "jobs", x.failed ? `<span class="bad">${x.failed} failed</span>` : "none failed") +
    stat(pct(x.passRate), "passed", "", Number.isFinite(x.passRate) ? x.passRate : 0) +
    stat(dur(x.waitP50), "typical wait", `slowest 10%: ${dur(x.waitP90)}`) +
    stat(dur(x.runP50), "typical run") +
    stat(pct(x.busy), "of bay time used", "", x.busy)
  );
}

/** Flat list of the spans drawn, so hover can look a bar up by index. */
export let timelineSpans = [];

export function timeline(m, now) {
  const W = now - m.from;
  const at = (ms) => ((Math.max(ms, m.from) - m.from) / W) * 100;
  timelineSpans = [];
  const step = W > 12 * 3600e3 ? 3 * 3600e3 : 3600e3;
  const hours = [];
  for (let h = Math.ceil(m.from / step) * step; h < now; h += step) hours.push(h);
  const grid = hours.map((h) => `<span class="tl-grid" style="left:${at(h)}%"></span>`).join("");
  const lanes = m.targets
    .filter((T) => T.ok)
    .map((T) => {
      const rows = T.lanes
        .map((lane, li) => {
          const bars = lane
            .map((s) => {
              const idx = timelineSpans.push(s) - 1;
              const left = at(s.start), width = Math.max(at(s.end) - left, 0.25);
              const label = `${s.job.repo}, ${s.job.name}: ${KIND_LABEL[s.job.kind]}, started ${timeLabel(s.start)}`;
              return `<a class="tl-bar ${s.job.kind}" href="${esc(s.job.url)}" target="_blank" rel="noreferrer" aria-label="${esc(label)}" style="left:${left}%;width:${width}%" data-i="${idx}"></a>`;
            })
            .join("");
          return `<div class="tl-lane"><span class="tl-label">Bay ${li + 1}</span><div class="tl-track">${grid}${bars}</div></div>`;
        })
        .join("");
      return m.multi ? `<div class="tl-group"><div class="tl-group-head">${esc(T.name)}</div>${rows}</div>` : rows;
    })
    .join("");
  const ticks = hours
    .filter((h) => h < now - step * 0.35) // keep clear of the "now" label
    .map((h) => `<span style="left:${at(h)}%">${hourLabel(h)}</span>`)
    .join("") + `<span class="now" style="left:100%">now</span>`;
  const empty = !timelineSpans.length ? `<div class="tl-empty">No jobs ran in this window.</div>` : "";
  return `${lanes}<div class="tl-axis"><span class="tl-label"></span><div class="tl-ticks">${ticks}</div></div>${empty}`;
}

/** Header: one status dot per target, plus GitHub. */
export function links(m, github) {
  const WORD = { ok: "connected", bad: "not reachable", wait: "connecting" };
  const dot = (cls, label, title) => `<span class="link ${cls}" title="${esc(title)}"><i aria-hidden="true"></i>${esc(label)}<span class="sr-only">: ${WORD[cls]}</span></span>`;
  return (
    m.targets.map((T) => dot(T.ok ? "ok" : T.checkedAt ? "bad" : "wait", T.name, T.ok ? `Reached over ${T.host}` : T.error ?? "Connecting…")).join("") +
    dot(github.ok ? "ok" : github.checkedAt ? "bad" : "wait", "GitHub", github.ok ? `${github.rateRemaining ?? "?"} API calls left this hour` : github.error)
  );
}

export function tooltip(s, now) {
  const j = s.job;
  const ran = j.completedAt ? dur(runMs(j)) : `${dur(now - s.start)} so far`;
  return `<div class="tip-top">${chip(j.kind)}<span class="dim">${timeLabel(s.start)}</span></div>
    <div class="tip-title">${esc(j.repo)} · ${esc(j.name)}</div>
    <div class="tip-sub">${esc(j.branch)}</div>
    ${stepInfo(j)?.failed ? `<div class="tip-fail">Failed at ${esc(stepInfo(j).failed)}</div>` : ""}
    <div class="tip-grid"><span>Waited</span><b class="num">${dur(waitMs(j))}</b><span>Ran</span><b class="num">${ran}</b></div>`;
}

// ---------- Repos ----------

function stripSummary(jobs, n = 16) {
  const counts = {};
  for (const j of jobs.slice(0, n)) counts[j.kind] = (counts[j.kind] ?? 0) + 1;
  const parts = Object.entries(counts).map(([k, c]) => `${c} ${KIND_LABEL[k].toLowerCase()}`);
  return `Last ${Math.min(n, jobs.length)} jobs, newest last: ${parts.join(", ")}`;
}

function strip(jobs, n = 16) {
  return Array.from({ length: n }, (_, i) => jobs[n - 1 - i])
    .map((j) => (j ? `<i class="${j.kind}" title="${esc(`${j.name} · ${KIND_LABEL[j.kind]}`)}"></i>` : `<i class="none"></i>`))
    .join("");
}

const JOBS_SHOWN = 10;

/** open: repos expanded; showAll: expanded repos listing every job, not just the latest 10. */
export function repos(m, open, showAll, ui) {
  if (!m.activeRepos.length && !m.quietRepos.length) return `<div class="r-empty">Waiting for the Pi to list its repos…</div>`;
  const rows = m.activeRepos
    .map((r) => {
      const isOpen = open.has(r.name);
      const live = [r.running && `<span class="count running">${r.running} running</span>`, r.queued && `<span class="count queued">${r.queued} queued</span>`]
        .filter(Boolean).join("");
      const row = `<div class="r-row${isOpen ? " open" : ""}" data-repo="${esc(r.name)}" role="button" tabindex="0" aria-expanded="${isOpen}">
        <div class="r-name"><span class="caret"></span>${esc(r.name)}${live}</div>
        <div class="r-latest">${chip(r.last.kind)}<span class="branch">${esc(r.last.branch)}</span></div>
        <div class="r-strip" role="img" aria-label="${esc(stripSummary(r.started))}">${strip(r.started)}</div>
        <div class="r-num num">${pct(r.passRate)}</div>
        <div class="r-num num hide-md">${dur(r.runP50)}</div>
        <div class="r-num dim hide-sm" data-ago="${r.lastAt}"></div>
      </div>`;
      if (!isOpen) return row;
      // Waiting jobs are listed once, in the queue; this list is what ran.
      const shown = showAll.has(r.name) ? r.ran : r.ran.slice(0, JOBS_SHOWN);
      const more = r.ran.length > shown.length
        ? `<button type="button" class="j-more" data-more="${esc(r.name)}">Show all ${r.ran.length} jobs</button>`
        : "";
      const queued = r.queued
        ? `<button type="button" class="j-more j-queued" data-open-queue>${r.queued} waiting in the queue</button>`
        : "";
      const jobs = shown
        .map((j) => `<div class="j-row${j.startedAt ? "" : " never"}">
          ${chip(j.kind)}
          <div class="j-name">${link(j.url, j.name)}${
            stepInfo(j)?.failed
              ? `<span class="j-fail">at ${esc(stepInfo(j).failed)}</span>`
              : ""
          }</div>
          <span class="branch hide-sm" title="${esc(j.title)}">${esc(j.branch)}</span>
          <span class="num dim hide-md">${j.startedAt ? `waited ${dur(waitMs(j))}` : "never started"}</span>
          <span class="num">${j.completedAt ? dur(runMs(j)) : j.startedAt ? `<span data-elapsed="${Date.parse(j.startedAt)}"></span>…` : ""}</span>
          <span class="dim hide-sm" data-ago="${Date.parse(j.createdAt)}"></span>
          <span class="j-acts">${jobActions(ui, j)}</span>
        </div>`)
        .join("");
      return row + `<div class="r-detail">${queued}${jobs}${more}</div>`;
    })
    .join("");
  const quiet = m.quietRepos.length
    ? `<p class="r-quiet">No recent Pi jobs: ${m.quietRepos.map((r) => link(r.url, r.name)).join("<span class='sep'>·</span>")}</p>`
    : "";
  return `<div class="r-head"><span>Repo</span><span>Latest</span><span>Last 16 jobs</span><span class="r">Passed</span><span class="r hide-md">Typical run</span><span class="r hide-sm">Last job</span></div>${rows}${quiet}`;
}

// ---------- Log viewer ----------

export function logBody(ex) {
  if (!ex.lines.length) return `<p class="log-empty">The log is empty.</p>`;
  const skipped = ex.skipped ? `<div class="log-skip">${ex.skipped.toLocaleString()} earlier lines not shown</div>` : "";
  const cut = ex.cut ? `<div class="log-skip">${ex.cut.toLocaleString()} later lines not shown</div>` : "";
  return skipped + `<pre>${ex.lines.map((l, i) => `<span class="ll ${l.kind}"${i === ex.firstError ? ' id="log-first-error"' : ""}>${esc(l.text) || " "}</span>`).join("")}</pre>` + cut;
}

// ---------- First load ----------
// Placeholders shaped like the real sections while GitHub's first fetch runs.

const sk = (cls) => `<span class="sk ${cls}"></span>`;
export const skeleton = {
  stats: () => Array.from({ length: 5 }, () => `<div class="stat">${sk("sk-v")}${sk("sk-k")}</div>`).join(""),
  timeline: (slots) =>
    Array.from({ length: slots }, (_, i) => `<div class="tl-lane"><span class="tl-label">Bay ${i + 1}</span><div class="tl-track sk"></div></div>`).join("") +
    `<div class="tl-axis"><span class="tl-label"></span><div class="tl-ticks"><span class="now loading-note" style="left:100%">loading GitHub history…</span></div></div>`,
  repos: () =>
    `<div class="r-head"><span>Repo</span><span>Latest</span><span>Last 16 jobs</span><span class="r">Passed</span><span class="r hide-md">Typical run</span><span class="r hide-sm">Last job</span></div>` +
    Array.from({ length: 4 }, () => `<div class="r-row sk-row">${sk("sk-name")}${sk("sk-chip")}${sk("sk-strip")}${sk("sk-num")}<span class="hide-md">${sk("sk-num")}</span><span class="hide-sm">${sk("sk-num")}</span></div>`).join(""),
};

// ---------- Clock-driven text ----------

/** Fill every clock-relative element under root. Cheap enough to run each second. */
export function tick(root, now) {
  for (const el of root.querySelectorAll("[data-clock]")) el.textContent = clock(now - +el.dataset.clock);
  for (const el of root.querySelectorAll("[data-ago]")) el.textContent = el.dataset.ago ? ago(+el.dataset.ago, now) : "…";
  for (const el of root.querySelectorAll("[data-elapsed]")) {
    const d = now - +el.dataset.elapsed;
    el.textContent = el.dataset.warn ? `waiting ${approx(d)}` : el.dataset.coarse && d >= 60e3 ? approx(d) : dur(d);
    if (el.dataset.warn) el.classList.toggle("long", d > +el.dataset.warn);
  }
  for (const el of root.querySelectorAll("[data-until]")) {
    const d = +el.dataset.until - now;
    // With every bay busy, a start "now" really means "whenever one finishes".
    el.textContent = d < 45e3 ? (el.dataset.busy ? "when a bay frees up" : "next up") : `starts in ~${approx(d)}`;
  }
  for (const el of root.querySelectorAll("[data-progress]")) {
    const exp = +el.dataset.exp, d = now - +el.dataset.progress;
    el.style.width = Number.isFinite(exp) && exp > 0 ? `${Math.min(100, (d / exp) * 100)}%` : "";
    el.classList.toggle("over", Number.isFinite(exp) && d > exp);
  }
  for (const el of root.querySelectorAll("[data-left]")) {
    const exp = +el.dataset.exp, d = now - +el.dataset.left;
    if (!Number.isFinite(exp)) { el.textContent = "no history yet"; continue; }
    el.textContent = d <= exp ? `~${approx(exp - d)} left` : `${approx(d - exp)} over typical`;
    el.classList.toggle("over", d > exp);
  }
}
