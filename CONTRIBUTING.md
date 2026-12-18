# Contributing

Thanks for looking. Pitwall is small on purpose: the logic is plain JavaScript with no
runtime packages (the browser server included), the interface is one React page, and the
Rust side is a thin shell around SSH, `gh` and the config file. This guide covers getting
set up, where things live, how to run each version, the checks, and how pull requests go.

Found a security problem? Please report it privately, as [SECURITY.md](SECURITY.md) describes,
not in an issue or pull request.

## Contributor License Agreement

Before your first pull request can be merged, you sign the
[Pitwall Contributor License Agreement](CLA.md) (CLA). You keep the copyright in your work;
the CLA lets the project use your contribution under any license, the open source one and
others, including the commercial license of Pitwall Pro. Pitwall itself stays under
Apache 2.0.

Signing takes one comment. When you open a pull request, a bot asks you to sign and gives
you the sentence to post; post it from the account that made the commits, and the check
passes. You sign once, and it covers all your later pull requests. Signatures are kept on
the `cla-signatures` branch.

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
- `PITWALL_NO_UPDATE_CHECK=1` keeps the browser version, the CLI and the terminal UI from
  asking GitHub whether a newer release is out.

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
scripts/        version.js: the one version, kept in step across every file that carries it
examples/       a plugin to copy from (docs/extending.md)
```

In more detail:

- **Data in, numbers out.** `src/poller.js` fetches; `src/model.js`, `insights.js`,
  `reasons.js`, `whatif.js`, `replay.js` and `health.js` compute. `config.js` holds the target format and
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
  (`ssh.rs`, `github.rs`, `config.rs`, `repos.rs`, `records.rs`, `hostrunner.rs`, `tray.rs`,
  `updates.rs`); `main.rs` only wires them up. SSH, `gh` and config go through `pitwall-core`.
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
- **Extending.** Plugins (`src/plugins.js` on the server, `src/ui/plugins.tsx` in the page)
  and the core's `Source` trait (`crates/core/src/source.rs`) are how bigger features plug in
  without forking. Keep them generic: a hook any plugin could use, never one written for a
  single feature. [docs/extending.md](docs/extending.md) is the reference.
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

[`cla.yml`](.github/workflows/cla.yml) checks that everyone who made a commit in a pull
request has signed the [CLA](#contributor-license-agreement), and records new signatures.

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
- **Changelog**: add a line under Unreleased in [CHANGELOG.md](CHANGELOG.md) for anything a
  person using Pitwall would notice (see [Versions and the changelog](#versions-and-the-changelog)).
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

## Versions and the changelog

Every part of Pitwall (the desktop app, the browser version and its Docker image,
`pitwall-tui` and `pitwall`) shares **one version**, following [Semantic Versioning](https://semver.org):
a breaking change to `config.json`, the CLI's output or the MCP tools bumps the major version
(the minor while it is 0.x), a new feature the minor, a fix the patch.

`package.json` holds it. [`scripts/version.js`](scripts/version.js) knows every other file that
carries a copy (`package-lock.json`, `src-tauri/tauri.conf.json`, `src-tauri/Cargo.toml`,
`crates/Cargo.toml`, both `Cargo.lock`s and `charts/pitwall/Chart.yaml`) and keeps them in step, and `npm run test:js` fails
if any of them disagrees. Don't edit them by hand: a release label (below) or `npm run bump` does it.

**[CHANGELOG.md](CHANGELOG.md)** says what changed for the people using Pitwall. A pull request
that changes something they would notice adds a line under **Unreleased**, in the section that
fits (Added, Changed, Fixed, Removed), linked to the pull request. Docs, CI and refactors need
no line unless they change how Pitwall is installed or used.

## Releasing

**Every merge is released.** When a merge to `main` changes Pitwall (anything but docs,
Markdown and images), [`tag-release.yml`](.github/workflows/tag-release.yml) releases it as the
next patch version after the highest of `main`'s version and the release tags. `main` only takes
pull requests, so it makes that version's bump as a release commit on top of the merge that only
the tag points to, with the titles of the pull requests merged since the last release as its
notes; `main` keeps its version and its Unreleased section. That's how installed apps get every
change over the air. Actions › Tag release › Run workflow releases `main` on demand.

For a minor or major release, or one whose notes come from CHANGELOG.md, use a label:

1. Put **`release:patch`**, **`release:minor`** or **`release:major`** on the pull request that
   should ship (it can be the one with the change itself, or a pull request that only releases
   what is already under Unreleased). [`release-label.yml`](.github/workflows/release-label.yml)
   commits the bump to it: the next version after `main`'s (or the highest release tag's) in every file, and CHANGELOG.md's
   Unreleased section dated as that version. The label needs something under Unreleased, and
   only one release label at a time. Changing the label redoes the bump.
2. **Merge it.** [`tag-release.yml`](.github/workflows/tag-release.yml) sees that the version on
   `main` changed, tags the commit `v0.3.0`, and runs the release:
   [`release.yml`](.github/workflows/release.yml) checks the tag against the version, builds
   the desktop apps for macOS, Linux and Windows with their signed update packages and
   `latest.json`, and the `pitwall` and `pitwall-tui` archives for each platform with a
   `.sha256` beside each, attaches them to a release whose notes come from CHANGELOG.md, and
   **publishes** it once every build is attached. [`docker.yml`](.github/workflows/docker.yml)
   pushes the image as `:0.3.0` and `:0.3`.
3. That's it: the apps, `pitwall update` and the browser version offer the update from then on.
   If a build fails, the release stays a draft: fix it, then re-run the failed jobs.

The bump commit is made by GitHub Actions, so CI doesn't run on it in the pull request; the
version check runs on `main` after the merge. Pull requests from forks can't be pushed to, so a
maintainer releases from a branch of their own. By hand, `npm run bump -- 0.3.0` does the same
bump locally, and merging that releases too; pushing a `v0.3.0` tag on a commit that already
has that version also starts `release.yml`.

The signing key for desktop updates is the repository secret `TAURI_SIGNING_PRIVATE_KEY`; its
public half is in `src-tauri/tauri.conf.json`. Losing it means installed apps can't verify, and
so won't install, any later update, so keep a copy somewhere safe.

### How each version updates

| Version | How it finds out | How it updates |
| ------- | ---------------- | -------------- |
| Desktop app | Tauri's updater reads `latest.json` from the latest release, at start and every hour | Settings › About, or the sidebar button: downloads, checks the signature, installs and restarts |
| Browser version | `server.js` asks GitHub at start and every 6 hours (`src/updates.js`) | Can't update itself: the sidebar and Settings say a release is out and how to update (`docker pull`, or `git pull`) |
| `pitwall` | `pitwall update --check` | `pitwall update`: downloads this platform's archive, checks its `.sha256`, replaces the binary (and `pitwall-tui` beside it) |
| `pitwall-tui` | Asks once at start, says so in the footer | `pitwall update`, or a new download |

None of them ask in demo mode, and `PITWALL_NO_UPDATE_CHECK=1` stops the browser version, the
CLI and the terminal UI from asking on their own. `PITWALL_GITHUB_API` points those checks at a
fake GitHub: `crates/cli/tests/update.rs` and `test/updates.test.js` do that.
