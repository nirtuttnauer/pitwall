// The demo is the first thing many people see (npm run demo, the TUI's --demo): a smoke test
// that it still loads and renders through the same code the page uses, at a fixed time.

import assert from "node:assert/strict";
import { test } from "node:test";
import { demoConfig, demoHealth, demoHistory, demoLog, demoState } from "../src/demo.js";
import { displaySummary, displayText } from "../src/display.js";
import { buildModel } from "../src/model.js";

const NOW = Date.parse("2026-01-10T12:00:00Z");
const HOUR = 3600_000;

test("the demo data is deterministic: the same time gives the same picture", () => {
  assert.deepEqual(demoState(NOW), demoState(NOW));
  assert.deepEqual(demoHistory(NOW), demoHistory(NOW));
});

test("the demo data loads and the page's pipeline renders from it", () => {
  const state = demoState(NOW);
  const history = demoHistory(NOW);
  const health = demoHealth(NOW);
  assert.ok(state.targets.length && state.repos.length, "targets and repos");
  assert.ok(Object.values(state.jobs).flat().length, "jobs");
  assert.ok(history.length && health.length, "history and health");
  assert.ok(demoConfig().targets.length, "config");
  assert.ok(demoLog().length, "a job log");

  // What the page does with it: the dashboard model, then the desk display.
  const model = buildModel(state, NOW, 6 * HOUR, history);
  assert.ok(model.activeRepos.length + model.quietRepos.length > 0, "repos in the model");
  assert.ok(model.targets.length > 0, "targets in the model");
  const summary = displaySummary(state, NOW, history);
  assert.ok(displayText(summary, 20).length > 0, "the display renders");
});
