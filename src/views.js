// Section renderers. Each returns an HTML string that only changes when its data does:
// anything that moves with the clock is left as a data-* attribute for tick() to fill.

import { esc, approx, hourLabel, pct, dur, ago, timeLabel, clock } from "./format.js";
import { KIND_LABEL, waitMs, runMs, stepInfo } from "./model.js";

const link = (href, text, cls = "") => `<a class="${cls}" href="${esc(href)}" target="_blank" rel="noreferrer">${esc(text)}</a>`;
const chip = (k) => `<span class="chip ${k}">${KIND_LABEL[k]}</span>`;

// ---------- Bays ----------

export function bays(m) {
  return m.bays
    .map((b, i) => {
      const n = `<span class="bay-n">Bay ${i + 1}</span>`;
      if (b.idle) {
        return `<article class="bay idle">
          <header>${n}<span class="state">Idle</span></header>
          <div class="idle-msg"><span>Free for the next job</span>${Number.isFinite(b.lastDone) ? `<span class="dim">last one finished <span data-ago="${b.lastDone}"></span></span>` : ""}</div>
        </article>`;
      }
      const j = b.job;
      const st = j && stepInfo(j);
      // Steps are the truest progress; fall back to elapsed vs typical run time.
      const bar = st
        ? `<div class="steps" role="img" aria-label="Step ${st.currentIndex + 1} of ${st.total}">${st.steps
            .map((s) => `<i class="${s.status === "in_progress" ? "current" : s.conclusion === "failure" ? "failed" : s.status === "completed" ? "done" : "pending"}" title="${esc(s.name)}"></i>`)
            .join("")}</div>`
        : `<div class="track${Number.isFinite(b.expected) ? "" : " unknown"}"><i data-progress="${b.since}" data-exp="${b.expected}"></i></div>`;
      const stepLine = st?.current
        ? `<div class="bay-step"><span class="num">${st.currentIndex + 1}/${st.total}</span>${esc(st.current)}</div>`
        : "";
      return `<article class="bay busy">
        <header>${n}<span class="state"><i class="pulse"></i>Running</span><span class="clock num" data-clock="${b.since}"></span></header>
        <div class="bay-body">
          <div class="bay-repo">${esc(b.repo)}</div>
          <div class="bay-job">${j ? link(j.url, j.name) : `<span class="dim">${m.loading ? "Loading job…" : "Starting runner…"}</span>`}</div>
          <div class="bay-meta">${j ? `<span class="branch">${esc(j.branch)}</span><span class="title">${esc(j.title)}</span>` : `<span class="branch">${esc(b.pod.name)}</span>`}</div>
        </div>
        ${stepLine}
        <footer>
          ${bar}
          <span class="eta num" data-left="${b.since}" data-exp="${b.expected}"></span>
        </footer>
      </article>`;
    })
    .join("");
}

// ---------- Pi vitals (header) ----------

export function vitals(v) {
  if (!v) return "";
  const perCore = v.load / v.cpus;
  const temp = Number.isFinite(v.tempMilliC) ? v.tempMilliC / 1000 : NaN;
  const mem = 1 - v.memAvailable / v.memTotal;
  const item = (label, value, level, title) =>
    `<span class="vital ${level}" title="${esc(title)}"><span class="vital-k">${label}</span><span class="num">${value}</span></span>`;
  return [
    item("load", v.load.toFixed(1), perCore > 1.5 ? "hot" : perCore > 0.9 ? "warm" : "", `1-minute load average on ${v.cpus} cores (${perCore.toFixed(1)} per core)`),
    Number.isFinite(temp) && item("temp", `${Math.round(temp)}°`, temp > 75 ? "hot" : temp > 65 ? "warm" : "", "CPU temperature"),
    item("mem", pct(mem), mem > 0.9 ? "hot" : mem > 0.8 ? "warm" : "", `${(v.memTotal * mem / 2 ** 30).toFixed(1)} of ${(v.memTotal / 2 ** 30).toFixed(1)} GB in use`),
  ].filter(Boolean).join("");
}

// ---------- Queue ----------

export function queue(m) {
  if (!m.queue.length) {
    return `<div class="q-empty"><b>Nothing waiting</b><span>New jobs start as soon as a bay is free.</span></div>`;
  }
  return `<ol class="q-list">${m.queue
    .map(({ job: j, since, startsAt }, i) => `<li>
      <span class="q-pos num">${i + 1}</span>
      <div class="q-main">
        <div class="q-line"><span class="q-repo">${esc(j.repo)}</span>${link(j.url, j.name, "q-job")}</div>
        <div class="q-sub"><span class="branch">${esc(j.branch)}</span><span class="dim">${esc(j.event.replace("_", " "))}</span></div>
      </div>
      <div class="q-time">
        <span class="q-wait num" data-elapsed="${since}" data-warn="600000"></span>
        <span class="q-eta" data-until="${startsAt}"></span>
      </div>
    </li>`)
    .join("")}</ol>`;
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
  const stat = (value, label, sub = "", meter) => `<div class="stat">
      <div class="stat-v num">${value}</div>
      <div class="stat-k">${label}</div>
      ${meter !== undefined ? `<div class="meter"><i style="width:${Math.round(Math.min(1, Math.max(0, meter || 0)) * 100)}%"></i></div>` : ""}
      ${sub ? `<div class="stat-sub">${sub}</div>` : ""}
    </div>`;
  return (
    stat(x.jobs, "jobs", x.failed ? `<span class="bad">${x.failed} failed</span>` : "none failed") +
    stat(pct(x.passRate), "passed", "", Number.isFinite(x.passRate) ? x.passRate : 0) +
    stat(dur(x.waitP50), "typical wait", `slowest 10%: ${dur(x.waitP90)}`) +
    stat(dur(x.runP50), "typical run") +
    stat(pct(x.busy), "bays busy", "", x.busy)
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
  const lanes = m.lanes
    .map((lane, li) => {
      const bars = lane
        .map((s) => {
          const idx = timelineSpans.push(s) - 1;
          const left = at(s.start), width = Math.max(at(s.end) - left, 0.25);
          return `<span class="tl-bar ${s.job.kind}" style="left:${left}%;width:${width}%" data-i="${idx}"></span>`;
        })
        .join("");
      return `<div class="tl-lane"><span class="tl-label">Bay ${li + 1}</span><div class="tl-track">${grid}${bars}</div></div>`;
    })
    .join("");
  const ticks = hours
    .filter((h) => h < now - step * 0.35) // keep clear of the "now" label
    .map((h) => `<span style="left:${at(h)}%">${hourLabel(h)}</span>`)
    .join("") + `<span class="now" style="left:100%">now</span>`;
  const empty = !timelineSpans.length ? `<div class="tl-empty">No jobs ran in this window.</div>` : "";
  return `${lanes}<div class="tl-axis"><span class="tl-label"></span><div class="tl-ticks">${ticks}</div></div>${empty}`;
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

function strip(jobs, n = 16) {
  return Array.from({ length: n }, (_, i) => jobs[n - 1 - i])
    .map((j) => (j ? `<i class="${j.kind}" title="${esc(`${j.name} · ${KIND_LABEL[j.kind]}`)}"></i>` : `<i class="none"></i>`))
    .join("");
}

const JOBS_SHOWN = 10;

/** open: repos expanded; showAll: expanded repos listing every job, not just the latest 10. */
export function repos(m, open, showAll) {
  if (!m.activeRepos.length && !m.quietRepos.length) return `<div class="r-empty">Waiting for the Pi to list its repos…</div>`;
  const rows = m.activeRepos
    .map((r) => {
      const isOpen = open.has(r.name);
      const live = [r.running && `<span class="count running">${r.running} running</span>`, r.queued && `<span class="count queued">${r.queued} queued</span>`]
        .filter(Boolean).join("");
      const row = `<div class="r-row${isOpen ? " open" : ""}" data-repo="${esc(r.name)}" role="button" tabindex="0" aria-expanded="${isOpen}">
        <div class="r-name"><span class="caret"></span>${esc(r.name)}${live}</div>
        <div class="r-latest">${chip(r.last.kind)}<span class="branch">${esc(r.last.branch)}</span></div>
        <div class="r-strip">${strip(r.jobs)}</div>
        <div class="r-num num">${pct(r.passRate)}</div>
        <div class="r-num num hide-md">${dur(r.runP50)}</div>
        <div class="r-num dim hide-sm" data-ago="${r.lastAt}"></div>
      </div>`;
      if (!isOpen) return row;
      const shown = showAll.has(r.name) ? r.jobs : r.jobs.slice(0, JOBS_SHOWN);
      const more = r.jobs.length > shown.length
        ? `<button type="button" class="j-more" data-more="${esc(r.name)}">Show all ${r.jobs.length} jobs</button>`
        : "";
      const jobs = shown
        .map((j) => `<div class="j-row">
          ${chip(j.kind)}
          <div class="j-name">${link(j.url, j.name)}${
            stepInfo(j)?.failed
              ? `<span class="j-fail">at ${esc(stepInfo(j).failed)}</span>`
              : `<span class="j-title">${esc(j.title)}</span>`
          }</div>
          <span class="branch hide-sm">${esc(j.branch)}</span>
          <span class="num dim hide-md">${j.startedAt ? `waited ${dur(waitMs(j))}` : ""}</span>
          <span class="num">${j.completedAt ? dur(runMs(j)) : j.startedAt ? `<span data-elapsed="${Date.parse(j.startedAt)}"></span>…` : ""}</span>
          <span class="dim hide-sm" data-ago="${Date.parse(j.createdAt)}"></span>
        </div>`)
        .join("");
      return row + `<div class="r-detail">${jobs}${more}</div>`;
    })
    .join("");
  const quiet = m.quietRepos.length
    ? `<p class="r-quiet">No recent Pi jobs: ${m.quietRepos.map((r) => link(r.url, r.name)).join("<span class='sep'>·</span>")}</p>`
    : "";
  return `<div class="r-head"><span>Repo</span><span>Latest</span><span>Last 16 jobs</span><span class="r">Passed</span><span class="r hide-md">Typical run</span><span class="r hide-sm">Last job</span></div>${rows}${quiet}`;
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
    el.textContent = el.dataset.warn ? `waiting ${approx(d)}` : dur(d);
    if (el.dataset.warn) el.classList.toggle("long", d > +el.dataset.warn);
  }
  for (const el of root.querySelectorAll("[data-until]")) {
    const d = +el.dataset.until - now;
    el.textContent = d < 45e3 ? "next up" : `starts in ~${approx(d)}`;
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
