#!/usr/bin/env node
// Homebrew: writes the tap's formula (the `pitwall` CLI and `pitwall-tui`) and cask (the desktop
// app) for a published release, so a Mac or Linux user can install Pitwall with
//
//   brew install nirtuttnauer/tap/pitwall          the CLI, MCP server and terminal UI
//   brew install --cask nirtuttnauer/tap/pitwall   the desktop app
//
//   node scripts/homebrew.js v0.2.4 ../homebrew-tap   write Formula/pitwall.rb and
//                                                      Casks/pitwall.rb into the tap's clone
//
// The checksums come from the release itself: the .sha256 files beside the CLI and terminal UI
// archives, and the dmg's own bytes (it has no .sha256). release.yml runs this after each
// release is published and pushes the result to the tap (nirtuttnauer/homebrew-tap).

import { createHash } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const REPO_URL = "https://github.com/nirtuttnauer/pitwall";
const download = (tag, asset) => `${REPO_URL}/releases/download/${tag}/${asset}`;

async function fetchOk(url) {
  const response = await fetch(url, { redirect: "follow" });
  if (!response.ok) throw new Error(`${url}: HTTP ${response.status}`);
  return response;
}

/** The checksum in an archive's .sha256 file ("<hex>  <name>"). */
async function publishedSha(tag, asset) {
  const text = await (await fetchOk(download(tag, `${asset}.sha256`))).text();
  const hex = text.trim().split(/\s+/)[0];
  if (!/^[0-9a-f]{64}$/.test(hex)) throw new Error(`${asset}.sha256 holds no checksum`);
  return hex;
}

/** The checksum of an asset that has no .sha256 beside it. */
async function computedSha(tag, asset) {
  const bytes = Buffer.from(await (await fetchOk(download(tag, asset))).arrayBuffer());
  return createHash("sha256").update(bytes).digest("hex");
}

export function formula(version, sha) {
  const tag = `v${version}`;
  const block = (platform, indent) =>
    [
      `${indent}url "${download(tag, `pitwall-${platform}.tar.gz`)}"`,
      `${indent}sha256 "${sha[`pitwall-${platform}`]}"`,
      "",
      `${indent}resource "pitwall-tui" do`,
      `${indent}  url "${download(tag, `pitwall-tui-${platform}.tar.gz`)}"`,
      `${indent}  sha256 "${sha[`pitwall-tui-${platform}`]}"`,
      `${indent}end`,
    ].join("\n");
  return `# Written by scripts/homebrew.js in ${REPO_URL} for each release. Edits here are replaced.
class Pitwall < Formula
  desc "Live view of GitHub Actions jobs on self-hosted runners, as a CLI, MCP server and TUI"
  homepage "https://tutn.io/projects/pitwall"
  version "${version}"
  license "Apache-2.0"

  on_macos do
    depends_on arch: :arm64

${block("macos-arm64", "    ")}
  end

  on_linux do
    on_arm do
${block("linux-arm64", "      ")}
    end
    on_intel do
${block("linux-x86_64", "      ")}
    end
  end

  def install
    bin.install Dir["pitwall-*"].first => "pitwall"
    resource("pitwall-tui").stage { bin.install Dir["pitwall-tui-*"].first => "pitwall-tui" }
  end

  def caveats
    <<~EOS
      Pitwall also needs the GitHub CLI (gh), signed in, and SSH to your cluster's control-plane host.
      Try it with fictional data: pitwall-tui --demo
      Use \`brew upgrade pitwall\` to update; \`pitwall update\` would install outside Homebrew.
    EOS
  end

  test do
    assert_match version.to_s, shell_output("#{bin}/pitwall --version")
    assert_match version.to_s, shell_output("#{bin}/pitwall-tui --version")
  end
end
`;
}

export function cask(version, dmgSha) {
  return `# Written by scripts/homebrew.js in ${REPO_URL} for each release. Edits here are replaced.
cask "pitwall" do
  version "${version}"
  sha256 "${dmgSha}"

  url "${REPO_URL}/releases/download/v#{version}/Pitwall_#{version}_universal.dmg"
  name "Pitwall"
  desc "Live view of GitHub Actions jobs on self-hosted runners"
  homepage "https://tutn.io/projects/pitwall"

  livecheck do
    url :url
    strategy :github_latest
  end

  auto_updates true

  app "Pitwall.app"

  zap trash: [
    "~/Library/Application Support/dev.pitwall.desktop",
    "~/Library/Caches/dev.pitwall.desktop",
    "~/Library/Preferences/dev.pitwall.desktop.plist",
    "~/Library/Saved Application State/dev.pitwall.desktop.savedState",
    "~/Library/WebKit/dev.pitwall.desktop",
  ]

  caveats <<~EOS
    Pitwall isn't notarized by Apple yet, so macOS stops it the first time it opens.
    Open it once from System Settings › Privacy & Security › Open Anyway, or run:
      xattr -dr com.apple.quarantine /Applications/Pitwall.app
  EOS
end
`;
}

async function main([tag, out]) {
  if (!/^v\d+\.\d+\.\d+$/.test(tag ?? "") || !out) {
    console.error("usage: node scripts/homebrew.js vX.Y.Z <tap-dir>");
    process.exit(2);
  }
  const version = tag.slice(1);
  const sha = {};
  for (const bin of ["pitwall", "pitwall-tui"]) {
    for (const platform of ["macos-arm64", "linux-arm64", "linux-x86_64"]) {
      const name = `${bin}-${platform}`;
      sha[name] = await publishedSha(tag, `${name}.tar.gz`);
    }
  }
  const dmgSha = await computedSha(tag, `Pitwall_${version}_universal.dmg`);
  mkdirSync(join(out, "Formula"), { recursive: true });
  mkdirSync(join(out, "Casks"), { recursive: true });
  writeFileSync(join(out, "Formula", "pitwall.rb"), formula(version, sha));
  writeFileSync(join(out, "Casks", "pitwall.rb"), cask(version, dmgSha));
  console.log(`Wrote Formula/pitwall.rb and Casks/pitwall.rb for ${tag} in ${out}`);
}

if (import.meta.url === `file://${process.argv[1]}`) await main(process.argv.slice(2));
