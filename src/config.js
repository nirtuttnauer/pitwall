// @ts-check
// Targets the dashboard watches. Shared by the page, the browser server and the poller;
// the Tauri side re-checks hosts and labels in Rust before running anything.
//
// A target is one Kubernetes cluster reached over SSH:
//   { id, name, source: "ssh", hosts: ["ssh-alias", "fallback"], label: "runs-on label", slotsPerNode: null | n, enabled }
// or plain self-hosted runners (no Kubernetes), read from GitHub's runner list for the repos named:
//   { id, name, source: "github", repos: ["owner/name"], label, slotsPerNode, enabled }
// or GitLab project, group and instance runners, read from a GitLab instance (gitlab.com unless host says otherwise):
//   { id, name, source: "gitlab", host: "https://gitlab.com", repos: ["group/subgroup/project"], group: "platform/team", instance: true, label, slotsPerNode, enabled }

// SSH destinations: alias, host name or user@host. Never starts with "-", so it can't be read as an ssh option.
const HOST = /^(?:[A-Za-z0-9_][A-Za-z0-9._-]{0,62}@)?[A-Za-z0-9][A-Za-z0-9.-]{0,252}$/;
const LABEL = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;
// A GitHub owner or repo name: letters, digits, '.', '_' and '-', up to 100, starting with a
// letter, digit or '_'. One rule for every place a name is checked (settings, repo changes,
// runner registration), shared with crates/core/src/gh.rs on the Rust side.
const SLUG = "[A-Za-z0-9_][A-Za-z0-9._-]{0,99}";
const SLUG_RE = new RegExp(`^${SLUG}$`);
const REPO_RE = new RegExp(`^${SLUG}/${SLUG}$`);
// One segment of a GitLab group or project path. Checked character by character, because a
// regex `$` also matches before a trailing newline and that must not pass.
/**
 * @param {string} s
 * @returns {boolean}
 */
const isGroupSegment = (s) =>
  s.length >= 1 && s.length <= 100 && /^[A-Za-z0-9_]$/.test(s[0]) && [...s].every((c) => /[A-Za-z0-9._-]/.test(c));
export const MAX_REPOS = 50;
/** The GitLab instance a target uses when its host is empty. */
export const GITLAB_HOST = "https://gitlab.com";

/**
 * A target as stored in config.json.
 * @typedef {Object} Target
 * @property {string} id
 * @property {string} name
 * @property {"ssh" | "github" | "gitlab"} source
 * @property {string[]} hosts
 * @property {string[]} repos
 * @property {string} [group] a "gitlab" target's group path, whose runners are read too
 * @property {boolean} [instance] a "gitlab" target's instance-wide runners (GET /api/v4/runners)
 * @property {string} [host] a "gitlab" target's instance, like https://gitlab.com
 * @property {string} label
 * @property {number | null} slotsPerNode
 * @property {boolean} enabled
 */

/**
 * @typedef {Object} Config
 * @property {Target[]} targets
 */

/**
 * A GitHub owner or repo name, safe to put in an API path or a shell command unquoted.
 * @param {unknown} s
 * @returns {s is string}
 */
export const isSlug = (s) => typeof s === "string" && SLUG_RE.test(s) && !s.endsWith(".git");
/**
 * owner/name, each part a plain GitHub name.
 * @param {unknown} r
 * @returns {r is string}
 */
export const isValidRepo = (r) => typeof r === "string" && REPO_RE.test(r) && !r.endsWith(".git");

/**
 * A GitLab group path: 1-5 segments, each a slug, joined by "/" (a subgroup is just a longer
 * path). Checked before the path reaches a URL or a shell, like the repo names.
 * @param {unknown} g
 * @returns {g is string}
 */
export const isValidGitLabGroup = (g) => {
  if (typeof g !== "string") return false;
  const parts = g.split("/");
  return parts.length <= 5 && parts.every(isGroupSegment);
};

/**
 * A GitLab project path, like a group path: 1-5 segments (group/subgroup/project), each a
 * slug, joined by "/". A GitHub repo stays owner/name (isValidRepo).
 * @param {unknown} r
 * @returns {r is string}
 */
export const isValidGitLabProject = (r) => {
  if (typeof r !== "string") return false;
  const parts = r.split("/");
  return parts.length <= 5 && parts.every(isGroupSegment);
};

/**
 * A GitLab host: https, a host name (and maybe a port), and no path beyond "/".
 * Empty is not a host; validation fills in the default, https://gitlab.com.
 * @param {unknown} h
 * @returns {boolean}
 */
export function isValidGitLabHost(h) {
  if (typeof h !== "string") return false;
  if (!/^https:\/\/[^/?#@\s]+\/?$/.test(h)) return false;
  try {
    const u = new URL(h);
    return u.protocol === "https:" && !!u.hostname && !u.username && !u.password && !u.search && !u.hash;
  } catch {
    return false;
  }
}

/** @returns {Config} */
export const emptyConfig = () => ({ targets: [] });

/** @returns {Target} */
export function newTarget() {
  return {
    id: `t${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`,
    name: "",
    source: "ssh",
    hosts: [],
    repos: [],
    label: "",
    slotsPerNode: null,
    enabled: true,
  };
}

/**
 * Returns { config, errors } — config is cleaned up; errors maps "index.field" to a message.
 * @param {unknown} input
 * @returns {{ config: Config, errors: Record<string, string> }}
 */
export function validateConfig(input) {
  /** @type {Record<string, string>} */
  const errors = {};
  const raw = /** @type {{ targets?: unknown }} */ (input ?? {});
  const targets = Array.isArray(raw.targets) ? raw.targets : [];
  const seen = new Set();
  const clean = targets.map((t, i) => {
    /** @type {"github" | "gitlab" | "ssh"} */
    const source = t.source === "github" ? "github" : t.source === "gitlab" ? "gitlab" : "ssh";
    /** @param {unknown} v @returns {string[]} */
    const list = (v) =>
      (Array.isArray(v) ? v : String(v ?? "").split(",")).map((h) => String(h).trim()).filter(Boolean);
    // A GitHub or GitLab target has no SSH hosts, and an SSH target finds its repos on the cluster.
    const hosts = source === "ssh" ? list(t.hosts) : [];
    const repos =
      source === "ssh"
        ? []
        : [...new Set(list(t.repos).map((r) => (source === "github" ? r.replace(/^https:\/\/github\.com\//, "") : r)))];
    // A GitLab project is a full path (group/subgroup/project); a GitHub repo is owner/name.
    // A GitLab group, too, may be a subgroup path.
    const host =
      source === "gitlab"
        ? String(t.host ?? "")
            .trim()
            .replace(/\/+$/, "") || GITLAB_HOST
        : "";
    const group = source === "gitlab" ? String(t.group ?? "").trim() : "";
    // Instance-wide runners are opt-in; a string "true" is not a yes.
    const instance = source === "gitlab" && t.instance === true;
    const out = {
      id: /^[A-Za-z0-9_-]{1,40}$/.test(t.id ?? "") && !seen.has(t.id) ? t.id : newTarget().id,
      // By code points, not UTF-16 units, so an emoji is one character and never split in half
      // (the Rust side counts chars too).
      name: [...String(t.name ?? "").trim()].join(""),
      source,
      hosts,
      repos,
      ...(source === "gitlab" ? { host, ...(group ? { group } : {}), ...(instance ? { instance: true } : {}) } : {}),
      label: String(t.label ?? "").trim(),
      slotsPerNode:
        t.slotsPerNode === null || t.slotsPerNode === "" || t.slotsPerNode === undefined
          ? null
          : Number(t.slotsPerNode),
      enabled: t.enabled !== false,
    };
    seen.add(out.id);
    if (!out.name) errors[`${i}.name`] = "Give it a name.";
    // Characters, not bytes (the Rust side counts chars too), and refused rather than cut.
    else if ([...out.name].length > 40) errors[`${i}.name`] = "Up to 40 characters.";
    if (source === "github" || source === "gitlab") {
      if (!repos.length && !(source === "gitlab" && (group || instance)))
        errors[`${i}.repos`] =
          source === "gitlab"
            ? "Add at least one repo, a group or instance runners."
            : "Add at least one repo, like octo-org/app.";
      else if (repos.length > MAX_REPOS) errors[`${i}.repos`] = `Up to ${MAX_REPOS} repos.`;
      else if (!repos.every(source === "gitlab" ? isValidGitLabProject : isValidRepo))
        errors[`${i}.repos`] =
          `Use ${source === "gitlab" ? "a GitLab project path like group/project, up to 5 parts" : "owner/name, like octo-org/app"}, separated by commas.`;
      if (source === "gitlab") {
        if (group && !isValidGitLabGroup(group))
          errors[`${i}.group`] = "Use a group path like platform or platform/team, up to 5 parts.";
        if (!isValidGitLabHost(host)) errors[`${i}.host`] = "Use an https URL with no path, like https://gitlab.com.";
      }
    } else if (!hosts.length) errors[`${i}.hosts`] = "Add at least one SSH host.";
    else if (hosts.length > 4) errors[`${i}.hosts`] = "Up to 4 hosts.";
    else if (!hosts.every((h) => HOST.test(h)))
      errors[`${i}.hosts`] = "Use SSH aliases or host names, like my-pi or me@my-pi.local.";
    if (!LABEL.test(out.label)) errors[`${i}.label`] = "The runs-on label, like pi-k3s.";
    if (
      out.slotsPerNode !== null &&
      !(Number.isInteger(out.slotsPerNode) && out.slotsPerNode >= 1 && out.slotsPerNode <= 32)
    ) {
      errors[`${i}.slotsPerNode`] = "A whole number from 1 to 32, or leave empty for automatic.";
    }
    return out;
  });
  return { config: { targets: clean }, errors };
}

/** @param {string} h */
export const isValidHost = (h) => HOST.test(h);
