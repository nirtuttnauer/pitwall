# Changelog

What changed in each release of Pitwall: the desktop app, the browser version (and its Docker
image), `pitwall-tui` and the `pitwall` CLI. They share one version number.

The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and versions follow
[Semantic Versioning](https://semver.org/spec/v2.0.0.html). Add a line under **Unreleased** in
the pull request that makes the change; `npm run bump -- <version>` turns that section into the
release's. [CONTRIBUTING.md](CONTRIBUTING.md#releasing) has the whole release process.

## [Unreleased]

Everything since 0.2.0. The first release published on GitHub.

### Added

- **Updates over the air, after every change.** Every merge to `main` that changes Pitwall is
  now released on its own, as the next patch version, so the desktop app, `pitwall update` and
  the Docker image pick it up without rebuilding or reinstalling. The desktop app checks every
  hour instead of every 6, and installs a new version by itself the next time its window is in
  the background (Settings › About › Install updates automatically, on by default).
- **Plugin events.** A server plugin can call `api.on("action" | "config" | "repos", fn)` to
  hear, after the fact, when the page re-runs or cancels a job, saves the targets, or gives a
  repo runners. For audit logs and alerts; see `docs/extending.md`.
- **Who ran each job, in history.** Stored history records now keep the job's author (person,
  bot or AI agent, from `src/authors.js`), so per-author numbers like failure rate, compute and
  fix-push-fail loops can be counted over time, by Pitwall and by plugins. Older records have
  none and count as unknown.
- **Ghost cars.** A running job's step bar now races the fastest passing run of the same job
  (from its own branch first, then main): faint ticks mark where that run finished each step,
  a step that has lost time to it gets a red outline, and the card says how far behind or ahead
  of the best run this one is, and which step lost the most. In the desktop app and the browser
  version.
- **Spot bot and AI agent jobs.** Every job is tagged with who is behind its run: a person, a
  bot (Dependabot, Renovate…) or an AI coding agent (Claude, Copilot, Codex, Devin, Cursor,
  Jules…), found by the agent's GitHub App account, its `claude/`-style branch, or the
  co-author line it leaves in the commit (except on main, where that line means a person merged
  the agent's pull request). Bays, the queue, the Pull requests screen and the
  timeline show a small tag, and an Everyone / People / Bots / Agents filter narrows the wall;
  other jobs stay in the bays faintly, so the machine still looks as busy as it is.
  `pitwall jobs --author agent` and the MCP `jobs` tool's `author` do the same.
- **Replay.** A past day of job history played back like race footage: the bays fill and
  empty, the queue grows and drains, and the scrubber marks every failure. Play at 1 minute to
  1 hour a second (quiet hours are skipped), drag to any moment, or click a job to jump to it.
  The browser version can copy a link to the moment. `4` opens it. The demo's history is
  busier, so its days are worth replaying.
- **A summary feed for desk displays.** `/api/display` in the browser version gives a compact
  summary for small devices to poll: a lamp colour (green, amber, red) with its reason, bays,
  the queue, running and queued jobs, repos whose main is failing, and each host's
  temperature, load, memory and disk. `?format=text` sends plain ASCII lines for a character
  LCD. `PITWALL_DISPLAY_TOKEN` lets a device on your network read it, and only it.
  ([docs/display.md](docs/display.md))
- **Strategy calls: how long a push would wait and run.** `pitwall eta` predicts, before you
  push, when each job gets a runner, how long it runs and when the push is done, with a
  quick-to-slow range and the bay that frees up first. `pitwall eta --install-hook` prints it
  on every `git push`; the MCP server's `push_eta` tool lets Claude answer "should I push
  now?"; and `pitwall-tui` has a Strategy view with a push to every repo on a timeline.
- **Plugins and sources.** The browser version loads plugins named in `PITWALL_PLUGINS`:
  they add API routes and draw into slots on the page, behind the same checks as Pitwall's own
  API. The Rust core gains a `Source` trait, so other systems that run jobs on machines can
  share one wall, with GitHub Actions as the first. See [docs/extending.md](docs/extending.md).
- **Versioning and updates.** One version for every part of Pitwall, kept in step by
  `npm run bump`; tags are checked against it and release notes come from this file.
  `pitwall update` and `pitwall-tui`'s footer tell you when a newer release is out, and
  `pitwall update` installs it (checksum-verified, `pitwall-tui` beside it included). The browser
  version says when a newer release is out, in the sidebar and in Settings. This changelog.
  ([#17])
- **Releases from a label.** A `release:patch`, `release:minor` or `release:major` label on a
  pull request bumps the version in it; merging it tags, builds and publishes the release.
- **`pitwall`, a command line tool and MCP server** on the shared Rust core: `status`, `queue`,
  `jobs`, `runners`, `repos`, `prs`, `health` and `log`, with `--json`; `rerun`, `cancel` and
  adding or removing a repo's runners after asking; `pitwall mcp` for Claude and other agents,
  read-only unless started with `--allow-write`. ([#16])
- **Machine health page**, opened from the node in the sidebar: live tiles for CPU, memory,
  temperature, disk, runner pods and power, and graphs of the host over 1h to 30d ([#7]),
  then restyled after Beszel with meters, one card per graph and an Average / Peak switch ([#13]).
- **Add and remove repos' runners from the dashboard.** An Add repo button lists the repos you
  administer, gives the one you pick its own runner scale set and shows each step; removing
  asks first. In the desktop app and the browser version. ([#8])
- **`pitwall-tui`, a terminal UI**, on a new shared Rust core (`crates/core`) that the desktop
  app uses too, with release builds for Linux (x86_64 and arm64), macOS and Windows. ([#6])
- **Windows**: an installer (`.msi` and setup `.exe`) with updates, and a `pitwall-tui` build. ([#10])
- **The browser version in one `docker run`**, from `ghcr.io/nirtuttnauer/pitwall` for amd64
  and arm64. ([#9])
- **The browser version matches the desktop app**: notifications, the tab title and favicon
  badge in place of the window title and Dock badge, a demo mode, and installing it as an app. ([#2])
- README translations in 17 languages with a language switcher ([#4]), a demo loop at the top
  of the README ([#11]) and a link to the Pitwall page on tutn.io ([#14]).
- SECURITY.md, with how to report a vulnerability privately. ([#1])

### Changed

- Today's new screens polished: the author filter drops kinds with no jobs and the sum on
  Everyone; the Now screen's node headings no longer repeat the sidebar's meters (they warn
  only when a reading runs hot); Replay names the day, shows the time like the rest of the app
  and gets a styled day picker; the queue shows agent and bot tags as icons so branch names
  fit; being behind a ghost run no longer reads in failure red.
- Now, Pull requests, Insights, Settings and the sidebar polished to the machine health page's
  level; the queue is remembered per screen, and the sidebar slides out on narrow windows. ([#15])
- CI runs on GitHub-hosted runners, so pull requests from forks never reach a self-hosted one. ([#3])
- CONTRIBUTING.md brought up to date with the code. ([#12])

### Fixed

- Runner cards stuck on "Starting runner…", stats left as dashes, and bay time shown as 0% with
  every bay taken. A target or GitHub request that doesn't answer is given up on, so a hung poll
  can't freeze the dashboard, even after a Mac wakes from sleep. ([#5])
- The app keeps its local network permission on macOS across builds.

## [0.2.3] - 2026-12-12

Everything since 0.2.0. The first release published on GitHub.

### Added

- **Updates over the air, after every change.** Every merge to `main` that changes Pitwall is
  now released on its own, as the next patch version, so the desktop app, `pitwall update` and
  the Docker image pick it up without rebuilding or reinstalling. The desktop app checks every
  hour instead of every 6, and installs a new version by itself the next time its window is in
  the background (Settings › About › Install updates automatically, on by default).
- **Plugin events.** A server plugin can call `api.on("action" | "config" | "repos", fn)` to
  hear, after the fact, when the page re-runs or cancels a job, saves the targets, or gives a
  repo runners. For audit logs and alerts; see `docs/extending.md`.
- **Who ran each job, in history.** Stored history records now keep the job's author (person,
  bot or AI agent, from `src/authors.js`), so per-author numbers like failure rate, compute and
  fix-push-fail loops can be counted over time, by Pitwall and by plugins. Older records have
  none and count as unknown.
- **Ghost cars.** A running job's step bar now races the fastest passing run of the same job
  (from its own branch first, then main): faint ticks mark where that run finished each step,
  a step that has lost time to it gets a red outline, and the card says how far behind or ahead
  of the best run this one is, and which step lost the most. In the desktop app and the browser
  version.
- **Spot bot and AI agent jobs.** Every job is tagged with who is behind its run: a person, a
  bot (Dependabot, Renovate…) or an AI coding agent (Claude, Copilot, Codex, Devin, Cursor,
  Jules…), found by the agent's GitHub App account, its `claude/`-style branch, or the
  co-author line it leaves in the commit (except on main, where that line means a person merged
  the agent's pull request). Bays, the queue, the Pull requests screen and the
  timeline show a small tag, and an Everyone / People / Bots / Agents filter narrows the wall;
  other jobs stay in the bays faintly, so the machine still looks as busy as it is.
  `pitwall jobs --author agent` and the MCP `jobs` tool's `author` do the same.
- **Replay.** A past day of job history played back like race footage: the bays fill and
  empty, the queue grows and drains, and the scrubber marks every failure. Play at 1 minute to
  1 hour a second (quiet hours are skipped), drag to any moment, or click a job to jump to it.
  The browser version can copy a link to the moment. `4` opens it. The demo's history is
  busier, so its days are worth replaying.
- **A summary feed for desk displays.** `/api/display` in the browser version gives a compact
  summary for small devices to poll: a lamp colour (green, amber, red) with its reason, bays,
  the queue, running and queued jobs, repos whose main is failing, and each host's
  temperature, load, memory and disk. `?format=text` sends plain ASCII lines for a character
  LCD. `PITWALL_DISPLAY_TOKEN` lets a device on your network read it, and only it.
  ([docs/display.md](docs/display.md))
- **Strategy calls: how long a push would wait and run.** `pitwall eta` predicts, before you
  push, when each job gets a runner, how long it runs and when the push is done, with a
  quick-to-slow range and the bay that frees up first. `pitwall eta --install-hook` prints it
  on every `git push`; the MCP server's `push_eta` tool lets Claude answer "should I push
  now?"; and `pitwall-tui` has a Strategy view with a push to every repo on a timeline.
- **Plugins and sources.** The browser version loads plugins named in `PITWALL_PLUGINS`:
  they add API routes and draw into slots on the page, behind the same checks as Pitwall's own
  API. The Rust core gains a `Source` trait, so other systems that run jobs on machines can
  share one wall, with GitHub Actions as the first. See [docs/extending.md](docs/extending.md).
- **Versioning and updates.** One version for every part of Pitwall, kept in step by
  `npm run bump`; tags are checked against it and release notes come from this file.
  `pitwall update` and `pitwall-tui`'s footer tell you when a newer release is out, and
  `pitwall update` installs it (checksum-verified, `pitwall-tui` beside it included). The browser
  version says when a newer release is out, in the sidebar and in Settings. This changelog.
  ([#17])
- **Releases from a label.** A `release:patch`, `release:minor` or `release:major` label on a
  pull request bumps the version in it; merging it tags, builds and publishes the release.
- **`pitwall`, a command line tool and MCP server** on the shared Rust core: `status`, `queue`,
  `jobs`, `runners`, `repos`, `prs`, `health` and `log`, with `--json`; `rerun`, `cancel` and
  adding or removing a repo's runners after asking; `pitwall mcp` for Claude and other agents,
  read-only unless started with `--allow-write`. ([#16])
- **Machine health page**, opened from the node in the sidebar: live tiles for CPU, memory,
  temperature, disk, runner pods and power, and graphs of the host over 1h to 30d ([#7]),
  then restyled after Beszel with meters, one card per graph and an Average / Peak switch ([#13]).
- **Add and remove repos' runners from the dashboard.** An Add repo button lists the repos you
  administer, gives the one you pick its own runner scale set and shows each step; removing
  asks first. In the desktop app and the browser version. ([#8])
- **`pitwall-tui`, a terminal UI**, on a new shared Rust core (`crates/core`) that the desktop
  app uses too, with release builds for Linux (x86_64 and arm64), macOS and Windows. ([#6])
- **Windows**: an installer (`.msi` and setup `.exe`) with updates, and a `pitwall-tui` build. ([#10])
- **The browser version in one `docker run`**, from `ghcr.io/nirtuttnauer/pitwall` for amd64
  and arm64. ([#9])
- **The browser version matches the desktop app**: notifications, the tab title and favicon
  badge in place of the window title and Dock badge, a demo mode, and installing it as an app. ([#2])
- README translations in 17 languages with a language switcher ([#4]), a demo loop at the top
  of the README ([#11]) and a link to the Pitwall page on tutn.io ([#14]).
- SECURITY.md, with how to report a vulnerability privately. ([#1])

### Changed

- Today's new screens polished: the author filter drops kinds with no jobs and the sum on
  Everyone; the Now screen's node headings no longer repeat the sidebar's meters (they warn
  only when a reading runs hot); Replay names the day, shows the time like the rest of the app
  and gets a styled day picker; the queue shows agent and bot tags as icons so branch names
  fit; being behind a ghost run no longer reads in failure red.
- Now, Pull requests, Insights, Settings and the sidebar polished to the machine health page's
  level; the queue is remembered per screen, and the sidebar slides out on narrow windows. ([#15])
- CI runs on GitHub-hosted runners, so pull requests from forks never reach a self-hosted one. ([#3])
- CONTRIBUTING.md brought up to date with the code. ([#12])

### Fixed

- Runner cards stuck on "Starting runner…", stats left as dashes, and bay time shown as 0% with
  every bay taken. A target or GitHub request that doesn't answer is given up on, so a hung poll
  can't freeze the dashboard, even after a Mac wakes from sleep. ([#5])
- The app keeps its local network permission on macOS across builds.

## [0.2.0] - 2026-12-01

Not tagged or published: the version the app reported before releases began.

- The desktop app (Tauri, macOS and Linux) and the browser version on one React page.
- **Now**: who holds each bay, how far along their job is and when it frees up, the queue
  with start estimates, and node vitals in the sidebar.
- **Jobs** and **Pull requests** pages, with live logs and a step-by-step log for every
  finished job, and following a pull request.
- **Insights**: health history, failure reasons and what to fix first.
- **Settings**, signed updates for the desktop app, keyboard shortcuts and a menu bar panel.

[Unreleased]: https://github.com/nirtuttnauer/pitwall/commits/main
[#1]: https://github.com/nirtuttnauer/pitwall/pull/1
[#2]: https://github.com/nirtuttnauer/pitwall/pull/2
[#3]: https://github.com/nirtuttnauer/pitwall/pull/3
[#4]: https://github.com/nirtuttnauer/pitwall/pull/4
[#5]: https://github.com/nirtuttnauer/pitwall/pull/5
[#6]: https://github.com/nirtuttnauer/pitwall/pull/6
[#7]: https://github.com/nirtuttnauer/pitwall/pull/7
[#8]: https://github.com/nirtuttnauer/pitwall/pull/8
[#9]: https://github.com/nirtuttnauer/pitwall/pull/9
[#10]: https://github.com/nirtuttnauer/pitwall/pull/10
[#11]: https://github.com/nirtuttnauer/pitwall/pull/11
[#12]: https://github.com/nirtuttnauer/pitwall/pull/12
[#13]: https://github.com/nirtuttnauer/pitwall/pull/13
[#14]: https://github.com/nirtuttnauer/pitwall/pull/14
[#15]: https://github.com/nirtuttnauer/pitwall/pull/15
[#16]: https://github.com/nirtuttnauer/pitwall/pull/16
[#17]: https://github.com/nirtuttnauer/pitwall/pull/17
