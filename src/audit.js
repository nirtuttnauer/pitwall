// @ts-check
// The local audit log: one JSON object per line in audit.jsonl, beside config.json (and
// history.jsonl). Every applied change is recorded here: a repo added or removed, a job
// rerun or cancelled, a fleet apply, a config save, a host runner registered or removed.
//
// The field names and meanings are identical on both sides: crates/cli/src/audit.rs writes
// and reads the same format for the `pitwall` CLI (and its `pitwall audit` command).
//
// One line:
//   {"at":1766000000000,"source":"server","action":"repo","target":"pi",
//    "detail":{"op":"add","repo":"acme/web"},"ok":true,"message":"added acme/web"}
//
// - at: epoch milliseconds.
// - source: "server" (this browser version), "cli" (the pitwall CLI, including its MCP
//   server) or "desktop" (the desktop app; nothing writes it yet).
// - action: "config" (targets saved), "action" (a job rerun or a run cancelled), "repo" (a
//   repo's runners added or removed on a target), "host-runner" (this machine registered as
//   a runner, or removed) or "fleet" (one change of `fleet apply`).
// - target: what the change was about - a target's name, a repo, a runner - or null.
// - detail: the specifics, an object; per action: repo {op, repo}; fleet {op, repo};
//   action {op, id}; host-runner {op, runners?}; config {targets?} or {errors}.
// - ok: whether the change went through.
// - message: the result in words, or null.

import { appendFile, readFile } from "node:fs/promises";

// The fields of one entry, exactly (crates/cli/src/audit.rs has the same list).
export const AUDIT_FIELDS = ["at", "source", "action", "target", "detail", "ok", "message"];
// Who made a change.
export const AUDIT_SOURCES = ["server", "cli", "desktop"];
// What kind of change it was.
export const AUDIT_ACTIONS = ["config", "action", "repo", "host-runner", "fleet"];

/**
 * A change to record.
 * @typedef {Object} AuditChange
 * @property {string} source
 * @property {string} action
 * @property {string | null} [target]
 * @property {Record<string, unknown>} [detail]
 * @property {boolean} ok
 * @property {string | null} [message]
 */

/**
 * One entry of the log, as written and read back.
 * @typedef {Object} AuditEntry
 * @property {number} at epoch milliseconds
 * @property {string} source "server", "cli" or "desktop"
 * @property {string} action "config", "action", "repo", "host-runner" or "fleet"
 * @property {string | null} target what it was about, or null
 * @property {Record<string, unknown>} detail the specifics
 * @property {boolean} ok whether it went through
 * @property {string | null} message the result in words, or null
 */

/**
 * One entry with every field, null where there is nothing to say.
 * @param {AuditChange & { at?: number }} change
 * @returns {AuditEntry}
 */
export function auditEntry({ at = Date.now(), source, action, target = null, detail = {}, ok, message = null }) {
  return { at, source, action, target, detail, ok, message };
}

/**
 * Append one entry as a line. Rejects when it can't be written; a caller recording a change
 * must catch that: an audit failure never fails the change itself.
 * @param {string} file
 * @param {Record<string, unknown>} entry
 * @returns {Promise<void>}
 */
export async function appendAudit(file, entry) {
  await appendFile(file, `${JSON.stringify(entry)}\n`);
}

/**
 * A line that is an entry: every documented field, with the right type. Anything else is a
 * damaged line (or something that isn't an audit entry at all) and is skipped, as the CLI's
 * `pitwall audit` does.
 * @param {string} line
 * @returns {AuditEntry | null}
 */
export function parseAuditLine(line) {
  /** @type {unknown} */
  let v;
  try {
    v = JSON.parse(line.trim());
  } catch {
    return null;
  }
  if (v === null || typeof v !== "object" || Array.isArray(v)) return null;
  const o = /** @type {Record<string, any>} */ (v);
  const shaped =
    AUDIT_FIELDS.every((k) => k in o) &&
    Number.isSafeInteger(o.at) &&
    typeof o.source === "string" &&
    typeof o.action === "string" &&
    (typeof o.target === "string" || o.target === null) &&
    o.detail !== null &&
    typeof o.detail === "object" &&
    !Array.isArray(o.detail) &&
    typeof o.ok === "boolean" &&
    (typeof o.message === "string" || o.message === null);
  return shaped ? /** @type {AuditEntry} */ (o) : null;
}

/**
 * The entries in a log's text, newest first, at most `limit` of them (0: all). Damaged lines
 * are skipped.
 * @param {string} text
 * @param {number} [limit]
 * @returns {AuditEntry[]}
 */
export function parseAudit(text, limit = 0) {
  /** @type {AuditEntry[]} */
  const entries = [];
  for (const line of text.split("\n")) {
    const entry = parseAuditLine(line);
    if (entry) entries.push(entry);
  }
  entries.reverse();
  return limit > 0 ? entries.slice(0, limit) : entries;
}

/**
 * Read a log file: its entries, newest first, at most `limit` (0: all). A missing file is
 * empty. Reads only: the log is written by appendAudit alone.
 * @param {string} file
 * @param {number} [limit]
 * @returns {Promise<AuditEntry[]>}
 */
export async function readAudit(file, limit = 0) {
  const text = await readFile(file, "utf8").catch(() => "");
  return parseAudit(text, limit);
}
