import assert from "node:assert/strict";
import { test } from "node:test";
import { replayFileName, replayHtml } from "../src/replay-export.js";
import { historyRec, MIN } from "./helpers.js";

const DAY0 = new Date(2026, 11, 10).getTime(); // local midnight
const at = (h, m = 0) => DAY0 + (h * 60 + m) * MIN;
const NOW = DAY0 + 24 * 60 * MIN;
const T1 = [{ id: "t1", name: "garage", slots: 2 }];

let id = 1;
const rec = (created, started, completed, over = {}) =>
  historyRec({ id: id++, target: "t1", created, started, completed, ...over });

/** The embedded data, parsed: the JSON between its script tags. */
function embedded(html) {
  const m = html.match(/<script id="replay-data" type="application\/json">([\s\S]*?)<\/script>/);
  assert.ok(m, "the data script is there");
  assert.ok(!m[1].includes("</script>"), "no raw closing tag inside the JSON");
  return JSON.parse(m[1]);
}

test("one self-contained page: inline styles and viewer, no outside files", () => {
  const html = replayHtml([rec(at(9), at(9, 5), at(9, 30))], DAY0, NOW, T1);
  assert.match(html, /^<!doctype html>/i);
  assert.match(html, /<html lang="en">/);
  assert.match(html, /<title>Pitwall replay · /);
  assert.match(html, /<style>/);
  assert.match(html, /id="play"/);
  assert.match(html, /id="scrub"/);
  assert.match(html, /id="speed"/);
  assert.doesNotMatch(html, /https?:\/\//);
  assert.doesNotMatch(html, /<script[^>]+src=/i);
  assert.doesNotMatch(html, /<link[^>]+href=/i);
  assert.equal((html.match(/<\/script>/g) ?? []).length, 2, "only the data and the viewer");
});

test("the frames are precomputed and the summary says what happened", () => {
  const h = [
    rec(at(9), at(9, 5), at(9, 25), { name: "build" }),
    rec(at(9, 2), at(9, 8), at(9, 18), { name: "tests", result: "failure", failed: "Run tests" }),
    rec(at(9, 10), at(9, 30), at(9, 40), { name: "deploy" }),
  ];
  const html = replayHtml(h, DAY0, NOW, T1);
  const d = embedded(html);
  assert.equal(d.v, 1);
  assert.equal(d.summary.jobs, 3);
  assert.equal(d.summary.failures, 1);
  assert.ok(d.summary.peak.queue >= 1);
  assert.ok(d.frames.length > 10);
  // One frame a minute, in order, from the first moment to the end.
  for (let i = 1; i < d.frames.length; i++) assert.equal(d.frames[i].t - d.frames[i - 1].t, MIN);
  assert.equal(d.frames[0].t, at(8, 59));
  assert.equal(d.frames.at(-1).t, d.to);
  // A frame in the middle of the rush has a busy bay and a queue.
  const busy = d.frames.find((f) => f.running > 0 && f.waiting > 0);
  assert.ok(busy, "some frame has both");
  assert.ok(busy.targets.some((T) => T.bays.some((b) => b.job)));
  assert.ok(html.includes("3 jobs"));
  assert.match(html, /1 failed/);
  assert.match(html, /queue peaked at \d+ around /);
});

test("a job name can't close the data script", () => {
  const evil = '</script><script>alert("x")</script>';
  const html = replayHtml([rec(at(9), at(9), at(9, 30), { name: evil })], DAY0, NOW, T1);
  assert.equal((html.match(/<\/script>/g) ?? []).length, 2, "the data and the viewer only");
  assert.ok(!html.includes("<script>alert"));
  const d = embedded(html); // would stop at the injected tag if it were raw
  assert.ok(d.frames.some((f) => f.targets.some((T) => T.bays.some((b) => b.job && b.job.name === evil))));
});

test("names are escaped inside the embedded data, never raw markup", () => {
  const name = '<b>"garage" & co</b>';
  const html = replayHtml([rec(at(9), at(9), at(9, 30))], DAY0, NOW, [{ id: "t1", name, slots: 2 }]);
  assert.ok(!html.includes(name), "no raw markup from a name");
  assert.ok(html.includes("\\u003cb>"), "the < is written as \\u003c inside the data script");
  const d = embedded(html);
  assert.ok(
    d.frames.some((f) => f.targets.some((T) => T.name === name)),
    "and reads back as it was",
  );
});

test("an empty day makes a page with nothing to play", () => {
  const html = replayHtml([], DAY0, NOW, T1);
  const d = embedded(html);
  assert.equal(d.frames.length, 1);
  assert.equal(d.summary.jobs, 0);
  assert.equal(d.summary.failures, 0);
  assert.equal(d.summary.peak.queue, 0);
  assert.match(html, /No jobs ran on this day\./);
  assert.match(html, /id="play"/);
});

test("the file is named for the local day", () => {
  assert.equal(replayFileName(new Date(2026, 0, 5, 14, 30).getTime()), "pitwall-replay-2026-01-05.html");
});
