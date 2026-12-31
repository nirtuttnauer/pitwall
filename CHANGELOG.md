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

- **A Quickstart page.** [docs/quickstart.md](docs/quickstart.md) goes from install to your own
  jobs on the screen in four steps, then lists the messages Pitwall shows when something is
  wrong (starting it, ports, GitHub, clusters, Docker, Helm, GitLab) with what to do about each.
- **OIDC bearer tokens for the bundle relay.** With `PITWALL_OIDC_ISSUER` and
  `PITWALL_OIDC_AUDIENCE` set (both together), the browser version's `/api/bundle` (read and
  write) also accepts an RS256 JWT from that issuer for that audience, beside
  `PITWALL_SYNC_TOKEN` and the page's own headers. `src/oidc.js` checks the signature against
  the issuer's discovery document and JWKS (cached, with one refetch for a rotated key),
  then the issuer, audience, expiry, nbf and a 24-hour age limit; a bad token is a 401 with a
  short reason.
- **Roles for OIDC bundle writes.** A verified OIDC bearer can always read `/api/bundle`, and
  writes it only when its role claim holds a role in `PITWALL_OIDC_WRITE_ROLES` (comma-separated).
  `PITWALL_OIDC_ROLE_CLAIM` names that claim (default `roles`), and it may be an array of strings,
  a string or a space-separated string. With no write roles set, no OIDC bearer writes. A missing
  or unknown role is a 403 that says nothing about the claims, and write roles without the OIDC
  issuer and audience is a startup error. `PITWALL_SYNC_TOKEN` and the page's headers still write.
- **Team sync bundles in the browser version.** `GET /api/bundle` serves the running
  server's config, history and health as one bundle (the shape `pitwall export` writes), and
  `POST /api/bundle?config=1` merges a posted bundle with the CLI's `pitwall import` rules
  (history by id with the local record kept, health by target and time with the local sample
  kept, both pruned to their keep windows, the config only when asked) and answers with the
  same summary. History and health are written atomically, a new config reloads the poller,
  and a bad bundle is a 400 that changes nothing. The merge lives in `src/bundle.js`, and
  `test/fixtures/import-merge.json` is read by both its test and a Rust test in
  `crates/cli/src/ops.rs` so the two implementations can't drift apart.
- **GitLab project runners and jobs, a second runner source (first slice).** A target can now be
  `source: "gitlab"` with `repos` of `group/project` and an optional `host` (default
  `https://gitlab.com`, https with no path). Pitwall reads each project's runners with
  `GITLAB_TOKEN` and shows every runner as a node with one bay, and reads the projects' jobs
  into the queue and bays: pipeline and stage, ref as the title and branch, merge-request refs
  as the PR number, GitLab's status and conclusion, runner, URL and times. It is read-only,
  GitLab jobs have no steps or logs, and GitLab project paths are `group/project` (no subgroup
  projects yet).
  GitLab repos never reach GitHub's API. Works in the browser version and the Rust core
  (terminal UI and CLI), with validation in `src/config.js` and `crates/core/src/config.rs`.
  See [docs/gitlab.md](docs/gitlab.md).
- **GitLab group runners.** A GitLab target can also name a `group` (a GitLab group path,
  subgroups included) instead of or beside `repos`. Pitwall reads
  `GET /api/v4/groups/{group}/runners` with the same token and shows them as one-bay nodes,
  de-duplicated by runner id with the projects' runners. Jobs come from projects. A failing
  group keeps the projects' runners and a failing project keeps the group's; 401/403 still
  says to check `GITLAB_TOKEN`. The group is validated (1–5 path segments) in both languages,
  and Settings has a Group field.
- **GitLab instance runners.** A GitLab target can also set `instance: true` (a checkbox in
  Settings) to list every runner the instance shows its token, from `GET /api/v4/runners`,
  beside the projects' and group's runners and de-duplicated by runner id with them. At least
  one of `repos`, `group` and `instance` is needed; an instance-only target has runners and an
  empty queue (jobs stay project-only) and asks GitHub for nothing. A failing instance call is
  named `instance` in the warning and keeps the other runners; 401/403 says to check
  `GITLAB_TOKEN`, and every runner source failing is a target error. Listing instance-wide may
  need an admin token: whatever the token can see is what is shown. Validated in both
  languages, with the same endpoint in the Rust core.
- **GitLab group projects' jobs.** A GitLab target's `group` now gives jobs as well as runners:
  Pitwall lists the group's projects from `GET /api/v4/groups/{group}/projects` (subgroups
  included, archived projects left out, newest activity first) and reads each one's jobs like a
  repo's, with the same mapping, target id and label. At most 50 projects are read (the first
  API page of 100), so a huge group is bounded. A project listed both in `repos` and by the
  group is read once; a failing group-projects call is named `group ...` and keeps the other
  jobs, and a failing project keeps the rest and its last good list. A group-only target now
  has a queue; an instance-only one still doesn't. GitLab repos still never reach GitHub's API.
- **GitLab job details.** When GitLab's job answer carries them, the `commit` fills a job's
  sha (or the pipeline's sha when it has none), title and author message, and the `user`
  fills the actor and author login with its `bot` flag: a GitLab job now shows the person,
  bot or agent behind it (a `claude/...` branch still names Claude). Without them nothing
  changes: the title is the ref and the author comes from the ref alone.
- **GitLab runner queues.** After listing a target's projects', group's and instance's runners
  (each once by id), Pitwall asks at most 20 online ones what they are executing, from
  `GET /api/v4/runners/{id}/jobs?status=running&per_page=100` with the same `GITLAB_TOKEN` and
  host. Their jobs map like project jobs, with the runner's description (or `runner-<id>`) as
  the machine, `in_progress` as the status (it is running), no conclusion, and the target's
  label and id; pipeline, stage, ref, merge-request PR, commit/user details, times and URL are
  kept. They join the projects' jobs and are listed once (a project's copy first). A failing
  runner is named `runner <id>` in the warning and keeps the others, and a 401/403 says to
  check `GITLAB_TOKEN`. An instance-only target now shows its runners' jobs too, and GitLab
  repos still never reach GitHub's API.
- **GitLab lists follow their pages.** Every list Pitwall reads from GitLab (project, group
  and instance runners, projects' jobs, a group's projects and runners' jobs) now follows the
  `x-next-page` header, up to 5 pages (500 items) per list, instead of stopping at the first
  page of 100; a group still reads at most 50 projects after paging. A page that fails fails
  that source like a first-page failure: it is named in the warning, no half list is kept, and
  the other sources still update.
- **GitLab subgroup projects.** A GitLab target's `repos` may now be full project paths of 1–5
  segments, like `group/subgroup/project`: the whole path is encoded for the API
  (`group%2Fsubgroup%2Fproject`), the last segment is the short name on the dashboard, and the
  namespace before it is the owner (`group/subgroup`), so the project keeps one entry in the
  union of repos and its jobs stay under its full path. A GitHub target's repos remain exactly
  `owner/name`. Checked in both languages with the same per-segment rule as a group path.
- **The cost ledger.** `pitwall cost [--days N] [--hourly RATE]` reads stored history (the
  same `history.jsonl` as every command) over the last `N` days (default 30, 1..365) and counts
  bay-hours: each job that both started and finished holds a bay for
  `(completed - started) / 3.6e6` hours, counted in the window it finished in, per target
  (its id, or `unknown`) and per repo. Text rounds bay-hours to one decimal and lists the five
  busiest repos; `--hourly` adds the estimated cost at that price per bay-hour (no default
  price is invented). `--json` is
  `{ v, at, days, hourly, targets, repos, totalBayHours, totalCost }`, with every repo and the
  exact sums.
- **Cost and audit for agents.** The MCP server gains two read-only tools, offered without
  `--allow-write`: `cost` (`days`, 1..365, default 30, and an optional `hourly` price) returns
  the same ledger document as `pitwall cost --json`, and `audit` (`limit`, default 20, 0 for
  all) the same entries as `pitwall audit --json`, newest first. They only read stored
  history and `audit.jsonl`; a bad argument is the CLI's own error.
- **Recent changes in Settings.** The audit log (`audit.jsonl`) is now shown in the page,
  in both the browser version and the desktop app: time, source, action, target, whether it
  worked and its message, newest first, read when Settings opens (with a refresh button).
  The browser version serves it at `GET /api/audit?limit=N` (read-only, 20 by default, at
  most 200, damaged lines skipped), and the desktop app reads the same file through a
  `read_audit` command.
- **Team sync, the first slice: export and import a bundle.** `pitwall export [--out FILE]`
  writes one self-contained JSON bundle (`v`, `at`, `config`, `history`, `health`) of the local
  `config.json`, finished-job history and host health samples - never host-runner records,
  tokens or logs - and `pitwall import FILE` merges it back: history by record id (the local
  record wins, the bundle only fills its gaps), health by target and time, both pruned to the
  app's 90/30-day windows. `--config` also imports the bundle's config, validated first and
  written atomically after a `[y/N]` question (`--yes` skips it). A damaged bundle is one
  readable error and changes nothing. See `crates/cli/README.md`.
- **A dry run for import.** `pitwall import FILE --dry-run` reads, checks and merges a bundle
  exactly as a real import (history by id with gap fill and its 90-day prune, health by target
  and time with 30 days, the config's validation with `--config`) and prints the same summary
  plus `Nothing written (--dry-run).`, without writing any file or asking the config question.
  `--json` adds `dryRun`; a dry run's config is `{ "written": false, "wouldWrite": ... }`.
- **Encrypted bundles for team sync.** `pitwall export --encrypt` seals the bundle with
  [age](https://age-encryption.org) passphrase encryption (scrypt, binary format) instead of
  plain JSON, named `pitwall-export-YYYY-MM-DD.json.age` by default. The passphrase comes from
  `$PITWALL_BUNDLE_PASSPHRASE`, else a prompt, and is never printed. `pitwall import FILE`
  notices an encrypted bundle, decrypts it with the same source, and then merges it exactly
  as before (`--config` and `--dry-run` included); plain bundles are unchanged. A wrong
  passphrase or a damaged file is one readable error and changes nothing.
- **Inspect a bundle before importing it.** `pitwall bundle inspect FILE` reads a bundle
  exactly as `import` does (plain or age-encrypted, with the same validation) and prints what
  it holds instead of merging it: its version and time, the config's targets, the history
  records (count, distinct repos, oldest and newest) and the health samples (count, distinct
  targets, oldest and newest) - a few lines, or `--json` for the document
  `{ v, at, config, history, health }`. It writes nothing. With `--demo` and no file it
  inspects the demo bundle.
- **Wall layouts for the desk display.** `/api/display` takes `layout=fleet|wall|prs`:
  `fleet` is the summary it always served, `wall` is for a big screen (one line per target
  with its bays, queue, stuck runners and oldest wait, and `max` defaults to 12), and `prs`
  lists the active repos' changes (up to 6) with their latest run's state and job counts.
  Every document carries its `layout`, an unknown one is a 400, and `?format=text` draws the
  extra lines below the fleet ones. The change grouping moved to `src/changes.js`, shared
  with the page. See `docs/display.md`.
- **Export a replay.** The browser version serves a day of Replay as one self-contained HTML
  file (`GET /api/replay/export?day=<epoch ms>`, downloaded as `pitwall-replay-YYYY-MM-DD.html`).
  It carries the frames (one a minute), the summary (jobs, failures, the peak queue) and a small
  vanilla-JS viewer with play/pause, a scrubber and a speed control; no server, script or
  stylesheet is needed to open it. See `docs/replay-export.md`.
- **Predict the queue with more bays.** `pitwall predict [--add-bays N] [--target <id>]`
  replays each target's queue with `N` extra free bays (0..64) and shows the waits before and
  after: wait p50/p90, when the last job starts and the queue is done, and a line per waiting
  job with its quick-to-slow start range. `--json` is `{ v: 1, at, addBays, targets }`, also
  as the MCP `predict` tool.
- **The runner graph.** `pitwall graph` shows every runner Pitwall knows about as one tree -
  each target (up or down), its nodes, and each bay's job (repo, name, how long), starting
  runner pod or free - across ARC over SSH, plain GitHub runners and this machine.
  `--target <id>` limits it to one target, and `--json` (and the MCP `runner_graph` tool)
  returns the stable document `{ v: 1, at, targets: [...] }` that agents and plugins query.
- **A fleet plan, from one file.** `pitwall fleet plan <file>` reads a desired-state file
  (`{"targets":[{"id":"pi","repos":["acme/web"]}]}`), compares each target's repos with what
  it serves now, and shows what would be added (`+`) or removed (`-`) per target, plus the
  unchanged ones. Targets not in the file are left alone; an unknown target or a bad repo is
  an error. `--json` is the plan document (`{ v: 1, at, targets, add, remove }`), also as the
  MCP `fleet_plan` tool. Nothing is applied by `plan`.
- **Apply a fleet plan.** `pitwall fleet apply <file>` applies that plan: per target the
  removals first, then the additions, one repo at a time, each through the same checks as
  `pitwall repo add/remove` against the live state. It prints a line per change and the host's
  steps, stops at the first error (naming the target and repo), and without `--yes` only
  prints the plan. `--json` adds `applied` (each change's `target`, `op`, `repo`, `ok` and
  `message` or `error`). The demo plans but refuses to apply.
- **Agent mode: propose, don't touch.** The MCP server gains three read-only tools, offered
  without `--allow-write`: `propose_fleet_change` (a fleet file's plan plus
  `pitwall fleet apply <file> --yes`), `propose_rightsize` (one target's per-repo right-sizing
  suggestion, the exact `gha-runner-scale-set` values and the helm command) and
  `propose_runner_setup` (the checked request, its exposure reasons and the `config.sh`
  arguments for this machine as a runner, with `pitwall host-runner add ...`). Each returns
  `{ at, kind, summary, detail, applies: false, approve_with }`: they never apply anything, and
  a human approves. Right-sizing now reads CPU and memory peaks from stored history in the
  Rust core too.
- **A proposed import for agents.** The MCP server gains one more read-only tool, offered
  without `--allow-write`: `propose_import` (`file`) reads a bundle, validates and merges it
  exactly as `pitwall import FILE --dry-run` does (history by id, health by target and time,
  and the bundle's config after validation), and returns the dry-run summary as a proposal
  with `pitwall import FILE --yes`. It writes no file and never asks the config question; a
  malformed bundle is the CLI's readable error.
- **A first run with three ways in.** With nothing to watch yet, Now offers runners on a Mac, PC
  or Pi, a Kubernetes cluster with ARC (with the checks to run first), or, in the browser
  version, a look around with sample data that an Exit button ends.
- **Any machine targets say which repos they can't read, and the fix.** Settings lists each repo
  whose runners GitHub wouldn't list (no admin rights or repo scope, not found, no runner with the
  label, token turned down) with a plain fix and a command to copy, instead of showing nothing.
- **This machine as a runner, in one step.** **Settings › This machine as a runner** registers
  the computer Pitwall runs on as a self-hosted GitHub Actions runner: it downloads GitHub's
  runner for this OS and CPU, checks it against GitHub's published SHA-256, registers it with
  your repos (or an organization and runner group) using your `gh` login, and keeps it running
  (launchd on macOS, a systemd user service on Linux, a process Pitwall restarts elsewhere). It
  shows on **Now** as **This machine**, with live CPU and memory. Off until you press
  **Register**; public repos, or a group that allows them, need an explicit "I understand".
  **Remove** stops, unregisters and deletes it. The CLI has `pitwall host-runner add|remove`.
  See `docs/this-machine.md`.
- **Plain self-hosted runners, no Kubernetes.** A target can now be **Any machine**: runners
  installed straight on a Mac, Linux, Windows or Pi host, read from GitHub for the repos you
  list, with no SSH, kubectl or Actions Runner Controller. Each runner is a node with one bay,
  running jobs sit in the runner GitHub names, and offline runners show as such. Runners GitHub
  doesn't list to you (org runners, no admin rights) fall back to one node of **Bays** bays.
  Targets gain `source` (`"ssh"` or `"github"`) and `repos`; older configs read as `"ssh"`. The
  terminal UI and CLI load these targets' jobs. See `docs/plain-runners.md`.
- **Right-size runners.** Insights compares each repo's runner pod request (CPU and memory,
  read from its scale set) with what its jobs really used over the last 14 days, flags requests
  that are too big (wasted bays) or too small (contention, eviction), suggests a request with
  headroom, shows the bays the target would have, and gives the `gha-runner-scale-set` values to
  copy. The poller's state adds `runnerRequests` per target. See `docs/rightsizing.md`.
- **Prometheus metrics.** The browser version serves `/metrics` in Prometheus' text format, for
  Prometheus, VictoriaMetrics, Grafana and the OpenTelemetry Collector: bays, the queue, stuck
  runners, main failing per repo, the hosts' vitals, and counters and histograms of finished
  jobs. Local only unless `PITWALL_METRICS_TOKEN` is set; `PITWALL_METRICS_PORT` serves it alone
  on a second port. The Helm chart takes `metricsToken`. See `docs/metrics.md`.
- **A Helm chart.** `helm install pitwall oci://ghcr.io/nirtuttnauer/charts/pitwall` runs the
  browser version inside the cluster it watches, next to Actions Runner Controller. It reads the
  cluster with a read-only service account (live logs add exec in the runner namespace only),
  so no SSH or kubeconfig is needed: its target's host is `in-cluster`. Published with every
  release; see `charts/pitwall/README.md`. `PITWALL_HOSTS` lets the API answer names other than
  localhost, for an Ingress.
- **Homebrew.** `brew install nirtuttnauer/tap/pitwall` (CLI, MCP server and terminal UI) and
  `brew install --cask nirtuttnauer/tap/pitwall` (the app), updated after every release.
  `pitwall update` leaves a Homebrew copy to `brew upgrade`.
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
- **A local audit log.** Every applied change - a fleet apply, a repo added or removed, a host
  runner registered or removed, a config save, a job rerun or cancelled - is appended to
  `audit.jsonl` beside `history.jsonl` as one JSON line (`at`, `source`, `action`, `target`,
  `detail`, `ok`, `message`), from the browser version and the `pitwall` CLI (and its MCP
  server). `pitwall audit [--limit N] [--json]` reads it back, newest first; damaged lines are
  skipped, and a failed write never fails the change.

### Added

- **A shared sync token for the bundle relay.** With `PITWALL_SYNC_TOKEN` set,
  `/api/bundle` needs `Authorization: Bearer <token>`, so another Pitwall can
  export or import a bundle without being the page.

### Changed

- The Docker image now includes `kubectl` (checked against its published checksum), for the Helm
  chart. The host snapshot reads memory and swap from `/proc/meminfo` rather than `free`, so it
  also works on hosts and images without procps.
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

- **The page no longer freezes while it works out why jobs failed.** Opening the page or Insights,
  and every refresh after that, reread the host's whole month of health samples for each failed
  job. With 100 jobs a day that held the page for about half a second at a time; it now takes a
  few milliseconds and gives the same reasons. Times and dates on the Activity timeline are also
  much cheaper to draw.
- **The browser version stops downloading the job list when nothing changed.** The page asked for
  every job every two seconds; it now gets the list only when it differs from the one it has, and
  redraws only when something is new.
- **The bundle relay can't send `GITLAB_TOKEN` to a new host.** `POST /api/bundle?config=1`
  is refused when the bundle names a GitLab host the relay doesn't already use, and every
  relayed config write (or refusal) now shows in Recent changes. An `https` issuer's OIDC
  `jwks_uri` must be `https` too.
- **GitLab job times and branches when the answer leaves them out.** A job without
  `created_at` now takes its created time from `started_at` minus `queued_duration` seconds
  (the time it waited in the queue), or else from its pipeline's `created_at`, instead of
  leaving it empty; a value GitLab gives is never overridden. A job without a `ref` takes its
  pipeline's ref as its branch, or an empty branch when neither is there. The runner-queue
  jobs map the same way.
- `pitwall` and `pitwall-tui` no longer crash when their output is piped into something that
  stops reading (`| head`): a closed pipe ends the output quietly. An argument that isn't valid
  UTF-8 is a usage error (exit 2) with a readable message instead of a panic.
- Runner cards stuck on "Starting runner…", stats left as dashes, and bay time shown as 0% with
  every bay taken. A target or GitHub request that doesn't answer is given up on, so a hung poll
  can't freeze the dashboard, even after a Mac wakes from sleep. ([#5])
- An organization-level runner scale set no longer shows up as a repo named "undefined" (and no
  longer stops the page's poller); its scale set is skipped, as the terminal UI already did.
- Adding a repo no longer installs over another repo's scale set: a namespace that already serves
  a different repo, or the controller's own, is refused with a readable reason.
- The terminal UI and CLI count finished jobs, running jobs and busy bay time exactly as the page
  does (a `neutral` conclusion counts, a runner pod still picking up its job is busy).
- Host runners that exit in the background are seen as stopped and restarted; they no longer pile
  up as zombies that `status` calls running forever.
- A damaged runners.json (this machine's registered runners) is moved aside as
  runners.json.damaged-… instead of being silently overwritten by the next save.
- A kubectl warning on a successful snapshot call no longer corrupts the snapshot's JSON, and the
  JSON is printed with `printf` so a login shell's `echo` can't expand escapes inside it.
- A target name over 40 characters is refused with a message instead of silently cut
  (the core already refused it).
- Replay says when your history couldn't be read instead of "Nothing to replay yet"; an idle
  target shows its own last finished job; the demo no longer lists this machine's real runners.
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
