// Renders the Insights screen from buildInsights() output. One question: is CI getting
// slower or flakier? Charts are single-series small multiples (never two scales on one
// plot); every value in a hover card is also in the "Daily numbers" table.

import { esc, dur, pct, ago } from "./format.js";

const dayLabel = (ms) => new Date(ms).toLocaleDateString([], { month: "short", day: "numeric" });
const repoName = (full) => full.split("/")[1] ?? full;
const cores = (m) => (m / 1000).toFixed(m < 995 ? 2 : 1);
const gb = (b) => (b / 2 ** 30).toFixed(1);

/** Headline tile: the recent half of the window, against the half before it. */
function tile(label, now, before, fmt, higherIsBetter, half) {
  let change = `<span class="dim">no earlier data to compare yet</span>`;
  if (Number.isFinite(now) && Number.isFinite(before)) {
    const diff = now - before;
    const flat = Math.abs(diff) < Math.max(Math.abs(before) * 0.05, 1e-9);
    const better = diff > 0 === higherIsBetter;
    change = flat
      ? `<span class="dim">about the same as the ${half} days before (${fmt(before)})</span>`
      : `<span class="delta ${better ? "good" : "bad"}">${diff > 0 ? "▲" : "▼"} ${better ? "better" : "worse"}</span><span class="dim"> than the ${half} days before (${fmt(before)})</span>`;
  }
  return `<div class="i-tile"><div class="i-tile-k">${label}</div><div class="i-tile-v num">${Number.isFinite(now) ? fmt(now) : "—"}</div><div class="i-tile-d">${change}</div></div>`;
}

/** One measure per day as thin bars on its own scale. */
function dailyChart(title, ins, pick, fmt, { max, unit } = {}) {
  const values = ins.daily.map(pick);
  const top = max ?? Math.max(...values.filter(Number.isFinite), 0);
  const bars = ins.daily
    .map((d, i) => {
      const v = values[i];
      const tip = `${dayLabel(d.day)}|${Number.isFinite(v) ? fmt(v) : "no jobs"}|${d.jobs} job${d.jobs === 1 ? "" : "s"}${d.failed ? `, ${d.failed} failed` : ""}`;
      const h = Number.isFinite(v) && top > 0 ? Math.max(2, (v / top) * 100) : 0;
      return `<div class="i-col" tabindex="0" data-tip="${esc(tip)}" aria-label="${esc(tip.replaceAll("|", ", "))}"><i style="height:${h}%"${h ? "" : ' class="none"'}></i></div>`;
    })
    .join("");
  const at = (i) => `<span>${dayLabel(ins.daily[i].day)}</span>`;
  return `<figure class="i-chart">
    <figcaption>${title}<span class="dim">${unit ?? ""}</span></figcaption>
    <div class="i-plot"><span class="i-max num">${top > 0 ? fmt(top) : ""}</span><div class="i-bars">${bars}</div></div>
    <div class="i-axis num">${at(0)}${at(Math.floor(ins.days / 2))}${at(ins.days - 1)}</div>
  </figure>`;
}

function dailyTable(ins) {
  const rows = ins.daily
    .filter((d) => d.jobs)
    .reverse()
    .map((d) => `<tr><td>${dayLabel(d.day)}</td><td class="num">${d.jobs}</td><td class="num">${d.failed}</td><td class="num">${pct(d.passRate)}</td><td class="num">${dur(d.waitP50)}</td><td class="num">${dur(d.runP50)}</td></tr>`)
    .join("");
  return `<details class="i-table"><summary>Daily numbers</summary>
    <table><thead><tr><th>Day</th><th>Jobs</th><th>Failed</th><th>Passed</th><th>Typical wait</th><th>Typical run</th></tr></thead><tbody>${rows}</tbody></table>
  </details>`;
}

function flaky(ins, now) {
  if (!ins.flaky.length) return `<p class="i-empty">No flaky jobs: nothing both failed and passed on the same commit.</p>`;
  return `<ul class="i-list">${ins.flaky
    .slice(0, 8)
    .map((f) => `<li>
      <div class="i-main"><b>${esc(repoName(f.repo))}</b> · ${esc(f.name)}${f.step ? `<div class="dim">usually fails at ${esc(f.step)}</div>` : ""}</div>
      <div class="i-side"><span class="num">${f.flakyCommits} of ${f.commits}</span><span class="dim">commits · last ${ago(f.lastAt, now)}</span></div>
    </li>`)
    .join("")}</ul>`;
}

function steps(ins) {
  if (!ins.steps.length) return `<p class="i-empty">Step timings appear once the same job has passed twice.</p>`;
  const top = Math.max(...ins.steps.map((s) => s.p50));
  return `<ul class="i-list">${ins.steps
    .map((s) => {
      const trend = Number.isFinite(s.before) && Math.abs(s.p50 - s.before) > s.before * 0.1
        ? `<span class="delta ${s.p50 > s.before ? "bad" : "good"}">${s.p50 > s.before ? "▲ slower" : "▼ faster"}</span><span class="dim"> was ${dur(s.before)}</span>`
        : `<span class="dim">${s.runs} runs</span>`;
      return `<li>
        <div class="i-main">${esc(s.step)}<div class="dim">${esc(repoName(s.repo))} · ${esc(s.job)}</div><div class="i-bar"><i style="width:${(s.p50 / top) * 100}%"></i></div></div>
        <div class="i-side"><span class="num">${dur(s.p50)}</span><span>${trend}</span></div>
      </li>`;
    })
    .join("")}</ul>`;
}

function hours(ins) {
  const top = Math.max(...ins.hours.map((h) => (Number.isFinite(h.waitP50) ? h.waitP50 : 0)));
  const cells = ins.hours
    .map((h) => {
      const label = `${String(h.hour).padStart(2, "0")}:00`;
      const tip = `${label}|${h.jobs ? `typical wait ${dur(h.waitP50)}` : "no jobs"}|${h.jobs} job${h.jobs === 1 ? "" : "s"} started`;
      const level = h.jobs && top > 0 && Number.isFinite(h.waitP50) ? 12 + Math.round((h.waitP50 / top) * 88) : 0;
      return `<i tabindex="0" style="--level:${level}%" class="${h.jobs ? "" : "none"}" data-tip="${esc(tip)}" aria-label="${esc(tip.replaceAll("|", ", "))}"></i>`;
    })
    .join("");
  return `<div class="i-hours">${cells}</div>
    <div class="i-axis i-axis-hours num"><span>00:00</span><span>06:00</span><span>12:00</span><span>18:00</span><span>24:00</span></div>
    <div class="i-legend"><span class="dim">shorter wait</span><span class="i-ramp"></span><span class="dim">longer wait${top > 0 ? ` (up to ${dur(top)})` : ""}</span></div>`;
}

function usage(ins) {
  if (!ins.usage.length) return `<p class="i-empty">CPU and memory per job appear after Pitwall has watched a job run from start to finish.</p>`;
  return `<table class="i-usage"><thead><tr><th>Job</th><th>Typical CPU</th><th>Peak CPU</th><th>Peak memory</th><th>Runs</th></tr></thead><tbody>${ins.usage
    .slice(0, 8)
    .map((u) => `<tr><td><b>${esc(repoName(u.repo))}</b> · ${esc(u.name)}</td><td class="num">${cores(u.cpuAvg)} cores</td><td class="num">${cores(u.cpuPeak)} cores</td><td class="num">${gb(u.memPeak)} GB</td><td class="num">${u.runs}</td></tr>`)
    .join("")}</tbody></table>`;
}

export function insights(ins, now) {
  if (!ins.total.jobs) {
    return `<div class="card onboard"><b>No history yet</b><span>Pitwall records each job as it finishes. Trends, flaky jobs and slow steps appear here as history builds up.</span></div>`;
  }
  const building = ins.daysOfData < ins.days
    ? `<p class="i-note">History covers ${ins.daysOfData} day${ins.daysOfData === 1 ? "" : "s"} so far (${ins.total.jobs} jobs). Pitwall keeps 90 days, so these fill in over time.</p>`
    : "";
  // Draw from the first day that has jobs (two weeks at least), so young history isn't a row of gaps.
  const first = ins.daily.findIndex((d) => d.jobs);
  const skip = Math.max(0, Math.min(first, ins.daily.length - 14));
  const span = { ...ins, daily: ins.daily.slice(skip), days: ins.daily.length - skip };
  return `${building}
    <div class="i-tiles card">
      ${tile(`Pass rate, last ${ins.half} days`, ins.recent.passRate, ins.before.passRate, pct, true, ins.half)}
      ${tile(`Typical wait, last ${ins.half} days`, ins.recent.waitP50, ins.before.waitP50, dur, false, ins.half)}
      ${tile(`Typical run, last ${ins.half} days`, ins.recent.runP50, ins.before.runP50, dur, false, ins.half)}
    </div>
    <section class="card i-daily">
      <h2>Day by day <span class="count">last ${span.days} days</span></h2>
      <div class="i-charts">
        ${dailyChart("Pass rate", span, (d) => d.passRate, pct, { max: 1 })}
        ${dailyChart("Typical wait", span, (d) => d.waitP50, dur)}
        ${dailyChart("Typical run", span, (d) => d.runP50, dur)}
      </div>
      ${dailyTable(ins)}
    </section>
    <div class="i-two">
      <div class="i-stack">
        <section class="card"><h2>Flaky jobs <span class="count">failed and passed on the same commit</span></h2>${flaky(ins, now)}</section>
        <section class="card"><h2>When jobs wait <span class="count">by hour a job was queued</span></h2>${hours(ins)}</section>
      </div>
      <section class="card"><h2>Slowest steps <span class="count">typical time in passing jobs</span></h2>${steps(ins)}</section>
    </div>
    <section class="card"><h2>What jobs use <span class="count">sampled from the runner pod while it ran</span></h2>${usage(ins)}</section>`;
}
