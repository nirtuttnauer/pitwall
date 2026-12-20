// @ts-check
// "This machine as a runner": the machine Pitwall runs on, registered as a self-hosted GitHub
// Actions runner in one step. These are the plain parts, shared by the page, the browser server
// (src/hostrunner-local.js does the work there) and mirrored in Rust (crates/core/src/hostrunner.rs)
// for the desktop app and the CLI: what may be asked for, which runner build fits this machine
// and its checksum, what to warn about, and the command lines.
//
// Nothing here runs anything. Every name that reaches a command line is checked here first, and
// the runner is only ever started as this user, never as root.

import { isValidRepo } from "./config.js";

/** The official runner, downloaded from its own GitHub releases. */
export const RUNNER_REPO = "actions/runner";
/** One runner per repo: a registration token is for one repo or one organization. */
export const MAX_REPOS = 5;
const MAX_LABELS = 10;
/** The name of the "Any machine" target the dashboard adds for it. */
const TARGET_NAME = "This machine";
export const DEFAULT_LABEL = "pitwall-local";

/**
 * A runner request as the page sends it.
 * @typedef {Object} Request
 * @property {"repos" | "org"} scope
 * @property {string[]} repos
 * @property {string} org
 * @property {string} group
 * @property {string[]} labels
 * @property {string} name
 * @property {string[]} watch
 * @property {boolean} acceptPublic
 */

/**
 * One runner a request makes.
 * @typedef {Object} Instance
 * @property {string} name
 * @property {string} url
 * @property {string} api
 * @property {string} [repo]
 * @property {string} [org]
 */

/**
 * A runner record from runners.json.
 * @typedef {Object} RunnerRecord
 * @property {string} name
 * @property {string} url
 * @property {string} dir
 * @property {string} label
 * @property {string} service
 * @property {string} [repo]
 * @property {string} [org]
 * @property {number} [pid]
 */

const NAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;
const LABEL = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;
// GitHub organization names: letters, digits and hyphens, up to 39 characters, no hyphen at either end.
const ORG = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,37}[A-Za-z0-9])?$/;
// Runner group names may have spaces; they only ever travel as one argument, never through a shell.
const GROUP = /^[A-Za-z0-9][A-Za-z0-9 ._-]{0,79}$/;

/** @param {unknown} s @returns {s is string} */
export const isRunnerName = (s) => typeof s === "string" && NAME.test(s);

/**
 * The runner build for this machine, as actions/runner names its downloads: linux-x64,
 * linux-arm64, linux-arm, osx-x64, osx-arm64, win-x64, win-arm64. Node's names go in
 * (process.platform, process.arch); null when GitHub publishes no runner for it.
 */
/** @param {string} platform @param {string} arch @returns {string | null} */
export function runnerPlatform(platform, arch) {
  const os = { linux: "linux", darwin: "osx", win32: "win" }[platform];
  const cpu = { x64: "x64", arm64: "arm64", arm: "arm" }[arch];
  if (!os || !cpu || (cpu === "arm" && os !== "linux")) return null;
  return `${os}-${cpu}`;
}

/** A runner name from the machine's host name: "Nirs-MacBook-Pro.local" -> "Nirs-MacBook-Pro". */
/** @param {string} hostname @returns {string} */
export function defaultName(hostname) {
  const clean = String(hostname ?? "")
    .split(".")[0]
    .replace(/[^A-Za-z0-9._-]+/g, "-")
    .replace(/^[^A-Za-z0-9]+/, "")
    .slice(0, 64);
  return clean || "pitwall-host";
}

/** @param {unknown} v @returns {string[]} */
const list = (v) =>
  (Array.isArray(v) ? v : String(v ?? "").split(","))
    .map((s) => String(s).trim())
    .filter(Boolean)
    .map((s) => s.replace(/^https:\/\/github\.com\//, "").replace(/\/+$/, ""));

/**
 * Checks what the page asks for. Returns { request, errors }: errors maps a field to a message.
 * request: { scope: "repos" | "org", repos, org, group, labels, name, watch, acceptPublic }
 *   repos — owner/name of each repo to register a runner for (scope "repos"), one runner each
 *   org   — the organization to register one runner for (scope "org"), group its runner group
 *   watch — the repos whose jobs the dashboard shows for it (the repos themselves, or for an org, a list)
 */
/**
 * @param {Record<string, any>} [input]
 * @param {string} [hostname]
 * @returns {{ request: Request, errors: Record<string, string> }}
 */
export function checkRequest(input = {}, hostname = "") {
  /** @type {Record<string, string>} */
  const errors = {};
  const scope = input.scope === "org" ? "org" : "repos";
  const repos = scope === "repos" ? [...new Set(list(input.repos))] : [];
  const org = scope === "org" ? String(input.org ?? "").trim() : "";
  const group = scope === "org" ? String(input.group ?? "").trim() : "";
  const labels = [...new Set(list(input.labels?.length ? input.labels : DEFAULT_LABEL))];
  const name = String(input.name ?? "").trim() || defaultName(hostname);
  const watch = scope === "repos" ? repos : [...new Set(list(input.watch))];
  if (scope === "repos") {
    if (!repos.length) errors.repos = "Add at least one repo, like octo-org/app.";
    else if (repos.length > MAX_REPOS) errors.repos = `Up to ${MAX_REPOS} repos: each one gets its own runner.`;
    else if (!repos.every(isValidRepo)) errors.repos = "Use owner/name, like octo-org/app, separated by commas.";
  } else {
    if (!ORG.test(org)) errors.org = "The organization's name on GitHub, like octo-org.";
    if (group && !GROUP.test(group)) errors.group = "A runner group's name, or leave empty for the default group.";
    if (!watch.length) errors.watch = "Name the repos whose jobs to show, like octo-org/app.";
    else if (watch.length > 50) errors.watch = "Up to 50 repos.";
    else if (!watch.every(isValidRepo)) errors.watch = "Use owner/name, like octo-org/app, separated by commas.";
  }
  if (!labels.length || labels.length > MAX_LABELS || !labels.every((l) => LABEL.test(l)))
    errors.labels = `Up to ${MAX_LABELS} labels of letters, digits, '.', '_' and '-', like ${DEFAULT_LABEL}.`;
  else if (labels.some((l) => l.toLowerCase() === "self-hosted"))
    errors.labels = "Every runner has the self-hosted label already: add one only this machine has.";
  // With several repos each runner is named name-repo, which must fit in 64 characters too.
  const names = repos.length > 1 ? repos.map((r) => instanceName(name, r, true)) : [name];
  if (!isRunnerName(name) || !names.every(isRunnerName))
    errors.name = "Letters, digits, '.', '_' and '-', up to 64 characters.";
  else if (new Set(names).size !== names.length)
    errors.name = "Two repos would make runners with the same name: shorten the name, or register them one at a time.";
  return {
    request: { scope, repos, org, group, labels, name, watch, acceptPublic: input.acceptPublic === true },
    errors,
  };
}

/** @param {string} base @param {string} repo @param {boolean} several @returns {string} */
const instanceName = (base, repo, several) => (several ? `${base}-${repo.split("/").at(-1)}`.slice(0, 64) : base);

/**
 * The runners a request makes: one per repo, or one for the organization.
 * Each: { name, url (what config.sh registers with), api (the API path its tokens come from), repo | org }.
 */
/** @param {Request} request @returns {Instance[]} */
export function instances(request) {
  if (request.scope === "org")
    return [
      { name: request.name, url: `https://github.com/${request.org}`, api: `orgs/${request.org}`, org: request.org },
    ];
  const several = request.repos.length > 1;
  return request.repos.map((repo) => ({
    name: instanceName(request.name, repo, several),
    url: `https://github.com/${repo}`,
    api: `repos/${repo}`,
    repo,
  }));
}

/**
 * Why this runner could end up running code from strangers, in words; empty when nothing does.
 * repos: what GitHub said about each repo ({ full, private }, or { full, error } when it couldn't
 * be read). group: the organization's runner group ({ name, allowsPublic }), or { error }.
 * Public repos accept pull requests from forks, and a workflow from a fork runs on this machine.
 */
/**
 * @param {{ repos?: { full: string, private?: boolean }[], group?: { name?: string, allowsPublic?: boolean, error?: string } | null }} [opts]
 * @returns {string[]}
 */
export function exposure({ repos = [], group = null } = {}) {
  const reasons = [];
  const open = repos.filter((r) => r.private === false).map((r) => r.full);
  const unknown = repos.filter((r) => r.private !== true && r.private !== false).map((r) => r.full);
  if (open.length)
    reasons.push(
      `${open.join(", ")} ${open.length > 1 ? "are" : "is"} public: anyone can open a pull request whose workflow runs on this machine.`,
    );
  if (unknown.length)
    reasons.push(`Couldn't tell whether ${unknown.join(", ")} ${unknown.length > 1 ? "are" : "is"} public.`);
  if (group?.error)
    reasons.push("Couldn't read the organization's runner groups, so public repos may use this runner.");
  else if (group?.allowsPublic)
    reasons.push(
      `The ${group.name} runner group lets public repos use its runners, so a pull request from anyone can run on this machine.`,
    );
  return reasons;
}

/** The runner group to check: the one named, else the organization's default. */
/**
 * @param {any} groups
 * @param {string} name
 * @returns {{ name: string, allowsPublic: boolean } | { error: string }}
 */
export function pickGroup(groups, name) {
  /** @type {any[]} */
  const all = Array.isArray(groups?.runner_groups) ? groups.runner_groups : [];
  const g = name ? all.find((x) => x.name.toLowerCase() === name.toLowerCase()) : all.find((x) => x.default);
  if (!g) return name ? { error: `No runner group called ${name}.` } : { error: "No default runner group." };
  return { name: g.name, allowsPublic: !!g.allows_public_repositories };
}

const HEX64 = /^[0-9a-f]{64}$/;

/**
 * The download for this machine from an actions/runner release, with its SHA-256:
 * { version, name, url, sha256 }. GitHub states each asset's digest, and the release notes list
 * them too; where both are there they must agree, and a download with neither is refused.
 */
/**
 * @param {any} release
 * @param {string} platform
 * @returns {{ version: string, name: string, url: string, sha256: string }}
 */
export function pickAsset(release, platform) {
  const version = String(release?.tag_name ?? "").replace(/^v/, "");
  if (!/^\d+\.\d+\.\d+$/.test(version)) throw new Error("GitHub didn't say which runner version is current.");
  const ext = platform.startsWith("win-") ? "zip" : "tar.gz";
  const name = `actions-runner-${platform}-${version}.${ext}`;
  /** @type {any[]} */
  const assets = release.assets ?? [];
  const asset = assets.find((a) => a.name === name);
  if (!asset) throw new Error(`The runner ${version} has no download for ${platform}.`);
  const url = String(asset.browser_download_url ?? "");
  if (!url.startsWith(`https://github.com/${RUNNER_REPO}/releases/download/`))
    throw new Error("The runner's download isn't on GitHub's own release page.");
  const digest = /^sha256:([0-9a-f]{64})$/i.exec(asset.digest ?? "")?.[1]?.toLowerCase() ?? null;
  const noted = new RegExp(`<!-- BEGIN SHA ${platform} -->\\s*([0-9a-fA-F]{64})\\s*<!-- END SHA ${platform} -->`)
    .exec(release.body ?? "")?.[1]
    ?.toLowerCase();
  if (digest && noted && digest !== noted) throw new Error("The runner's two published checksums disagree.");
  const sha256 = digest ?? noted ?? null;
  if (!sha256 || !HEX64.test(sha256)) throw new Error("The runner's download has no published checksum.");
  return { version, name, url, sha256 };
}

/** config.sh's arguments (config.cmd's on Windows). The token is one of them: never print these. */
/** @param {Instance} inst @param {Request} request @param {string} token @returns {string[]} */
export function configArgs(inst, request, token) {
  return [
    "--unattended",
    "--url",
    inst.url,
    "--token",
    token,
    "--name",
    inst.name,
    "--labels",
    request.labels.join(","),
    "--work",
    "_work",
    "--replace",
    ...(inst.org && request.group ? ["--runnergroup", request.group] : []),
  ];
}

/** The systemd user unit for a runner on Linux: started with the session, restarted if it stops. */
/** @param {string} name @returns {string} */
export const unitName = (name) => `pitwall-runner-${name}.service`;
/** @param {string} dir @param {string} name @returns {string} */
export function systemdUnit(dir, name) {
  return `[Unit]
Description=GitHub Actions runner ${name} (set up by Pitwall)
After=network-online.target

[Service]
ExecStart=${dir}/run.sh
WorkingDirectory=${dir}
KillMode=process
KillSignal=SIGTERM
TimeoutStopSec=5min
Restart=always
RestartSec=10

[Install]
WantedBy=default.target
`;
}

/** The runners Pitwall registered here, from runners.json; anything malformed is left out. */
/** @param {unknown} text @returns {RunnerRecord[]} */
export function parseRecords(text) {
  let raw;
  try {
    raw = JSON.parse(/** @type {string} */ (text));
  } catch {
    return [];
  }
  /** @type {any[]} */
  const list = Array.isArray(raw?.runners) ? raw.runners : [];
  return list.filter(
    (r) =>
      r &&
      isRunnerName(r.name) &&
      typeof r.url === "string" &&
      typeof r.dir === "string" &&
      LABEL.test(r.label ?? "") &&
      ["launchd", "systemd", "process"].includes(r.service),
  );
}

/**
 * CPU busy since the last reading, from os.cpus()-style times: { busy, total } summed over cores.
 * Returns a fraction 0–1, or null without an earlier reading (or when the counters went back).
 */
/**
 * @param {{ times?: Record<string, number> }[]} [cpus]
 * @returns {{ busy: number, total: number }}
 */
export function cpuTimes(cpus) {
  let busy = 0,
    total = 0;
  for (const c of cpus ?? []) {
    const t = c.times ?? {};
    const all = (t.user ?? 0) + (t.nice ?? 0) + (t.sys ?? 0) + (t.irq ?? 0) + (t.idle ?? 0);
    total += all;
    busy += all - (t.idle ?? 0);
  }
  return { busy, total };
}
/**
 * @param {{ busy: number, total: number } | null} [prev]
 * @param {{ busy: number, total: number } | null} [cur]
 * @returns {number | null}
 */
export function cpuBusy(prev, cur) {
  if (!prev || !cur || cur.total <= prev.total || cur.busy < prev.busy) return null;
  return Math.min(1, Math.max(0, (cur.busy - prev.busy) / (cur.total - prev.total)));
}

/**
 * This machine's runners as nodes of a GitHub target, with the machine's live CPU and memory.
 * GitHub's list says which runners exist; the ones registered here get the readings (GitHub
 * can't give them, but this is the machine they run on). When GitHub lists none to us (an
 * organization's runner, or no admin rights), the ones registered here stand in for them.
 * local: { runners: [{ name, label }], usage: { cores, busy (0–1) | null, mem, memUsed } } or null.
 */
/**
 * @param {any[]} nodes
 * @param {{ label: string }} target
 * @param {{ runners?: { name: string, label: string }[], usage?: { cores: number, busy?: number | null, mem: number, memUsed: number } } | null} local
 * @param {(name: string, opts: Record<string, any>) => any} makeNode
 * @returns {any[]}
 */
export function withLocal(nodes, target, local, makeNode) {
  const here = (local?.runners ?? []).filter((r) => r.label === target.label);
  if (!here.length) return nodes;
  const u = local?.usage;
  const readings = u
    ? {
        cpuM: u.cores * 1000,
        mem: u.mem,
        usage: Number.isFinite(u.busy) ? { cpuM: Number(u.busy) * u.cores * 1000, mem: u.memUsed } : null,
      }
    : {};
  const names = new Set(here.map((r) => r.name));
  const listed = nodes.filter((n) => n.runner);
  if (listed.length) return nodes.map((n) => (n.runner && names.has(n.name) ? { ...n, ...readings, local: true } : n));
  return here.map((r) => makeNode(r.name, { ready: true, slotsFixed: 1, runner: true, local: true, ...readings }));
}

/** @param {any} t @param {string} label @returns {boolean} */
const isHostTarget = (t, label) => t.source === "github" && t.label === label && t.name === TARGET_NAME;

/**
 * The targets after registering: an "Any machine" target called "This machine" for the runners'
 * label, watching their repos, so they show up on Now. A target that already watches that label
 * (any GitHub target) gains the repos instead. Returns the same array when nothing changes.
 */
/**
 * @param {any[]} targets
 * @param {{ label: string, watch: string[] }} runner
 * @param {string} id
 * @returns {any[]}
 */
export function addHostTarget(targets, { label, watch }, id) {
  const same = targets.find((t) => t.source === "github" && t.label === label);
  if (same) {
    /** @type {string[]} */
    const before = same.repos ?? [];
    const repos = [...new Set([...before, ...watch])];
    if (repos.length === (same.repos ?? []).length) return targets;
    return targets.map((t) => (t === same ? { ...t, repos } : t));
  }
  const target = { id, name: TARGET_NAME, source: "github", hosts: [], repos: [...watch], label, slotsPerNode: null };
  return [...targets, { ...target, enabled: true }];
}

/**
 * The targets after removing a runner: the "This machine" target goes once no runner Pitwall
 * registered here still has its label. A target you made or renamed yourself stays.
 */
/**
 * @param {any[]} targets
 * @param {string} label
 * @param {{ label: string }[]} remaining
 * @returns {any[]}
 */
export function dropHostTarget(targets, label, remaining) {
  if (remaining.some((r) => r.label === label)) return targets;
  const next = targets.filter((t) => !isHostTarget(t, label));
  return next.length === targets.length ? targets : next;
}
