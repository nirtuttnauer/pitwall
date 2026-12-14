# Working on Pitwall

Pitwall watches GitHub Actions runners: clusters over SSH, plain self-hosted runners,
this machine as a runner, job logs, PRs and CI trends. It ships as a browser server, a
Tauri desktop app, a terminal UI and a `pitwall` CLI (with an MCP server). CONTRIBUTING.md
has the full story; this file is the short version for a coding agent.

## Where things live

| Path | What it is |
| --- | --- |
| `server.js` | The browser version: serves the built page, the API, `/api/display` and `/metrics` |
| `src/*.js` | Shared JS: poller, model, formatting, config checks, display, metrics, plugins… |
| `src/ui/` | The React page (`src/ui/store/` is its state layer) |
| `crates/core/` | Rust core shared by the desktop app, TUI and CLI (SSH, gh, poller, model, host runner) |
| `crates/cli/` | `pitwall`: the command line and the MCP server |
| `crates/tui/` | `pitwall-tui`: the terminal dashboard |
| `src-tauri/` | The desktop app (its own Cargo workspace) |
| `test/` | Node tests and `test/fake-cluster/` (a pretend ssh/kubectl/helm host) |
| `pi-*.sh` | Scripts sent to a target host; also run locally by the Docker image |

Several modules exist twice, once per language, and must stay in agreement:
`src/*.js` ↔ `crates/core/src/*.rs` (poller, model, demo, formatting, name checks…) and
`src/hostrunner*.js` ↔ `crates/core/src/hostrunner.rs`. When you change one side, change
the other and run both test suites.

## Run the demo

```bash
npm install
npm run demo          # builds the page, then http://localhost:4377 with fictional data
npm run dev:web       # Vite only, against a server you run yourself
cargo run --manifest-path crates/Cargo.toml -p pitwall-tui -- --demo
cargo run --manifest-path crates/Cargo.toml -p pitwall-cli -- --demo status
```

## Before a pull request

Run every check that applies; all must be green:

```bash
npm test                                              # Biome, tsc, page build, Node tests, desktop Rust tests
cargo test --manifest-path crates/Cargo.toml            # core, TUI and CLI
cargo clippy --all-targets --manifest-path crates/Cargo.toml
cargo clippy --all-targets --manifest-path src-tauri/Cargo.toml
npm run format                                        # Biome formatting and import order
```

`npm test` already runs the demo smoke test (`test/demo.test.js`), which loads the demo
data and renders it through the page's model and display code. `crates/cli/tests/` runs
the CLI end to end against `test/fake-cluster/` (needs `node` and `python3`).

## Conventions

- Comments explain why, in the product's own words; keep the existing voice.
- Every name that reaches a shell command or API path is checked first
  (`src/config.js` and `crates/core/src/gh.rs` hold the shared GitHub-name rule).
- Tests are plain `node:test` (JS) and `#[test]` (Rust), next to the code they cover.
- A user-visible change adds a line under **Unreleased** in CHANGELOG.md.
- Versions live in many files; never edit them by hand. Use `npm run bump` (see `scripts/version.js`).
- Do not commit build output (`dist/`), local data (`history.jsonl`, `health.jsonl`,
  `config.json`) or tooling folders.
