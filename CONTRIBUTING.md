# Contributing

Thanks for looking. Pitwall is small on purpose: the logic is plain JavaScript with no
runtime packages (the browser server included), the interface is one React page, and the
Rust side is a thin shell around SSH, `gh` and the config file. This guide covers getting
set up, where things live, how to run each version, the checks, and how pull requests go.

Found a security problem? Please report it privately, as [SECURITY.md](SECURITY.md) describes,
not in an issue or pull request.

## Setup

You need:

- **Node.js 22** and npm, for the page, the browser version and the JavaScript tests.
- **Rust (stable)**, via [rustup](https://rustup.rs), for the desktop app, the shared core
  and the terminal UI. You can skip it if you only touch the page or `server.js`.
- **Tauri's system libraries**, for the desktop app only. On macOS that is the Xcode command
  line tools; on Windows, the WebView2 runtime and the MSVC build tools; on Debian or Ubuntu:

  ```bash
  sudo apt-get install build-essential pkg-config curl file libssl-dev \
    libwebkit2gtk-4.1-dev libgtk-3-dev librsvg2-dev libayatana-appindicator3-dev
  ```

Then:

```bash
git clone https://github.com/nirtuttnauer/pitwall
cd pitwall
npm install
git config blame.ignoreRevsFile .git-blame-ignore-revs   # skip the one reformatting commit in git blame
```

Nothing else is needed to work on Pitwall: the demo runs on fictional data, with no cluster,
SSH host or GitHub login. To see your own runners you also need `ssh` access to a k3s host
with Actions Runner Controller and a signed-in [GitHub CLI](https://cli.github.com); the
[README](README.md) walks through that.

## Running it

Every version has a demo mode with the same fictional data (`src/demo.js` for the page and the
browser server, `crates/core/src/demo.rs` for the terminal UI and the CLI). Use it for screenshots.

| Version | Demo | Your targets |
| ------- | ---- | ------------ |
| Browser (`server.js`) | `npm run demo`, then open http://localhost:4377 | `npm start` |
| Desktop app (Tauri) | `PITWALL_DEMO=1 npm run dev` (`PITWALL_DEMO=insights` opens on Insights) | `npm run dev` |
| Terminal UI | `cargo run --manifest-path crates/Cargo.toml -p pitwall-tui -- --demo` | the same without `--demo` |
| CLI and MCP server | `cargo run --manifest-path crates/Cargo.toml -p pitwall-cli -- --demo status` (or `mcp`) | the same without `--demo` |
| Page with hot reload | `npm run dev:web`, alongside a running `npm start` or `npm run demo` | |

Useful knobs:

- `PORT` changes the browser version's port (default 4377).
- `PITWALL_DATA=<dir>` tells the browser version where to keep `config.json`, history and
  health samples (default: the repo folder, where git ignores them).
- `pitwall-tui --print --size 120x30` draws one frame as plain text and exits, which is the
  quickest way to check a terminal UI change. `--json` prints the collected state, `--help`
  lists the rest, and [crates/tui/README.md](crates/tui/README.md) has the keys.
- `pitwall --demo <command> --json` shows exactly what the matching MCP tool returns.
  `PITWALL_SSH=<file>`, `PITWALL_GH=<file>` and `PITWALL_GITHUB_API=<url>` point the Rust core
  at a fake `ssh`, `gh` and GitHub API; `crates/cli/tests/fake_cluster.rs` uses both, with `test/fake-cluster/`.
- `npm run build` builds the desktop app for your platform into `src-tauri/target/`.

## Project layout

```
src/            the logic, in plain JavaScript, shared by the page and server.js
src/ui/         the interface: one React + TypeScript page, built by Vite into dist/
src/components/ shadcn/ui components
server.js       the browser version: polls in the background and serves the page on localhost
src-tauri/      the desktop app (Tauri 2): runs the same page, with a few Rust commands
crates/core/    the shared Rust core: SSH, gh, targets; with `poll`, the poller and model
crates/tui/     pitwall-tui, the terminal UI, on the shared core
crates/cli/     pitwall, the command line tool and MCP server, on the shared core
pi-*.sh         scripts that run on a target host over SSH
runner-setup/   scripts for the runner side (Actions Runner Controller on k3s)
test/           Node tests, plus test/fake-cluster (a pretend host, cluster and GitHub)
```

In more detail:

- **Data in, numbers out.** `src/poller.js` fetches; `src/model.js`, `insights.js`,
  `reasons.js`, `whatif.js` and `health.js` compute. `config.js` holds the target format and
  its validation, `registry.js` adding and removing repos' runners. They are plain functions
  with tests in `test/`. Add a test with any change there.
- **The page** (`src/ui/`). `app.tsx` is the shell and each screen part has its own file;
  `panel.tsx` is the menu bar panel. State and side effects live outside React in `store/`,
  one file per concern (`state`, `source`, `view`, `actions`, `chrome`, `notify`, `updates`),
  and screens import them through `store.ts`. The plain-JavaScript logic is reached through
  `logic.ts`, where its shapes are declared, and the desktop bridge through `tauri.ts`. Logic
  that needs no screen (like `changes.ts`) is tested in `test/` too. Components come from
  shadcn/ui (`npx shadcn add`); colours and radii are tokens in `src/ui/index.css`.
- **Two hosts for one page.** The page checks `tauri.ts` to tell which one it is in. In the
  browser, `server.js` answers its `/api/*` calls and stands in for desktop features (the
  Notification API for notifications, the tab title and favicon badge for the Dock badge).
  A feature that touches SSH, GitHub or files needs both a route in `server.js` and a
  command in `src-tauri/src/`, and should be tried in both.
- **The desktop app** (`src-tauri/src/`) exposes a few narrow commands, grouped by file
  (`ssh.rs`, `github.rs`, `config.rs`, `repos.rs`, `records.rs`, `tray.rs`, `updates.rs`);
  `main.rs` only wires them up. SSH, `gh` and config go through `pitwall-core`.
- **The shared core** (`crates/`) is its own Cargo workspace with `core`, `tui` and `cli`. The
  desktop app depends on `crates/core` by path, without the `poll` feature, and is not a
  member of that workspace (it keeps its own `Cargo.lock`). Behind `poll`, the core holds a
  Rust port of `src/poller.js`, `src/model.js` and `src/demo.js` for the terminal UI and the
  CLI. If you change how those compute something, mirror it in `crates/core` so they agree.
- **The CLI** (`crates/cli/`) answers each question once, as JSON (`ops.rs`), and both the
  text output (`text.rs`) and the MCP tools (`mcp.rs`) are drawn from that, so they can't
  disagree. Anything that changes something is checked against the live state first, asks
  before acting on the command line, and is an MCP tool only with `--allow-write`.
- **Remote scripts.** `pi-snapshot.sh` (the cluster, its nodes and the host's vitals as
  one JSON object), `pi-livelog.sh` (a running job's log) and `pi-repo.sh` (add or remove a
  repo's scale set) run on the target over SSH. `server.js` reads them and the Rust side
  compiles them in, so both versions run the same file. Keep them POSIX `sh`, with LF endings
  (`.gitattributes` enforces it), and print failures as one readable line on stderr.
- **Anything that ends up in a command line** (host names, namespaces, repo names) is
  validated both in JavaScript and in Rust.

## Checks

Run these before you push. CI runs the same ones.

```bash
npm run test:js   # Biome lint, type check, page build, then the Node tests in test/
cargo test --manifest-path crates/Cargo.toml        # the shared core, the terminal UI and the CLI
cargo test --manifest-path src-tauri/Cargo.toml     # the desktop app (needs Tauri's libraries)
npm test          # test:js and the desktop app's Rust tests together
```

`npm run format` fixes formatting and import order; `npm run lint` only checks. Lint findings
are fixed in code. Where a rule is wrong for one line, suppress that line with the reason
beside it, not the rule.

For anything that talks to a cluster, `test/fake-cluster/` has a stateful fake `ssh`,
`kubectl` and `helm` and a fake GitHub API, so tests and screenshots run end to end without
a real host. `test/registry.test.js` shows how to use it.

## CI

[`ci.yml`](.github/workflows/ci.yml) runs on every push to `main` and every pull request:

- **Tests** (Linux): `npm run test:js`, the desktop app's Rust tests, the shared core's,
  terminal UI's and CLI's tests (the CLI's run end to end against `test/fake-cluster/`), and
  `pitwall-tui --demo --print` and `pitwall --demo status` smoke runs.
- **Windows core and terminal UI**: the core, terminal UI and CLI tests on Windows, where the
  core takes a different SSH path.
- **macOS app builds**: only when started by hand (Actions › CI › Run workflow, with the box
  ticked).

These jobs run on GitHub-hosted runners, not on a self-hosted one. The repository is public,
and a pull request from a fork must never reach a self-hosted runner, so keep it that way
when you edit the workflow.

## Pull requests

- **One change per pull request**, on a branch off `main`. Keep it small enough to review
  in one sitting.
- **Title** in the imperative, saying what changes for the person using Pitwall: "Open a
  machine health page from the node in the sidebar", not "Add machine.tsx".
- **Description**: what changes and why, in a few lines or bullets, then anything a
  reviewer should know (both versions affected, a migration, something not yet tried on a
  real cluster).
- **Screenshots** for anything visible, from the demo data. If it touches the page, show it
  in both the browser and the desktop app, and in light and dark when colours change.
- **Tests** go with logic changes, and CI must be green before merging. Pull requests are
  squash-merged, so the title becomes the commit on `main`.
- **Docs**: update the README when you change how Pitwall is installed or used. The README
  is translated into 17 languages (`README.<lang>.md`); you don't have to update those, but
  say in the description that they now lag behind, so they can be caught up. Each one starts
  with the same language switcher, so a new language means editing all of them.
- **Nothing personal in the repo**: host names, addresses and repo names live in
  `config.json`, `history.jsonl` and `health.jsonl`, which git ignores.

Bugs and ideas are welcome as issues; the templates ask for what helps.

## Ground rules for the interface

- One idea per screen: **Now** is about what is running; **Insights** is about trends.
- State is never shown by colour alone.
- Charts follow one rule set: a single series colour, one scale per chart, values available
  as text.

## Releasing

Bump the version in `package.json`, `src-tauri/Cargo.toml`, `src-tauri/tauri.conf.json` and
`crates/Cargo.toml`, then push a `v*` tag. [`release.yml`](.github/workflows/release.yml)
builds the desktop apps for macOS, Linux and Windows and the terminal UI and CLI binaries, and drafts
a GitHub Release with them.
