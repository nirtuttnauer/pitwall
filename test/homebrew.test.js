import assert from "node:assert/strict";
import { test } from "node:test";
import { cask, formula } from "../scripts/homebrew.js";

const sha = (n) => String(n).repeat(64);

test("the formula installs pitwall and pitwall-tui from the release archives", () => {
  const rb = formula("0.3.0", {
    "pitwall-macos-arm64": sha(1),
    "pitwall-tui-macos-arm64": sha(2),
    "pitwall-linux-arm64": sha(3),
    "pitwall-tui-linux-arm64": sha(4),
    "pitwall-linux-x86_64": sha(5),
    "pitwall-tui-linux-x86_64": sha(6),
  });
  assert.match(rb, /class Pitwall < Formula/);
  assert.match(rb, /version "0\.3\.0"/);
  assert.match(rb, /releases\/download\/v0\.3\.0\/pitwall-macos-arm64\.tar\.gz"\n\s+sha256 "1{64}"/);
  assert.match(rb, /releases\/download\/v0\.3\.0\/pitwall-tui-linux-x86_64\.tar\.gz"\n\s+sha256 "6{64}"/);
  assert.match(rb, /=> "pitwall"/);
  assert.match(rb, /=> "pitwall-tui"/);
  assert.doesNotMatch(rb, /undefined/);
});

test("the cask installs the universal dmg", () => {
  const rb = cask("0.3.0", sha("a"));
  assert.match(rb, /cask "pitwall" do/);
  assert.match(rb, /sha256 "a{64}"/);
  assert.match(rb, /Pitwall_#\{version\}_universal\.dmg/);
  assert.match(rb, /app "Pitwall\.app"/);
});
