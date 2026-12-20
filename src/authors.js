// @ts-check
// Who is behind a run: a person, a bot (Dependabot, Renovate, GitHub Actions…) or an AI coding
// agent (Claude, Copilot, Codex, Devin…). Agents show up two ways: as their own GitHub App
// account, or pushing under a person's account from a branch or commit that gives them away.
// The tables live in shared/authors.json, embedded by crates/core/src/authors.rs too.

import tables from "../shared/authors.json" with { type: "json" };

/** @type {Record<string, string>} */
const AGENT_ACCOUNTS = tables.agentAccounts;
/** @type {Record<string, string>} */
const AGENT_BRANCHES = tables.agentBranches;
/** @type {Record<string, string>} */
const BOT_NAMES = tables.botNames;

/**
 * Branches work lands on. A commit there that carries an agent's trailer is almost always a
 * person merging a pull request the agent helped write, so it counts as the person's.
 */
const MAIN_LINE = /^(main|master|trunk|gh-readonly-queue\/)/;

/** Lines agents leave in the commit message, tried in order. @type {[RegExp, string][]} */
const AGENT_TRAILERS = [
  [/co-authored-by:\s*claude\b/i, "Claude"],
  [/generated with \[?claude code/i, "Claude"],
  [/co-authored-by:\s*copilot\b/i, "Copilot"],
  [/co-authored-by:\s*(openai\s+)?codex\b/i, "Codex"],
  [/co-authored-by:\s*cursor( agent)?\b/i, "Cursor"],
  [/co-authored-by:\s*devin\b/i, "Devin"],
  [/co-authored-by:\s*openhands\b/i, "OpenHands"],
  [/co-authored-by:\s*jules\b/i, "Jules"],
  [/^aider: /i, "Aider"],
];

/** @type {("human" | "bot" | "agent")[]} */
export const AUTHOR_KINDS = ["human", "bot", "agent"];
/** @type {Record<string, string>} */
export const AUTHOR_LABEL = { human: "People", bot: "Bots", agent: "Agents" };

/** @param {unknown} login @returns {string} */
const bare = (login) => String(login ?? "").replace(/\[bot\]$/i, "");
/** @param {unknown} login @param {unknown} type @returns {boolean} */
const isBot = (login, type) => type === "Bot" || /\[bot\]$/i.test(String(login ?? ""));

/**
 * Who started a run. `login`/`type` are the run's actor; `branch` its head branch and
 * `message` its head commit's message, which give away an agent pushing as a person.
 * → { kind: "human" | "bot" | "agent", name, login }. `login` is the account the run ran as.
 * @typedef {"human" | "bot" | "agent"} AuthorKind
 * @typedef {{ kind: AuthorKind, name: string, login: string }} Author
 * @typedef {{ login?: string, type?: string, branch?: string, message?: string }} Who
 * @param {Who} [who]
 * @returns {Author}
 */
export function authorOf({ login, type, branch, message } = {}) {
  const who = bare(login);
  const key = who.toLowerCase();
  if (isBot(login, type) && AGENT_ACCOUNTS[key]) return { kind: "agent", name: AGENT_ACCOUNTS[key], login: who };
  for (const [prefix, name] of Object.entries(AGENT_BRANCHES))
    if (String(branch ?? "").startsWith(prefix)) return { kind: "agent", name, login: who };
  if (!MAIN_LINE.test(String(branch ?? "")))
    for (const [re, name] of AGENT_TRAILERS)
      if (re.test(String(message ?? ""))) return { kind: "agent", name, login: who };
  if (isBot(login, type)) return { kind: "bot", name: BOT_NAMES[key] ?? who, login: who };
  return { kind: "human", name: who || "someone", login: who };
}

/** Whether a job passes the wall's author filter ("all", "human", "bot" or "agent"). @param {{ author?: { kind?: string } }} job @param {string | null | undefined} filter @returns {boolean} */
export const authorMatches = (job, filter) => !filter || filter === "all" || (job.author?.kind ?? "human") === filter;
