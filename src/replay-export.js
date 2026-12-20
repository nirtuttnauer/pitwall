// @ts-check
// Replay export: one past day as a single HTML file, to keep, mail or share. The page carries
// its own CSS, its frames (precomputed here with the same logic the Replay screen uses) and a
// small vanilla-JS viewer, so it opens from disk with no server and no network.

import { esc, timeLabel } from "./format.js";
import { firstMoment, frameAt, replayDay, SPEEDS } from "./replay.js";

const MIN = 60_000;

/**
 * A job in a frame, as the viewer draws it.
 * @typedef {Object} ExportJob
 * @property {string} name
 * @property {string} repo
 * @property {string} kind
 * @property {string | null} failed
 */

/**
 * One bay at one moment.
 * @typedef {Object} ExportBay
 * @property {number} lane
 * @property {string} state
 * @property {number} progress
 * @property {number} elapsed
 * @property {ExportJob | null} job
 */

/**
 * One target at one moment.
 * @typedef {Object} ExportTarget
 * @property {string} id
 * @property {string} name
 * @property {ExportBay[]} bays
 * @property {{ name: string, repo: string, created: number }[]} waiting
 */

/**
 * The wall at one moment, small enough to embed.
 * @typedef {Object} ExportFrame
 * @property {number} t
 * @property {ExportTarget[]} targets
 * @property {number} running
 * @property {number} waiting
 * @property {number} passed
 * @property {number} failed
 * @property {number} cancelled
 */

/**
 * One frame, stripped to what the viewer draws: job names and states, not every record field.
 * @param {import("./replay.js").Frame} f
 * @returns {ExportFrame}
 */
function frameData(f) {
  return {
    t: f.t,
    running: f.running,
    waiting: f.waiting,
    passed: f.passed,
    failed: f.failed,
    cancelled: f.cancelled,
    targets: f.targets.map((T) => ({
      id: T.id,
      name: T.name,
      bays: T.bays.map((b) => ({
        lane: b.lane,
        state: b.state,
        progress: Math.round(Math.min(1, Math.max(0, b.progress)) * 1000) / 1000,
        elapsed: b.elapsed,
        job: b.job && { name: b.job.name, repo: b.job.repo, kind: b.job.kind, failed: b.job.failed },
      })),
      waiting: T.waiting.map((j) => ({ name: j.name, repo: j.repo, created: j.created })),
    })),
  };
}

/**
 * JSON that can't close its script tag or break a line: every "<" is written as \u003c, which
 * JSON.parse turns back into the name it was.
 * @param {unknown} value
 * @returns {string}
 */
const jsonForScript = (value) =>
  JSON.stringify(value)
    .replace(/</g, "\\u003c")
    .replace(/\u2028/g, "\\u2028")
    .replace(/\u2029/g, "\\u2029");

/** The day, spelled out: "Thursday, December 10, 2026". @param {number} day @returns {string} */
const longDay = (day) =>
  new Date(day).toLocaleDateString([], { weekday: "long", day: "numeric", month: "long", year: "numeric" });

/**
 * The attachment's name for a day, in local time: pitwall-replay-YYYY-MM-DD.html.
 * @param {number} day
 * @returns {string}
 */
export function replayFileName(day) {
  const d = new Date(day);
  /** @param {number} n @returns {string} */
  const pad = (n) => String(n).padStart(2, "0");
  return `pitwall-replay-${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}.html`;
}

/**
 * The day in one sentence: what ran, what failed, and how bad the queue got.
 * @param {import("./replay.js").Replay} rp
 * @returns {string}
 */
function summaryText(rp) {
  if (!rp.jobs.length) return "No jobs ran on this day.";
  const jobs = `${rp.jobs.length} job${rp.jobs.length === 1 ? "" : "s"}`;
  const failed = rp.failures.length ? `${rp.failures.length} failed` : "none failed";
  const peak = rp.peak.queue
    ? `the queue peaked at ${rp.peak.queue} around ${timeLabel(rp.peak.at)}`
    : "nothing ever had to wait";
  return `${jobs} · ${failed} · ${peak}.`;
}

const CSS = `
:root {
  color-scheme: light dark;
  --bg: #f4f2ee;
  --panel: #ffffff;
  --well: #efede8;
  --ink: #1b1916;
  --dim: #6d675f;
  --line: #e0dcd4;
  --run: #d9820b;
  --pass: #2f8f57;
  --fail: #cf3f3f;
  --shadow: 0 1px 2px rgba(20, 16, 10, .05), 0 10px 30px rgba(20, 16, 10, .06);
}
@media (prefers-color-scheme: dark) {
  :root {
    --bg: #121110;
    --panel: #1c1a18;
    --well: #252220;
    --ink: #f2efe9;
    --dim: #a49d92;
    --line: #2e2b27;
    --run: #f0a02a;
    --pass: #4cc07d;
    --fail: #ef5b5b;
    --shadow: 0 1px 2px rgba(0, 0, 0, .3), 0 10px 30px rgba(0, 0, 0, .25);
  }
}
* { box-sizing: border-box; }
body {
  margin: 0;
  background: var(--bg);
  color: var(--ink);
  font: 14px/1.5 ui-sans-serif, system-ui, -apple-system, "Segoe UI", sans-serif;
}
.page { max-width: 1040px; margin: 0 auto; padding: 40px 20px 64px; display: grid; gap: 20px; }
.cap { margin: 0; font-size: 11px; font-weight: 600; letter-spacing: .14em; text-transform: uppercase; color: var(--run); }
h1 { margin: 4px 0 0; font-size: clamp(26px, 5vw, 38px); line-height: 1.1; letter-spacing: -.03em; }
.summary { margin: 6px 0 0; color: var(--dim); font-size: 15px; }
.panel { background: var(--panel); border: 1px solid var(--line); border-radius: 14px; box-shadow: var(--shadow); }
.player { padding: 16px 18px 14px; display: grid; gap: 12px; }
.bar { display: flex; flex-wrap: wrap; align-items: center; gap: 12px; }
.play {
  min-width: 84px; height: 36px; padding: 0 16px; border: 0; border-radius: 8px;
  background: var(--run); color: #1a1203; font: inherit; font-weight: 700; cursor: pointer;
}
.play:hover { filter: brightness(1.06); }
.scrub { flex: 1 1 220px; accent-color: var(--run); cursor: ew-resize; }
.clock { font: 500 22px/1 ui-monospace, SFMono-Regular, Menlo, monospace; min-width: 74px; text-align: right; }
.speed {
  height: 34px; padding: 0 8px; border: 1px solid var(--line); border-radius: 8px;
  background: var(--panel); color: var(--ink); font: inherit;
}
.meta { display: flex; flex-wrap: wrap; gap: 6px 18px; font-size: 12.5px; color: var(--dim); }
.meta b { color: var(--ink); font-weight: 600; }
.wall { display: grid; gap: 16px; }
.target { background: var(--panel); border: 1px solid var(--line); border-radius: 14px; box-shadow: var(--shadow); padding: 16px 18px; display: grid; gap: 12px; }
.target-h { margin: 0; font-size: 15px; display: flex; align-items: baseline; gap: 10px; }
.slots { color: var(--dim); font-weight: 400; font-size: 12.5px; }
.bays { display: grid; grid-template-columns: repeat(auto-fill, minmax(190px, 1fr)); gap: 10px; }
.bay { border: 1px solid var(--line); border-radius: 10px; padding: 9px 11px; display: grid; gap: 5px; min-height: 92px; align-content: start; background: var(--well); }
.bay.free { border-style: dashed; opacity: .55; }
.bay.running { border-color: color-mix(in oklab, var(--run) 55%, var(--line)); }
.bay.boxed { border-color: color-mix(in oklab, var(--pass) 40%, var(--line)); }
.bay-top { display: flex; justify-content: space-between; gap: 8px; align-items: center; }
.lane { font: 600 10.5px/1 ui-monospace, SFMono-Regular, Menlo, monospace; letter-spacing: .08em; text-transform: uppercase; color: var(--dim); }
.tag { font-size: 10.5px; font-weight: 700; letter-spacing: .05em; text-transform: uppercase; }
.tag.running { color: var(--run); }
.tag.success { color: var(--pass); }
.tag.failure { color: var(--fail); }
.tag.cancelled, .tag.skipped, .tag.free { color: var(--dim); }
.job { font-weight: 600; font-size: 13px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.repo { font: 11px/1.3 ui-monospace, SFMono-Regular, Menlo, monospace; color: var(--dim); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.track { height: 6px; border-radius: 3px; background: color-mix(in oklab, var(--run) 18%, transparent); overflow: hidden; }
.fill { display: block; height: 100%; background: var(--run); border-radius: 3px; }
.bay .clock { font-size: 11.5px; min-width: 0; text-align: left; color: var(--dim); }
.waiting { border-top: 1px solid var(--line); padding-top: 10px; display: grid; gap: 6px; }
.wait-h { margin: 0; font-size: 12px; font-weight: 600; color: var(--dim); }
.queue { margin: 0; padding: 0; list-style: none; display: grid; gap: 4px; }
.queue li { display: grid; grid-template-columns: minmax(0, 1fr) auto auto; gap: 10px; align-items: baseline; font-size: 12.5px; }
.qname { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.qrepo { color: var(--dim); font: 11px ui-monospace, SFMono-Regular, Menlo, monospace; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.qclock { color: var(--dim); font: 11px ui-monospace, SFMono-Regular, Menlo, monospace; }
.none, .empty { margin: 0; color: var(--dim); font-size: 12.5px; }
.empty { padding: 28px; text-align: center; background: var(--panel); border: 1px dashed var(--line); border-radius: 14px; }
.foot { margin: 4px 0 0; text-align: center; color: var(--dim); font-size: 12px; }
@media (max-width: 560px) {
  .clock { min-width: 0; }
  .queue li { grid-template-columns: minmax(0, 1fr) auto; }
  .qrepo { display: none; }
}
`;

// The viewer: plain DOM building (never innerHTML with the data), so a job name can't become
// markup. No backticks or ${} here: this string is embedded in the page as it is.
const VIEWER = `
(function () {
  var data = JSON.parse(document.getElementById("replay-data").textContent);
  var frames = data.frames;
  var scrub = document.getElementById("scrub");
  var playBtn = document.getElementById("play");
  var clock = document.getElementById("clock");
  var speed = document.getElementById("speed");
  var wall = document.getElementById("wall");
  var tally = document.getElementById("tally");
  var at = document.getElementById("at");
  var WORD = { success: "Passed", failure: "Failed", cancelled: "Cancelled", skipped: "Skipped" };
  var i = 0;
  var pos = 0;
  var playing = false;
  var raf = 0;
  var last = 0;

  function pad(n) { return n < 10 ? "0" + n : String(n); }
  function time(ms) {
    return new Date(ms).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
  }
  function elapsed(ms) {
    if (!isFinite(ms) || ms < 0) ms = 0;
    var s = Math.floor(ms / 1000);
    var m = Math.floor(s / 60);
    var h = Math.floor(m / 60);
    return h ? h + ":" + pad(m % 60) + ":" + pad(s % 60) : m + ":" + pad(s % 60);
  }
  function el(tag, cls, text) {
    var e = document.createElement(tag);
    if (cls) e.className = cls;
    if (text !== undefined) e.textContent = text;
    return e;
  }

  function bay(b) {
    var card = el("div", "bay " + (b.job ? b.state : "free"));
    var top = el("div", "bay-top");
    top.append(el("span", "lane", "Bay " + (b.lane + 1)));
    if (!b.job) top.append(el("span", "tag free", "Free"));
    else if (b.state === "running") top.append(el("span", "tag running", "Running"));
    else top.append(el("span", "tag " + b.job.kind, WORD[b.job.kind] || b.job.kind));
    card.append(top);
    if (b.job) {
      card.append(el("div", "job", b.job.name));
      card.append(el("div", "repo", b.job.repo));
      if (b.state === "running") {
        var track = el("div", "track");
        var fill = el("i", "fill");
        fill.style.width = Math.round(Math.min(1, Math.max(0, b.progress)) * 100) + "%";
        track.append(fill);
        card.append(track);
      }
      card.append(el("div", "clock", elapsed(b.elapsed)));
    }
    return card;
  }

  function waiting(T, t) {
    var box = el("div", "waiting");
    box.append(el("h3", "wait-h", "Waiting " + T.waiting.length));
    if (!T.waiting.length) {
      box.append(el("p", "none", "Nobody waiting."));
      return box;
    }
    var list = el("ol", "queue");
    T.waiting.forEach(function (j) {
      var li = el("li");
      li.append(el("span", "qname", j.name));
      li.append(el("span", "qrepo", j.repo));
      li.append(el("span", "qclock", elapsed(t - j.created)));
      list.append(li);
    });
    box.append(list);
    return box;
  }

  function target(T, t) {
    var sec = el("section", "target");
    var h = el("h2", "target-h");
    h.append(el("span", "", T.name));
    h.append(el("span", "slots", T.bays.length + (T.bays.length === 1 ? " bay" : " bays")));
    sec.append(h);
    var bays = el("div", "bays");
    T.bays.forEach(function (b) { bays.append(bay(b)); });
    sec.append(bays);
    sec.append(waiting(T, t));
    return sec;
  }

  function render() {
    var f = frames[i];
    clock.textContent = time(f.t);
    scrub.value = String(i);
    tally.textContent = f.passed + " passed · " + f.failed + " failed" + (f.cancelled ? " · " + f.cancelled + " cancelled" : "");
    at.textContent = f.running + " running · " + f.waiting + " waiting";
    var kids = f.targets.map(function (T) { return target(T, f.t); });
    if (!kids.length) kids.push(el("p", "empty", "No jobs ran on this day."));
    wall.replaceChildren.apply(wall, kids);
  }

  function stop() {
    playing = false;
    playBtn.textContent = "Play";
    if (raf) cancelAnimationFrame(raf);
    raf = 0;
  }

  function start() {
    if (i >= frames.length - 1) { i = 0; pos = 0; render(); }
    playing = true;
    playBtn.textContent = "Pause";
    last = performance.now();
    raf = requestAnimationFrame(tick);
  }

  function tick(now) {
    if (!playing) return;
    pos += ((now - last) / 1000) * Number(speed.value);
    last = now;
    if (pos >= frames.length - 1) {
      pos = frames.length - 1;
      i = frames.length - 1;
      render();
      stop();
      return;
    }
    i = Math.floor(pos);
    render();
    raf = requestAnimationFrame(tick);
  }

  playBtn.addEventListener("click", function () { if (playing) stop(); else start(); });
  scrub.addEventListener("input", function () {
    stop();
    i = Number(scrub.value);
    pos = i;
    render();
  });
  document.addEventListener("keydown", function (e) {
    var tag = e.target && e.target.tagName ? e.target.tagName : "";
    if (/input|select|textarea|button/i.test(tag)) return;
    if (e.key === " ") {
      e.preventDefault();
      if (playing) stop(); else start();
    } else if (e.key === "ArrowLeft" || e.key === "ArrowRight") {
      e.preventDefault();
      stop();
      i = Math.min(frames.length - 1, Math.max(0, i + (e.key === "ArrowRight" ? 1 : -1)));
      pos = i;
      render();
    }
  });
  render();
})();
`;

/**
 * One day of history as a complete HTML document: the summary, the wall at every minute, and
 * a viewer to play it back. Self-contained: inline CSS and JS, no outside URLs.
 * @param {import("./replay.js").HistoryLine[]} history
 * @param {number} day
 * @param {number} now
 * @param {import("./replay.js").Target[]} [targets]
 * @returns {string}
 */
export function replayHtml(history, day, now, targets = []) {
  const rp = replayDay(history, day, now, targets);
  /** @type {ExportFrame[]} */
  const frames = [];
  if (rp.jobs.length) {
    const start = firstMoment(rp);
    for (let t = start; t <= rp.to; t += MIN) frames.push(frameData(frameAt(rp, t)));
    if (frames[frames.length - 1].t !== rp.to) frames.push(frameData(frameAt(rp, rp.to)));
  } else {
    // Nothing to play: one frame is the whole replay.
    frames.push(frameData(frameAt(rp, rp.from)));
  }
  const last = frames[frames.length - 1];
  const data = {
    v: 1,
    day,
    from: rp.from,
    to: rp.to,
    summary: {
      jobs: rp.jobs.length,
      failures: rp.failures.length,
      peak: rp.peak,
      passed: last.passed,
      failed: last.failed,
      cancelled: last.cancelled,
    },
    frames,
  };
  // The speeds are replay milliseconds per real second; a frame is one minute.
  const speeds = SPEEDS.map(
    (x) => `<option value="${x.ms / MIN}"${x.key === "15m" ? " selected" : ""}>${esc(x.label)}</option>`,
  ).join("\n          ");
  const first = frames[0];
  const title = `Pitwall replay · ${longDay(day)}`;
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${esc(title)}</title>
<style>${CSS}</style>
</head>
<body>
<div class="page">
  <header>
    <p class="cap">Pitwall · Replay</p>
    <h1>${esc(longDay(day))}</h1>
    <p class="summary">${esc(summaryText(rp))}</p>
  </header>
  <section class="panel player" aria-label="Playback">
    <div class="bar">
      <button id="play" class="play" type="button">Play</button>
      <input id="scrub" class="scrub" type="range" min="0" max="${frames.length - 1}" step="1" value="0" aria-label="Replay time">
      <output id="clock" class="clock">${esc(timeLabel(first.t))}</output>
      <select id="speed" class="speed" aria-label="Playback speed">
          ${speeds}
      </select>
    </div>
    <div class="meta">
      <span id="tally"><b>${first.passed}</b> passed · <b>${first.failed}</b> failed${first.cancelled ? ` · <b>${first.cancelled}</b> cancelled` : ""}</span>
      <span id="at"><b>${first.running}</b> running · <b>${first.waiting}</b> waiting</span>
    </div>
  </section>
  <main id="wall" class="wall"></main>
  <p class="foot">A day of Pitwall's history, kept in one file: no server needed.</p>
</div>
<script id="replay-data" type="application/json">${jsonForScript(data)}</script>
<script>${VIEWER}</script>
</body>
</html>`;
}
