// The local audit log's writer (src/audit.js): one JSON object per line, the fields both
// sides use (crates/cli/src/audit.rs writes and reads the same format).

import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import {
  AUDIT_ACTIONS,
  AUDIT_FIELDS,
  AUDIT_SOURCES,
  appendAudit,
  auditEntry,
  parseAudit,
  readAudit,
} from "../src/audit.js";

let dir;
before(async () => {
  dir = await mkdtemp(join(tmpdir(), "pitwall-audit-"));
});
after(async () => {
  await rm(dir, { recursive: true, force: true });
});

test("an entry has exactly the documented fields", () => {
  const e = auditEntry({
    at: 1_766_000_000_000,
    source: "server",
    action: "repo",
    target: "pi",
    detail: { op: "add", repo: "acme/web" },
    ok: true,
    message: "added acme/web",
  });
  assert.deepEqual(Object.keys(e), AUDIT_FIELDS);
  assert.deepEqual(e, {
    at: 1_766_000_000_000,
    source: "server",
    action: "repo",
    target: "pi",
    detail: { op: "add", repo: "acme/web" },
    ok: true,
    message: "added acme/web",
  });
  // A change with nothing to name still has every field.
  const bare = auditEntry({ source: "cli", action: "config", ok: false });
  assert.deepEqual(Object.keys(bare), AUDIT_FIELDS);
  assert.equal(bare.target, null);
  assert.deepEqual(bare.detail, {});
  assert.equal(bare.message, null);
  assert.ok(Number.isSafeInteger(bare.at) && bare.at > 0);
  assert.deepEqual(AUDIT_SOURCES, ["server", "cli", "desktop"]);
  assert.deepEqual(AUDIT_ACTIONS, ["config", "action", "repo", "host-runner", "fleet"]);
});

test("appendAudit writes one JSON line per change", async () => {
  const file = join(dir, "audit.jsonl");
  await appendAudit(file, auditEntry({ at: 2, source: "server", action: "config", ok: true, message: "saved" }));
  await appendAudit(
    file,
    auditEntry({ at: 1, source: "server", action: "action", target: "acme/app", ok: false, message: "nope" }),
  );
  const lines = (await readFile(file, "utf8")).trim().split("\n");
  assert.equal(lines.length, 2);
  for (const line of lines) {
    const e = JSON.parse(line);
    assert.deepEqual(Object.keys(e), AUDIT_FIELDS, line);
    assert.equal(typeof e.source, "string");
    assert.equal(typeof e.action, "string");
    assert.equal(typeof e.detail, "object");
    assert.equal(typeof e.ok, "boolean");
  }
  // Appending keeps what was there.
  assert.equal(JSON.parse(lines[0]).at, 2);
  assert.equal(JSON.parse(lines[1]).target, "acme/app");
});

test("parseAudit keeps whole entries, newest first, up to a limit", () => {
  const line = (at) =>
    JSON.stringify(auditEntry({ at, source: "server", action: "config", ok: true, message: `saved ${at}` }));
  const text = [line(1), "not json", "", "[1,2]", '{"at":2}', line(2), line(3)].join("\n");
  const all = parseAudit(text);
  assert.deepEqual(
    all.map((e) => e.at),
    [3, 2, 1],
  );
  assert.deepEqual(
    parseAudit(text, 2).map((e) => e.at),
    [3, 2],
  );
  assert.deepEqual(parseAudit("", 20), []);
});

test("readAudit is empty for a missing file and never writes", async () => {
  const file = join(dir, "audit-read.jsonl");
  assert.deepEqual(await readAudit(file, 20), []);
  await appendAudit(file, auditEntry({ at: 1, source: "cli", action: "repo", ok: false, message: "nope" }));
  const before = await readFile(file, "utf8");
  const entries = await readAudit(file, 20);
  assert.equal(entries.length, 1);
  assert.equal(entries[0].source, "cli");
  assert.equal(await readFile(file, "utf8"), before);
});
