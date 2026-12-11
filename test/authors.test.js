import assert from "node:assert/strict";
import { test } from "node:test";
import { authorMatches, authorOf } from "../src/authors.js";

test("people are people", () => {
  assert.deepEqual(authorOf({ login: "dev", type: "User", branch: "main", message: "Fix the cart" }), {
    kind: "human",
    name: "dev",
    login: "dev",
  });
  assert.equal(authorOf({}).kind, "human", "no actor at all reads as a person");
});

test("bots by type or by [bot] login, with friendly names for the common ones", () => {
  assert.deepEqual(authorOf({ login: "dependabot[bot]", type: "Bot", branch: "dependabot/npm/vite-7" }), {
    kind: "bot",
    name: "Dependabot",
    login: "dependabot",
  });
  assert.equal(authorOf({ login: "renovate[bot]" }).name, "Renovate");
  assert.equal(authorOf({ login: "github-actions[bot]" }).name, "GitHub Actions");
  assert.deepEqual(authorOf({ login: "acme-release", type: "Bot" }), {
    kind: "bot",
    name: "acme-release",
    login: "acme-release",
  });
});

test("agents with their own GitHub App account", () => {
  const cases = [
    ["claude[bot]", "Claude"],
    ["copilot-swe-agent[bot]", "Copilot"],
    ["Copilot", "Copilot"],
    ["chatgpt-codex-connector[bot]", "Codex"],
    ["devin-ai-integration[bot]", "Devin"],
    ["cursor[bot]", "Cursor"],
    ["google-labs-jules[bot]", "Jules"],
  ];
  for (const [login, name] of cases) {
    const a = authorOf({ login, type: "Bot", branch: "main" });
    assert.equal(a.kind, "agent", login);
    assert.equal(a.name, name, login);
  }
  // A person who happens to be called "claude" is still a person.
  assert.equal(authorOf({ login: "claude", type: "User", branch: "main" }).kind, "human");
});

test("agents pushing under a person's account give themselves away by branch", () => {
  assert.deepEqual(authorOf({ login: "nir", type: "User", branch: "claude/fix-login-a1b2" }), {
    kind: "agent",
    name: "Claude",
    login: "nir",
  });
  assert.equal(authorOf({ login: "nir", branch: "codex/add-tests" }).name, "Codex");
  assert.equal(authorOf({ login: "nir", branch: "cursor/tidy-1234" }).name, "Cursor");
  assert.equal(authorOf({ login: "nir", branch: "devin/1712-retry" }).name, "Devin");
  assert.equal(authorOf({ login: "nir", branch: "claudette/x" }).kind, "human", "a prefix, not a substring");
});

test("a merge onto the main line is the person's, whatever its trailers say", () => {
  const msg = "Fix the cart (#12)\n\nCo-Authored-By: Claude Opus <noreply@anthropic.com>";
  for (const branch of ["main", "master", "gh-readonly-queue/main/pr-12-abc"])
    assert.equal(authorOf({ login: "nir", type: "User", branch, message: msg }).kind, "human", branch);
  assert.equal(authorOf({ login: "nir", type: "User", branch: "fix-cart", message: msg }).kind, "agent");
});

test("…or by the commit message they leave", () => {
  const msg = (m) => authorOf({ login: "nir", type: "User", branch: "fix-cart", message: m });
  assert.equal(msg("Fix rounding\n\nCo-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>").name, "Claude");
  assert.equal(msg("Fix rounding\n\n🤖 Generated with [Claude Code](https://claude.com/claude-code)").name, "Claude");
  assert.equal(msg("Fix\n\nCo-authored-by: Copilot <175728472+Copilot@users.noreply.github.com>").name, "Copilot");
  assert.equal(msg("aider: Fix the cart totals").name, "Aider");
  assert.equal(msg("Co-authored-by: Jane <jane@example.com>").kind, "human", "a person co-author is not an agent");
});

test("an agent's own account wins over a bot reading", () => {
  // Bot type, but a known agent: agent. Dependabot on a claude/ branch would be odd, but is still an agent's branch.
  assert.equal(authorOf({ login: "claude[bot]", type: "Bot" }).kind, "agent");
  assert.equal(authorOf({ login: "renovate[bot]", type: "Bot", branch: "renovate/vite" }).kind, "bot");
});

test("the wall's filter", () => {
  const agent = { author: { kind: "agent", name: "Claude", login: "nir" } };
  const old = {}; // a job from before authors were tagged
  assert.ok(authorMatches(agent, "all"));
  assert.ok(authorMatches(agent, undefined));
  assert.ok(authorMatches(agent, "agent"));
  assert.ok(!authorMatches(agent, "human"));
  assert.ok(authorMatches(old, "human"));
  assert.ok(!authorMatches(old, "bot"));
});
