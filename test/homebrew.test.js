import assert from "node:assert/strict";
import { test } from "node:test";
import { cask, formula, PLATFORMS } from "../scripts/homebrew.js";

const sha = Object.fromEntries(
  PLATFORMS.flatMap((p, i) => [
    [`pitwall-${p}`, String(i).repeat(64)],
    [`pitwall-tui-${p}`, String(i + 5).repeat(64)],
  ]),
);

test("the formula points every platform at its release archives and checksums", () => {
  const rb = formula("1.2.3", sha);
  assert.match(rb, /version "1\.2\.3"/);
  for (const p of PLATFORMS) {
    assert.ok(rb.includes(`releases/download/v1.2.3/pitwall-${p}.tar.gz"`), p);
    assert.ok(rb.includes(`releases/download/v1.2.3/pitwall-tui-${p}.tar.gz"`), p);
    assert.ok(rb.includes(sha[`pitwall-${p}`]) && rb.includes(sha[`pitwall-tui-${p}`]), p);
  }
  assert.doesNotMatch(rb, /undefined/);
  assert.match(rb, /bin\.install Dir\["pitwall-\*"\]\.first => "pitwall"/);
});

test("the cask installs the universal app", () => {
  const rb = cask("1.2.3", "a".repeat(64));
  assert.match(rb, /cask "pitwall" do/);
  assert.match(rb, /sha256 "a{64}"/);
  assert.match(rb, /Pitwall_#\{version\}_universal\.dmg/);
  assert.match(rb, /app "Pitwall\.app"/);
});
