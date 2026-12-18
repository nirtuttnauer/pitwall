import assert from "node:assert/strict";
import { test } from "node:test";
import {
  PREVIEW_KEY,
  previewRequested,
  QUEUE_BESIDE,
  queueKey,
  queueOnScreen,
  SIDEBAR_DOCKED,
  savedQueueOpen,
  sidebarDocked,
  slideOutAfter,
} from "../src/layout.js";

/** A stand-in for localStorage, read the way the app reads it. */
const storage = (entries = {}) => {
  const m = new Map(Object.entries(entries));
  return { get: (k, d) => m.get(k) ?? d, set: (k, v) => m.set(k, v) };
};

test("the queue is remembered for each screen on its own", () => {
  const s = storage();
  s.set(queueKey("now"), "closed");
  s.set(queueKey("insights"), "open");
  assert.equal(savedQueueOpen(s.get, "now"), false);
  assert.equal(savedQueueOpen(s.get, "insights"), true);
  // Untouched screens keep their defaults: open where the queue is the point, closed beside charts.
  assert.equal(savedQueueOpen(s.get, "prs"), true);
  assert.equal(savedQueueOpen(s.get, "machine"), false);
  assert.equal(savedQueueOpen(s.get, "settings"), false);
  // A plugin's page is a report: closed until it is opened there.
  assert.equal(savedQueueOpen(s.get, "x:pro/engineer"), false);
  s.set(queueKey("x:pro/engineer"), "open");
  assert.equal(savedQueueOpen(s.get, "x:pro/engineer"), true);
});

test("the one choice older versions kept stands in until a screen has its own", () => {
  const s = storage({ "pitwall:rail": "closed" });
  assert.equal(savedQueueOpen(s.get, "now"), false);
  assert.equal(savedQueueOpen(s.get, "prs"), false);
  s.set(queueKey("prs"), "open");
  assert.equal(savedQueueOpen(s.get, "prs"), true);
  assert.equal(savedQueueOpen(s.get, "now"), false);
});

test("odd stored values fall back to the screen's default", () => {
  const s = storage({ [queueKey("now")]: "maybe", [queueKey("insights")]: "" });
  assert.equal(savedQueueOpen(s.get, "now"), true);
  assert.equal(savedQueueOpen(s.get, "insights"), false);
});

test("as a drawer on a narrow window the queue starts closed, whatever was saved", () => {
  const s = storage({ [queueKey("now")]: "open" });
  assert.equal(queueOnScreen(s.get, "now", true), true);
  assert.equal(queueOnScreen(s.get, "now", false), false);
  assert.ok(QUEUE_BESIDE > SIDEBAR_DOCKED, "the queue drawer appears before the sidebar slides out");
});

test("the sidebar docks from 1024px and slides out below it", () => {
  assert.equal(sidebarDocked(SIDEBAR_DOCKED), true);
  assert.equal(sidebarDocked(1440), true);
  assert.equal(sidebarDocked(SIDEBAR_DOCKED - 1), false);
  assert.equal(sidebarDocked(420), false);
});

test("the slide-out sidebar opens with its toggle and every way out closes it", () => {
  assert.equal(slideOutAfter(false, "toggle"), true);
  assert.equal(slideOutAfter(true, "toggle"), false);
  for (const out of ["dismiss", "navigate", "docked"]) {
    assert.equal(slideOutAfter(true, out), false, out);
    assert.equal(slideOutAfter(false, out), false, out);
  }
  assert.equal(slideOutAfter(true, "something else"), true);
});

test("the sample-data preview is on only when this tab asked for it", () => {
  const session = (entries = {}) => ({ getItem: (k) => entries[k] ?? null });
  assert.equal(previewRequested(session({ [PREVIEW_KEY]: "1" })), true);
  assert.equal(previewRequested(session()), false);
  assert.equal(previewRequested(session({ [PREVIEW_KEY]: "0" })), false);
  assert.equal(previewRequested(null), false);
  assert.equal(
    previewRequested({
      getItem: () => {
        throw new Error("storage is off");
      },
    }),
    false,
  );
});
