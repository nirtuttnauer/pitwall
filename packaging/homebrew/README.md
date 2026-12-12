# Homebrew tap

Pitwall's formula and cask live in a tap repository, `nirtuttnauer/homebrew-tap`, so that

```bash
brew install nirtuttnauer/tap/pitwall           # the pitwall CLI (and MCP server) and pitwall-tui
brew install --cask nirtuttnauer/tap/pitwall    # the desktop app
```

work. Nothing in the tap is written by hand: after every release,
[`.github/workflows/homebrew.yml`](../../.github/workflows/homebrew.yml) runs
[`scripts/homebrew.js`](../../scripts/homebrew.js), which reads the release's checksums and
pushes `Formula/pitwall.rb` and `Casks/pitwall.rb` to the tap.

## Setting it up (once)

1. Create a **public** repository named `homebrew-tap` under the same owner, with a README.
2. Make a fine-grained personal access token with **Contents: read and write** on that
   repository only, and save it in this repository as the Actions secret `HOMEBREW_TAP_TOKEN`.
3. Run **Actions › Homebrew tap › Run workflow** with the latest release tag (like `v0.2.3`),
   or wait for the next release.

To write the files by hand instead: `node scripts/homebrew.js v0.2.3 path/to/homebrew-tap`.

## Notes

- The formula installs the release's prebuilt binaries for Apple silicon Macs and Linux
  (x86_64 and arm64). There is no Intel Mac build of the CLI yet, so it refuses there.
- `pitwall update` won't overwrite a Homebrew copy; it says to run `brew upgrade pitwall`.
- The app updates itself, so the cask says `auto_updates true`. It isn't notarized by Apple
  yet, so the cask's caveats give the `xattr` command for the first launch.
