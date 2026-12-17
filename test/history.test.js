import assert from "node:assert/strict";
import { test } from "node:test";
import { KEEP_MS, parseLines, prune, toLines } from "../src/history.js";
import { historyRec } from "./helpers.js";

const NOW = Date.parse("2026-06-01T00:00:00Z");
const rec = (id, ms) => historyRec({ id, completed: ms, status: "success" });

test("parseLines keeps whole records, and skips blank or damaged lines", () => {
  const good = rec(1, NOW);
  const text = [
    JSON.stringify(good),
    "",
    "not json",
    "{",
    JSON.stringify({ id: "x", repo: "a/b" }), // id isn't a number
    JSON.stringify({ id: 2 }), // no repo
    JSON.stringify({ ...rec(3, NOW), repo: 7 }), // repo isn't text
  ].join("\n");
  assert.deepEqual(parseLines(text), [good]);
  assert.deepEqual(parseLines(""), []);
  assert.deepEqual(parseLines(null), []);
});

test("toLines and parseLines round-trip", () => {
  const records = [rec(1, NOW), rec(2, NOW - 1000)];
  assert.deepEqual(parseLines(toLines(records).join("\n")), records);
  assert.deepEqual(toLines([]), []);
});

test("prune drops records past the keep window, by completion or creation", () => {
  const old = rec(1, NOW - KEEP_MS - 1);
  const fresh = rec(2, NOW - 1000);
  const createdOnly = { id: 3, repo: "acme/app", created: NOW - 2000 }; // no completed yet
  const noTimes = { id: 4, repo: "acme/app" }; // neither time: can't be kept
  assert.deepEqual(prune([old, fresh, createdOnly, noTimes], NOW), [fresh, createdOnly]);
});

test("prune keeps one record per id, the latest", () => {
  const first = { ...rec(1, NOW - 5000), status: "failure" };
  const later = { ...rec(1, NOW - 100), status: "success" };
  const kept = prune([first, later], NOW);
  assert.equal(kept.length, 1);
  assert.equal(kept[0].status, "success");
});
