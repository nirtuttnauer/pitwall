#!/usr/bin/env node
// One version for every part of Pitwall. package.json holds it; the other files that carry a
// version follow it, and this script keeps them in step:
//
//   node scripts/version.js                 print the version, and fail if any file disagrees
//   node scripts/version.js check v0.3.0    the same, and fail unless it matches this tag
//   node scripts/version.js set 0.3.0       write 0.3.0 everywhere and date CHANGELOG.md's
//                                           Unreleased section as 0.3.0
//   node scripts/version.js notes 0.3.0     print CHANGELOG.md's section for 0.3.0 (release notes)
//   node scripts/version.js prepare minor 0.2.0 [v0.2.4 …]
//                                           the next minor version after 0.2.0 (or after the
//                                           highest release tag given), set as above. Run again
//                                           with another level, it redoes it from there
//   node scripts/version.js base v0.2.3 v0.2.4  the version to count on from: the highest of the
//                                           files' version and the release tags given
//   node scripts/version.js auto 0.2.5 notes.md
//                                           an automatic release: write 0.2.5 everywhere and add
//                                           a 0.2.5 section with notes.md to CHANGELOG.md, leaving
//                                           Unreleased as it is
//
// Every merge to main that changes the app is released on its own as the next patch version
// (tag-release.yml runs `base` and `auto` on a release commit that only the tag points to, as
// main only takes pull requests). That's how installed apps get every change over the air.
//
// A `release:patch`, `release:minor` or `release:major` label on a pull request runs `prepare`
// in CI and pushes the result to the pull request (.github/workflows/release-label.yml);
// merging it tags and publishes the release (tag-release.yml). `npm run bump -- 0.3.0` runs
// `set` by hand; `npm run test:js` runs the check.

import { readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const SEMVER = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/;
const REPO_URL = "https://github.com/nirtuttnauer/pitwall";

/** Swap the first match's capture group 2 for the version, keeping groups 1 and 3. */
const replaceIn = (re) => ({
  read: (text) => text.match(re)?.[2] ?? null,
  write: (text, v) => text.replace(re, (_, a, _old, b) => `${a}${v}${b}`),
});

/** A Cargo.lock entry for one of our own crates. */
const lockEntry = (name) => replaceIn(new RegExp(`(\\[\\[package\\]\\]\\nname = "${name}"\\nversion = ")([^"]+)(")`));

/** Every file that carries the version, and how to read and write it there. */
export const FILES = [
  ["package.json", [replaceIn(/^(\{\n {2}"name": "pitwall",\n {2}"version": ")([^"]+)(")/)]],
  [
    "package-lock.json",
    [
      replaceIn(/^(\{\n {2}"name": "pitwall",\n {2}"version": ")([^"]+)(")/),
      replaceIn(/("packages": \{\n {4}"": \{\n {6}"name": "pitwall",\n {6}"version": ")([^"]+)(")/),
    ],
  ],
  ["src-tauri/tauri.conf.json", [replaceIn(/(\n {2}"version": ")([^"]+)(")/)]],
  ["src-tauri/Cargo.toml", [replaceIn(/(\[package\]\nname = "pitwall"\nversion = ")([^"]+)(")/)]],
  ["src-tauri/Cargo.lock", [lockEntry("pitwall"), lockEntry("pitwall-core")]],
  ["crates/Cargo.toml", [replaceIn(/(\[workspace\.package\]\nversion = ")([^"]+)(")/)]],
  ["crates/Cargo.lock", [lockEntry("pitwall-cli"), lockEntry("pitwall-core"), lockEntry("pitwall-tui")]],
  ["charts/pitwall/Chart.yaml", [replaceIn(/(\nversion: )(\S+)(\n)/), replaceIn(/(\nappVersion: ")([^"]+)(")/)]],
];

const read = (file) => readFileSync(join(ROOT, file), "utf8");

/** The version in package.json, and every place that says otherwise. */
export function survey(readFile = read) {
  const found = FILES.flatMap(([file, places]) => {
    const text = readFile(file);
    return places.map((p, i) => ({ file, place: i, version: p.read(text) }));
  });
  const version = found[0].version;
  return { version, mismatches: found.filter((f) => f.version !== version) };
}

/** The files' new text with the version set to `v`. */
export function setVersion(v, readFile = read) {
  if (!SEMVER.test(v)) throw new Error(`${v} isn't a version like 1.2.3`);
  return FILES.map(([file, places]) => {
    let text = readFile(file);
    for (const p of places) {
      if (p.read(text) === null) throw new Error(`can't find the version in ${file}`);
      text = p.write(text, v);
    }
    return [file, text];
  });
}

/**
 * CHANGELOG.md with its Unreleased section turned into `v`'s, a fresh empty Unreleased above
 * it, and the comparison links at the bottom updated.
 */
export function rollChangelog(text, v, date, prev) {
  const head = "## [Unreleased]";
  if (!text.includes(head)) throw new Error("CHANGELOG.md has no ## [Unreleased] section");
  if (text.includes(`## [${v}]`)) throw new Error(`CHANGELOG.md already has a section for ${v}`);
  const section = notes(text, "Unreleased");
  if (!section.trim()) throw new Error("CHANGELOG.md's Unreleased section is empty: say what changed first");
  let out = text.replace(head, `${head}\n\n## [${v}] - ${date}`);
  // Compare with the previous release only if it was tagged (it has a link of its own).
  const from = prev && text.split("\n").some((l) => l.startsWith(`[${prev}]: `)) ? `v${prev}` : null;
  out = out.replace(/^\[Unreleased\]: .*$/m, `[Unreleased]: ${REPO_URL}/compare/v${v}...HEAD`);
  const link = from ? `[${v}]: ${REPO_URL}/compare/${from}...v${v}` : `[${v}]: ${REPO_URL}/releases/tag/v${v}`;
  out = out.replace(/^(\[Unreleased\]: .*)$/m, `$1\n${link}`);
  return out;
}

/** The version after `v` for a patch, minor or major release. */
export function nextVersion(v, level) {
  const m = /^(\d+)\.(\d+)\.(\d+)/.exec(v);
  if (!m) throw new Error(`${v} isn't a version like 1.2.3`);
  const [a, b, c] = m.slice(1).map(Number);
  if (level === "major") return `${a + 1}.0.0`;
  if (level === "minor") return `${a}.${b + 1}.0`;
  if (level === "patch") return `${a}.${b}.${c + 1}`;
  throw new Error(`${level} isn't patch, minor or major`);
}

/** Undo rollChangelog for `v`: its section becomes Unreleased again, its link goes. */
export function unrollChangelog(text, v) {
  const esc = v.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const head = new RegExp(`## \\[Unreleased\\]\\n\\n## \\[${esc}\\] - [^\\n]*`);
  if (!head.test(text)) throw new Error(`CHANGELOG.md's ${v} section isn't right under an empty Unreleased`);
  return text.replace(head, "## [Unreleased]").replace(new RegExp(`^\\[${esc}\\]: .*\\n`, "m"), "");
}

/**
 * Files' new text for the `level` release after `base` (the highest of main's version and the
 * release tags; `main` is main's own version). If they were already prepared for another
 * version (the label changed), that is undone first.
 */
export function prepare(level, base, readFile = read, date = new Date().toISOString().slice(0, 10), main = base) {
  const v = nextVersion(base, level);
  const current = survey(readFile).version;
  let log = readFile("CHANGELOG.md");
  if (current !== main) log = unrollChangelog(log, current);
  return { version: v, files: [...setVersion(v, readFile), ["CHANGELOG.md", rollChangelog(log, v, date, base)]] };
}

/** Compare two versions like 1.2.3 (pre-releases sort before their release). */
export function compareVersions(a, b) {
  const p = (v) => {
    const m = /^v?(\d+)\.(\d+)\.(\d+)(-.+)?$/.exec(String(v).trim());
    if (!m) throw new Error(`${v} isn't a version like 1.2.3`);
    return [Number(m[1]), Number(m[2]), Number(m[3]), m[4] ? 0 : 1];
  };
  const x = p(a),
    y = p(b);
  for (let i = 0; i < 4; i++) if (x[i] !== y[i]) return x[i] - y[i];
  return 0;
}

/** The highest of `version` and the release tags (v1.2.3; anything else is skipped). */
export function baseVersion(version, tags = []) {
  return tags
    .map((t) => t.trim())
    .filter((t) => /^v\d+\.\d+\.\d+$/.test(t))
    .map((t) => t.slice(1))
    .reduce((hi, v) => (compareVersions(v, hi) > 0 ? v : hi), version);
}

/**
 * CHANGELOG.md with a section for `v` holding `body`, right after Unreleased (which stays as it
 * is, since an automatic release is made on a commit main never sees).
 */
export function addReleaseSection(text, v, date, body) {
  if (text.includes(`## [${v}]`)) throw new Error(`CHANGELOG.md already has a section for ${v}`);
  if (!body.trim()) throw new Error(`no release notes for ${v}`);
  const lines = text.split("\n");
  const start = lines.findIndex((l) => l.startsWith("## [Unreleased]"));
  if (start < 0) throw new Error("CHANGELOG.md has no ## [Unreleased] section");
  let at = lines.findIndex((l, i) => i > start && (l.startsWith("## [") || /^\[[^\]]+\]: /.test(l)));
  if (at < 0) at = lines.length;
  lines.splice(at, 0, `## [${v}] - ${date}`, "", body.trim(), "");
  return lines.join("\n");
}

/** The body of one CHANGELOG.md section, without its heading. */
export function notes(text, v) {
  const lines = text.split("\n");
  const start = lines.findIndex((l) => l.startsWith(`## [${v}]`));
  if (start < 0) return "";
  const end = lines.findIndex((l, i) => i > start && (l.startsWith("## [") || /^\[[^\]]+\]: /.test(l)));
  return lines
    .slice(start + 1, end < 0 ? undefined : end)
    .join("\n")
    .trim();
}

function main([cmd, arg, arg2, ...rest]) {
  const { version, mismatches } = survey();
  const fail = (msg) => {
    console.error(`version: ${msg}`);
    process.exit(1);
  };
  const report = () => {
    if (mismatches.length) {
      fail(
        `package.json says ${version}, but ${mismatches.map((m) => `${m.file} says ${m.version}`).join(", ")}. ` +
          "Run `npm run bump -- <version>` rather than editing them by hand.",
      );
    }
  };
  switch (cmd) {
    case undefined:
      report();
      console.log(version);
      return;
    case "check":
      report();
      if (arg && arg.replace(/^v/, "") !== version) fail(`the tag is ${arg}, but the version is ${version}`);
      console.log(version);
      return;
    case "set": {
      if (!arg) fail("say which version: npm run bump -- 1.2.3");
      const v = arg.replace(/^v/, "");
      for (const [file, text] of setVersion(v)) writeFileSync(join(ROOT, file), text);
      const date = new Date().toISOString().slice(0, 10);
      writeFileSync(join(ROOT, "CHANGELOG.md"), rollChangelog(read("CHANGELOG.md"), v, date, version));
      console.log(`${version} → ${v} in ${FILES.length} files and CHANGELOG.md. Next:`);
      console.log(`  open a pull request with this, and merging it releases ${v} (tag-release.yml)`);
      return;
    }
    case "prepare": {
      let out;
      try {
        const main = arg2 ?? version;
        out = prepare(arg, baseVersion(main, rest), read, undefined, main);
      } catch (e) {
        fail(e.message);
      }
      for (const [file, text] of out.files) writeFileSync(join(ROOT, file), text);
      console.log(out.version);
      return;
    }
    case "base":
      report();
      console.log(baseVersion(version, [arg, arg2, ...rest].filter(Boolean)));
      return;
    case "auto": {
      if (!arg || !arg2) fail("say the version and a notes file: auto 0.2.5 notes.md");
      const v = arg.replace(/^v/, "");
      const date = new Date().toISOString().slice(0, 10);
      try {
        const files = setVersion(v);
        const log = addReleaseSection(read("CHANGELOG.md"), v, date, readFileSync(arg2, "utf8"));
        for (const [file, text] of files) writeFileSync(join(ROOT, file), text);
        writeFileSync(join(ROOT, "CHANGELOG.md"), log);
      } catch (e) {
        fail(e.message);
      }
      console.log(v);
      return;
    }
    case "notes": {
      const body = notes(read("CHANGELOG.md"), (arg ?? version).replace(/^v/, ""));
      if (!body) fail(`CHANGELOG.md has no section for ${arg ?? version}`);
      console.log(body);
      return;
    }
    default:
      fail(`unknown command ${cmd}: use check, set, prepare, base, auto or notes`);
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) main(process.argv.slice(2));
