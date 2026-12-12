// One version everywhere: scripts/version.js reads, sets and checks it, and turns the
// changelog's Unreleased section into a release's.

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import {
  addReleaseSection,
  baseVersion,
  compareVersions,
  FILES,
  nextVersion,
  notes,
  prepare,
  rollChangelog,
  setVersion,
  survey,
  unrollChangelog,
} from "../scripts/version.js";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const read = (f) => readFileSync(join(ROOT, f), "utf8");

test("every file carries the same version as package.json", () => {
  const { version, mismatches } = survey();
  assert.match(version, /^\d+\.\d+\.\d+/);
  assert.deepEqual(mismatches, []);
});

test("setting a version changes only the version, in every place", () => {
  const out = new Map(setVersion("9.8.7"));
  assert.equal(out.size, FILES.length);
  const after = survey((f) => out.get(f));
  assert.equal(after.version, "9.8.7");
  assert.deepEqual(after.mismatches, []);
  const { version } = survey();
  for (const [file, text] of out) {
    const before = read(file);
    const lines = (t) => t.split("\n").filter((l) => !l.includes(version) && !l.includes("9.8.7"));
    assert.deepEqual(lines(text), lines(before), `${file}: only version lines change`);
  }
  // Dependencies that happen to share the version are left alone.
  assert.match(out.get("src-tauri/Cargo.toml"), /tauri = \{ version = "2"/);
});

test("a version must look like one", () => {
  assert.throws(() => setVersion("1.2"), /isn't a version/);
  assert.throws(() => setVersion("v1.2.3"), /isn't a version/);
  assert.doesNotThrow(() => setVersion("1.2.3-beta.1"));
});

const LOG = `# Changelog

## [Unreleased]

### Added

- A thing.

## [0.2.0] - 2026-12-01

- The start.

[Unreleased]: https://github.com/nirtuttnauer/pitwall/commits/main
[#1]: https://github.com/nirtuttnauer/pitwall/pull/1
`;

test("the changelog's Unreleased section becomes the release's", () => {
  const out = rollChangelog(LOG, "0.3.0", "2026-12-10", "0.2.0");
  assert.match(out, /## \[Unreleased\]\n\n## \[0\.3\.0\] - 2026-12-10\n\n### Added\n\n- A thing\./);
  assert.equal(notes(out, "Unreleased"), "");
  assert.equal(notes(out, "0.3.0"), "### Added\n\n- A thing.");
  assert.equal(notes(out, "0.2.0"), "- The start.");
  // 0.2.0 was never tagged, so 0.3.0 links to its own release rather than a comparison.
  assert.match(out, /^\[Unreleased\]: .*\/compare\/v0\.3\.0\.\.\.HEAD$/m);
  assert.match(out, /^\[0\.3\.0\]: .*\/releases\/tag\/v0\.3\.0$/m);

  const next = rollChangelog(
    out.replace("## [0.3.0]", "### Fixed\n\n- B.\n\n## [0.3.0]"),
    "0.3.1",
    "2026-12-11",
    "0.3.0",
  );
  assert.match(next, /^\[0\.3\.1\]: .*\/compare\/v0\.3\.0\.\.\.v0\.3\.1$/m);
  assert.equal(notes(next, "0.3.1"), "### Fixed\n\n- B.");
});

test("a release needs something under Unreleased, and only once", () => {
  const empty = rollChangelog(LOG, "0.3.0", "2026-12-10", "0.2.0");
  assert.throws(() => rollChangelog(empty, "0.3.1", "2026-12-10", "0.3.0"), /empty/);
  assert.throws(() => rollChangelog(LOG, "0.2.0", "2026-12-10", "0.2.0"), /already/);
});

test("the next version for each label", () => {
  assert.equal(nextVersion("0.2.0", "patch"), "0.2.1");
  assert.equal(nextVersion("0.2.9", "minor"), "0.3.0");
  assert.equal(nextVersion("0.9.3", "major"), "1.0.0");
  assert.throws(() => nextVersion("0.2.0", "huge"), /patch, minor or major/);
});

test("unrolling undoes a roll exactly", () => {
  assert.equal(
    unrollChangelog(rollChangelog(LOG, "0.3.0", "2026-12-10", "0.2.0"), "0.3.0").replace(/^\[Unreleased\]: .*$/m, ""),
    LOG.replace(/^\[Unreleased\]: .*$/m, ""),
  );
  assert.throws(() => unrollChangelog(LOG, "0.2.0"), /empty Unreleased/);
});

test("preparing a release, then changing the label, starts again from main's version", () => {
  const disk = new Map(FILES.map(([f]) => [f, read(f)]));
  disk.set("CHANGELOG.md", LOG);
  const base = survey().version;
  const apply = (out) => {
    for (const [f, t] of out.files) disk.set(f, t);
    return out.version;
  };
  assert.equal(apply(prepare("minor", base, (f) => disk.get(f), "2026-12-10")), nextVersion(base, "minor"));
  const patch = nextVersion(base, "patch");
  assert.equal(apply(prepare("patch", base, (f) => disk.get(f), "2026-12-11")), patch);
  const log = disk.get("CHANGELOG.md");
  assert.equal(notes(log, patch), "### Added\n\n- A thing.");
  assert.equal(notes(log, nextVersion(base, "minor")), "", "the minor section is gone");
  assert.equal((log.match(/^## \[/gm) ?? []).length, 3, "Unreleased, the patch and 0.2.0");
  assert.deepEqual(survey((f) => disk.get(f)).mismatches, []);
});

test("automatic releases count on from the highest of main's version and the tags", () => {
  assert.equal(baseVersion("0.2.0", []), "0.2.0");
  assert.equal(baseVersion("0.2.0", ["v0.2.3", "v0.2.10", "v0.2.9"]), "0.2.10");
  assert.equal(baseVersion("0.3.0", ["v0.2.10"]), "0.3.0");
  assert.equal(baseVersion("0.2.0", ["v0.9.0-beta.1", "nightly", "v0.2.1"]), "0.2.1");
  assert.equal(nextVersion(baseVersion("0.2.0", ["v0.2.10"]), "patch"), "0.2.11");
  assert.ok(compareVersions("1.0.0", "1.0.0-rc.1") > 0);
  assert.equal(compareVersions("v1.2.3", "1.2.3"), 0);
});

test("an automatic release adds its own section and leaves Unreleased alone", () => {
  const log = read("CHANGELOG.md");
  const out = addReleaseSection(log, "9.9.9", "2026-12-12", "- Fixed a thing (#40)\n");
  assert.equal(notes(out, "9.9.9"), "- Fixed a thing (#40)");
  assert.equal(notes(out, "Unreleased"), notes(log, "Unreleased"));
  assert.ok(out.indexOf("## [Unreleased]") < out.indexOf("## [9.9.9]"));
  assert.throws(() => addReleaseSection(out, "9.9.9", "2026-12-12", "- again"), /already/);
  assert.throws(() => addReleaseSection(log, "9.9.8", "2026-12-12", "  "), /no release notes/);
});

test("a release label counts on from automatic releases' tags past main's version", () => {
  const disk = new Map([...FILES.map(([f]) => [f, read(f)]), ["CHANGELOG.md", read("CHANGELOG.md")]]);
  const { version } = survey();
  const tag = nextVersion(nextVersion(version, "patch"), "patch");
  const out = prepare("patch", baseVersion(version, [`v${tag}`]), (f) => disk.get(f), "2026-12-12", version);
  assert.equal(out.version, nextVersion(tag, "patch"));
});
