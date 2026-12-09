#!/usr/bin/env node
// One version for every part of Pitwall. package.json holds it; the other files that carry a
// version follow it, and this script keeps them in step:
//
//   node scripts/version.js                 print the version, and fail if any file disagrees
//   node scripts/version.js check v0.3.0    the same, and fail unless it matches this tag
//   node scripts/version.js set 0.3.0       write 0.3.0 everywhere and date CHANGELOG.md's
//                                           Unreleased section as 0.3.0
//   node scripts/version.js notes 0.3.0     print CHANGELOG.md's section for 0.3.0 (release notes)
//
// `npm run bump -- 0.3.0` runs `set`; `npm run test:js` runs the check.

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

function main([cmd, arg]) {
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
      console.log(`  git commit -am "Release ${v}" && git tag v${v} && git push --follow-tags`);
      return;
    }
    case "notes": {
      const body = notes(read("CHANGELOG.md"), (arg ?? version).replace(/^v/, ""));
      if (!body) fail(`CHANGELOG.md has no section for ${arg ?? version}`);
      console.log(body);
      return;
    }
    default:
      fail(`unknown command ${cmd}: use check, set or notes`);
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) main(process.argv.slice(2));
