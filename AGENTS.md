# AGENTS.md

Guidance for coding agents working on Pitwall. [CONTRIBUTING.md](CONTRIBUTING.md) is the full
contributor guide; this file is the short version, plus the boundaries on what an agent may
do on its own and what always waits for the maintainer.

## What Pitwall is

Pitwall watches self-hosted GitHub Actions runners: one React page served by a small Node
server (`server.js`) or wrapped as a Tauri desktop app, plus a shared Rust core with a
terminal UI and a CLI. The layout and the rules for each part are in
[CONTRIBUTING.md](CONTRIBUTING.md).

## Set up and run

- Node.js 22 and npm. Rust (stable) only when touching `crates/` or `src-tauri/`.
- `npm install`, then work against the demo: `npm run demo` needs no cluster, SSH host or
  GitHub login. The demo data (`src/demo.js`) is fictional and deterministic for a given
  time, so it is also how screenshots and smoke checks stay repeatable.

## Edit boundaries

An agent may, without asking:

- Read the repo, create branches, and edit code, tests and docs.
- Run the checks below and the demo.
- Prepare a pull request for the maintainer to review.

An agent must stop and get the maintainer's explicit approval first for:

- **Merging to `main`.** Every merge that changes Pitwall is released automatically
  (`tag-release.yml`), so merging *is* releasing.
- **Releasing a version:** adding a `release:*` label, bumping the version
  (`scripts/version.js` owns every copy of it), pushing a `v*` tag, or publishing a GitHub
  Release.
- **Signing:** anything touching the `TAURI_SIGNING_PRIVATE_KEY` secret or the update
  packages it signs. Losing or changing that key breaks updates for every installed app.
- **CI runners:** changing a workflow so a job runs on a self-hosted runner. The repository
  is public, and a pull request from a fork must never reach one (see `ci.yml`).
- **The release plumbing:** `release.yml`, `tag-release.yml`, `release-label.yml`,
  `docker.yml`, `homebrew.yml` and `chart.yml`.
- **Anything personal.** Host names, addresses and real repo names never enter the repo;
  they live in the git-ignored `config.json`, `history.jsonl` and `health.jsonl`.

## Required checks before merge

Run these before proposing a merge. CI (`ci.yml`) runs the same ones, and CI must be green.

```bash
npm run test:js      # Biome lint, type check, page build, then the Node tests in test/
npm run smoke:demo   # starts the demo and verifies the runners and queue screens get data
cargo test --manifest-path crates/Cargo.toml        # when crates/ changes
cargo test --manifest-path src-tauri/Cargo.toml     # when src-tauri/ changes
```

## Standing rules

- One change per pull request, small enough to review in one sitting, with an imperative
  title saying what changes for the person using Pitwall.
- Tests go with logic changes (`test/`, plain `node:test`).
- A line under Unreleased in [CHANGELOG.md](CHANGELOG.md) for anything a person using
  Pitwall would notice. Docs, CI and refactors need no line.
- Screenshots from the demo data for anything visible.
- Logic is plain JavaScript with no runtime packages. If you change how `src/poller.js`,
  `src/model.js` or `src/demo.js` compute something, mirror it in `crates/core`.
