// Who is behind a run: a person, a bot (Dependabot, Renovate, GitHub Actions…) or an AI coding
// agent (Claude, Copilot, Codex, Devin…). Agents show up two ways: as their own GitHub App
// account, or pushing under a person's account from a branch or commit that gives them away.
// Mirrored in crates/core/src/authors.rs; keep the two lists in step.

/** GitHub App accounts of coding agents, by login without "[bot]", and the name to show. */
export const AGENT_ACCOUNTS = {
  claude: "Claude",
  "anthropic-claude": "Claude",
  "copilot-swe-agent": "Copilot",
  copilot: "Copilot",
  "chatgpt-codex-connector": "Codex",
  "openai-codex": "Codex",
  "devin-ai-integration": "Devin",
  cursor: "Cursor",
  "cursor-agent": "Cursor",
  "google-labs-jules": "Jules",
  "openhands-agent": "OpenHands",
  openhands: "OpenHands",
  "amazon-q-developer": "Amazon Q",
  "sweep-ai": "Sweep",
  "codegen-sh": "Codegen",
  "factory-droid": "Factory",
};

/** Branch prefixes agents push from, even under a person's account. */
export const AGENT_BRANCHES = {
  "claude/": "Claude",
  "copilot/": "Copilot",
  "codex/": "Codex",
  "cursor/": "Cursor",
  "devin/": "Devin",
  "jules/": "Jules",
  "openhands/": "OpenHands",
};

/**
 * Branches work lands on. A commit there that carries an agent's trailer is almost always a
 * person merging a pull request the agent helped write, so it counts as the person's.
 */
const MAIN_LINE = /^(main|master|trunk|gh-readonly-queue\/)/;

/** Lines agents leave in the commit message, tried in order. */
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

/** Friendlier names for common bots. Others show their login without "[bot]". */
const BOT_NAMES = {
  dependabot: "Dependabot",
  "dependabot-preview": "Dependabot",
  renovate: "Renovate",
  "github-actions": "GitHub Actions",
  "pre-commit-ci": "pre-commit.ci",
  "release-please": "release-please",
  mergify: "Mergify",
  snyk: "Snyk",
};

export const AUTHOR_KINDS = ["human", "bot", "agent"];
export const AUTHOR_LABEL = { human: "People", bot: "Bots", agent: "Agents" };

const bare = (login) => String(login ?? "").replace(/\[bot\]$/i, "");
const isBot = (login, type) => type === "Bot" || /\[bot\]$/i.test(String(login ?? ""));

/**
 * Who started a run. `login`/`type` are the run's actor; `branch` its head branch and
 * `message` its head commit's message, which give away an agent pushing as a person.
 * → { kind: "human" | "bot" | "agent", name, login }. `login` is the account the run ran as.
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

/** Whether a job passes the wall's author filter ("all", "human", "bot" or "agent"). */
export const authorMatches = (job, filter) => !filter || filter === "all" || (job.author?.kind ?? "human") === filter;
