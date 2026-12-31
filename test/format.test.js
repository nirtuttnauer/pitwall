import assert from "node:assert/strict";
import { test } from "node:test";
import { ago, approx, clock, dayLabel, dur, esc, pct, timeLabel } from "../src/format.js";

test("dur", () => {
  assert.equal(dur(42_000), "42s");
  assert.equal(dur(65_000), "1m 05s");
  assert.equal(dur(2 * 3600_000 + 3 * 60_000), "2h 03m");
  assert.equal(dur(-1), "—");
  assert.equal(dur(NaN), "—");
});

test("approx", () => {
  assert.equal(approx(20_000), "under a minute");
  assert.equal(approx(4 * 60_000), "4m");
  assert.equal(approx(70 * 60_000), "1h 10m");
  assert.equal(approx(120 * 60_000), "2h");
});

test("clock", () => {
  assert.equal(clock(7_000), "0:07");
  assert.equal(clock(247_000), "4:07");
  assert.equal(clock(3600_000 + 153_000), "1:02:33");
  assert.equal(clock(-5), "0:00");
});

test("ago", () => {
  const now = 1_000_000_000_000;
  assert.equal(ago(now - 10_000, now), "just now");
  assert.equal(ago(now - 5 * 60_000, now), "5m ago");
  assert.equal(ago(now - 3 * 3600_000, now), "3h ago");
  assert.equal(ago(now - 2 * 864e5, now), "2d ago");
});

test("pct and esc", () => {
  assert.equal(pct(0.456), "46%");
  assert.equal(pct(NaN), "—");
  assert.equal(esc(`<a href="x">&'`), "&lt;a href=&quot;x&quot;&gt;&amp;&#39;");
});

test("timeLabel and dayLabel read as the locale's own, and follow a change of time zone", (t) => {
  const zone = process.env.TZ;
  t.after(() => {
    if (zone === undefined) delete process.env.TZ;
    else process.env.TZ = zone;
  });
  const at = Date.parse("2026-01-10T23:30:00Z");
  t.mock.timers.enable({ apis: ["Date"], now: at });
  const time = () => new Date(at).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
  const day = () => new Date(at).toLocaleDateString([], { month: "short", day: "numeric" });
  process.env.TZ = "America/New_York";
  t.mock.timers.tick(60_000);
  assert.deepEqual([timeLabel(at), dayLabel(at)], [time(), day()]);
  const before = timeLabel(at);
  process.env.TZ = "Asia/Tokyo";
  t.mock.timers.tick(60_000); // a formatter is kept for a minute
  assert.deepEqual([timeLabel(at), dayLabel(at)], [time(), day()]);
  assert.notEqual(timeLabel(at), before);
  assert.equal(timeLabel(NaN), "Invalid Date");
});
