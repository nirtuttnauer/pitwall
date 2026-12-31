<p align="center">
  <b>English</b> ·
  <a href="README.zh-CN.md">简体中文</a> ·
  <a href="README.zh-TW.md">繁體中文</a> ·
  <a href="README.ja.md">日本語</a> ·
  <a href="README.ko.md">한국어</a> ·
  <a href="README.es.md">Español</a> ·
  <a href="README.fr.md">Français</a> ·
  <a href="README.de.md">Deutsch</a> ·
  <a href="README.pt-BR.md">Português</a> ·
  <a href="README.it.md">Italiano</a> ·
  <a href="README.ru.md">Русский</a> ·
  <a href="README.uk.md">Українська</a> ·
  <a href="README.pl.md">Polski</a> ·
  <a href="README.tr.md">Türkçe</a> ·
  <a href="README.he.md">עברית</a> ·
  <a href="README.ar.md">العربية</a> ·
  <a href="README.hi.md">हिन्दी</a> ·
  <a href="README.vi.md">Tiếng Việt</a>
</p>

<p align="center">
  <img src="assets/logo.svg" width="112" alt="Pitwall logo">
</p>

<h1 align="center">Pitwall</h1>

<p align="center">
  <b>The pit wall for your self-hosted GitHub Actions runners.</b>
</p>

<p align="center">
  See every job on your own runners as it runs: which bay it is in, which step<br>
  it is on, when it will finish, and what is waiting behind it.<br>
  Built for a Raspberry Pi, works with any cluster running Actions Runner Controller,<br>
  and with plain self-hosted runners on any machine, no Kubernetes needed.
</p>

<p align="center">
  <img src="https://img.shields.io/badge/macOS%20%C2%B7%20Linux%20%C2%B7%20Windows-desktop%20app-e38d17" alt="Desktop app for macOS, Linux and Windows">
  <img src="https://img.shields.io/badge/or-in%20your%20browser-e38d17" alt="Or in your browser">
  <img src="https://img.shields.io/badge/also-Helm%20%C2%B7%20Docker%20%C2%B7%20Homebrew-e38d17" alt="Also as a Helm chart, a Docker image and with Homebrew">
  <a href="https://github.com/nirtuttnauer/pitwall/releases/latest"><img src="https://img.shields.io/github/v/release/nirtuttnauer/pitwall?color=555&label=release" alt="Latest release"></a>
  <img src="https://img.shields.io/badge/license-Apache%202.0-555" alt="License: Apache 2.0">
</p>

<p align="center">
  <a href="https://tutn.io/projects/pitwall">Website</a> ·
  <a href="#try-it-in-a-minute">Try the demo</a> ·
  <a href="docs/quickstart.md">Quickstart</a> ·
  <a href="#install">Install</a> ·
  <a href="#what-you-get">What you get</a> ·
  <a href="#set-up">Set up</a> ·
  <a href="#run">Run</a> ·
  <a href="#troubleshooting">Troubleshooting</a>
</p>

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/demo-dark.gif">
  <img src="docs/demo-light.gif" alt="Pitwall on demo data: jobs running in their bays with step progress and time left, the queue, pull requests and insights">
</picture>

## Try it in a minute

No cluster needed. This opens the dashboard on fictional data:

```bash
git clone https://github.com/nirtuttnauer/pitwall && cd pitwall
npm install
npm run demo
```

Then open http://localhost:4377. Or, with only Docker:
`docker run --rm --init -p 127.0.0.1:4377:4377 -e PITWALL_DEMO=1 ghcr.io/nirtuttnauer/pitwall`.

## Install

Pick the one that fits. They all show the same dashboard and update themselves or with one command.

| Where | How |
| ----- | --- |
| **Your Mac, Linux or Windows desktop** | Download from [Releases](https://github.com/nirtuttnauer/pitwall/releases/latest), or `brew install --cask nirtuttnauer/tap/pitwall` |
| **Inside your cluster, next to ARC** | `helm install pitwall oci://ghcr.io/nirtuttnauer/charts/pitwall --set target.label=<runs-on label>` ([details](#in-your-cluster-with-helm)) |
| **A browser, from Docker** | `docker run … ghcr.io/nirtuttnauer/pitwall` ([details](#in-a-browser-with-docker)) |
| **A terminal, scripts and AI agents** | `brew install nirtuttnauer/tap/pitwall` for the `pitwall` CLI, its MCP server and `pitwall-tui` |

## What you get

### Now: what is running, and when it ends

Each node shows its **bays**, one per job it can run at once, sized from the node's CPU
and the runner pod's request. A busy bay shows the job, a bar of its steps drawn to their
usual length, the time left from that job's typical run, and the CPU and memory it is
using right now. Below, a 6-hour or 24-hour timeline shows what ran in each bay.

The **queue** (press `Q`) lists what is waiting, oldest first, with an estimated start for
each push. When a newer push has replaced an older one, one button cancels the outdated
runs.

### Pull requests: one row per change

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/prs-dark.jpg">
  <img src="docs/prs-light.jpg" alt="The Pull requests screen: a searchable list of changes with their state, one opened to show its runs">
</picture>

Every push and pull request with its runs and jobs, searchable and filterable by state.
From a row you can:

- **Re-run** a failed or cancelled job, or **cancel** a run, without opening GitHub.
- **Read the log** from where it went wrong. Running jobs stream theirs live from the
  runner pod. Search it, and jump between errors with `N` and `P`.
- **Follow** a pull request: it moves into the menu bar (in a browser, the tab's title) and
  you get one notification when its run ends.

### Insights: where the time goes

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/insights-dark.jpg">
  <img src="docs/insights-light.jpg" alt="The Insights screen: jobs recorded, pass rate, typical wait and run, and the failures that cost the most bay time">
</picture>

Ninety days of history, kept on your machine:

- **Fix first**: the failures that burned the most bay time, each tagged with why it
  failed when Pitwall can tell: *flaky* (passed on the same commit), *broken* (failed at
  the same step on the commit before) or *runner starved* (the host was overloaded or k3s
  restarted while it ran).
- Pass rate, wait and run time **day by day**.
- The slowest steps, the hours when jobs wait, and the CPU and memory each job uses.
- **Right-size runners**: each repo's runner request against the CPU and memory its jobs
  really used, a suggested request, how many bays that frees or how many the board
  overcounts, and the scale set's values to copy. [docs/rightsizing.md](docs/rightsizing.md)

### Replay: yesterday's CI, like race footage

Pick a day and press play, or drag the scrubber. The bays fill and empty, the queue grows and
drains, and a red mark above the scrubber flags every failure (click one to jump to it). Quiet
hours are skipped, so a whole day plays in under a minute. `Space` plays and pauses, `←` `→`
step a minute. In the browser version, **Copy link** shares the exact moment.

**Export** a day as one HTML file with `GET /api/replay/export?day=<epoch ms>`: it opens
anywhere, with no server, and plays back with a scrubber and speed control. See
[docs/replay-export.md](docs/replay-export.md).

### And around the edges

- **Menu bar**: `running · queued` at a glance, with a panel on click. Closing the window
  keeps Pitwall there.
- **Notifications** when a job you were watching finishes, and the queue length on the
  Dock badge.
- **Light and dark**, following your system or set by hand.
- **Keyboard first**. Press `?` in the app for the full list.

| Key | Does |
| --- | --- |
| `1` `2` `3` `4` | Now, Pull requests, Insights, Replay |
| `Q` | Show or hide the queue |
| `/` | Search pull requests, or the open log |
| `J` `K` | Next and previous row |
| `Enter` | Open or close the selected row |
| `L` | Open the log of the selected row's first job |
| `⌘ ,` (`Ctrl ,` off a Mac) | Settings |

## Set up

**First time?** [docs/quickstart.md](docs/quickstart.md) goes from install to your own jobs on
the screen, step by step.

**Runners without Kubernetes?** Runners installed straight on a Mac, Linux, Windows or Pi host
need no setup on the machines: add a target in **Settings**, pick **Any machine**, and list the
repos and the runners' `runs-on` label. Pitwall reads the runners and their jobs from GitHub.
Host graphs and live logs need a cluster. [docs/plain-runners.md](docs/plain-runners.md) has
the details.

**GitLab runners?** Add a target, pick **GitLab**, list your project paths (like
`group/project` or `group/subgroup/project`, up to 5 parts; or a group path,
subgroups included, or tick **Instance runners** for every runner your token can see), give the
runners' `runs-on` label, and set `GITLAB_TOKEN` in the environment. Pitwall reads the projects',
group's and instance's runners from GitLab (or your own `host`) as nodes with one bay each, the
projects' jobs into the queue and bays (the repos', and a group's projects', up to 50 projects,
newest activity first), and asks at most 20 online runners what they are running. It is
read-only.
[docs/gitlab.md](docs/gitlab.md) has the details.

**This computer as a runner?** **Settings › This machine as a runner** registers the machine
Pitwall runs on as a self-hosted runner in one step: it downloads GitHub's runner, checks its
checksum, registers it with your repos and keeps it running, and shows its CPU and memory on
**Now**. It warns before public repos could run code on it. See
[docs/this-machine.md](docs/this-machine.md).

With a cluster, it is three steps:

1. Check the [prerequisites](#before-you-start) below (runner controller, SSH, kubeconfig, `gh`).
2. [Run](#run) the desktop app or the browser version.
3. Add your cluster in **Settings**: its SSH host and your `runs-on` label.

No runners yet? [`runner-setup/`](runner-setup/) has the scripts for a k3s cluster.

### Before you start

Running Pitwall [inside the cluster with Helm](#in-your-cluster-with-helm)? Then you only need
step 1 and a GitHub token: it reads the cluster directly, with no SSH or kubeconfig.
Everywhere else, on each cluster you want to watch:

1. **Actions Runner Controller** with at least one runner scale set
   ([GitHub's guide](https://docs.github.com/en/actions/hosting-your-own-runners/managing-self-hosted-runners-with-actions-runner-controller/quickstart-for-actions-runner-controller)).
   Pitwall reads which repos the scale sets serve, so there's nothing to list by hand.
2. **SSH without a password prompt** from your Mac to the cluster's control-plane host,
   using a key (Pitwall connects with `BatchMode`, so it can't answer prompts). Check with
   `ssh -o BatchMode=yes my-pi kubectl get nodes`.
3. **A kubeconfig that SSH user can read.** Pitwall uses `$KUBECONFIG`, else `~/.kube/config`,
   else k3s's `/etc/rancher/k3s/k3s.yaml`. k3s makes that file root-only, so copy it:

   ```bash
   mkdir -p ~/.kube && sudo cp /etc/rancher/k3s/k3s.yaml ~/.kube/config && sudo chown $USER ~/.kube/config && chmod 600 ~/.kube/config
   ```

   Watching only reads (`kubectl get`), so a read-only kubeconfig covers it. Live logs need
   `exec` in the runner namespace, and adding or removing a repo needs write access.
4. *(Optional)* **metrics-server** for live CPU and memory per node. k3s includes it.

On your Mac: Node 22+ and the [GitHub CLI](https://cli.github.com) logged in
(`gh auth login`) with access to the repos' Actions.

### Targets

A target is one cluster, reached over SSH. Add, edit and switch targets off in
**Settings** (the gear, or `⌘,`):

| Field         | Meaning                                                                 |
| ------------- | ----------------------------------------------------------------------- |
| Name          | What the dashboard calls it                                             |
| SSH hosts     | Aliases from `~/.ssh/config` or host names, tried in order (say, LAN first, then Tailscale). Use the control-plane host |
| Runner label  | The `runs-on` label your workflows use for these runners                |
| Bays per node | Leave on auto, or set a fixed number                                    |

More machines in the same cluster show up on their own as more nodes. A separate
cluster is another target.

The desktop app keeps targets in `~/Library/Application Support/dev.pitwall.desktop/config.json`
(`%APPDATA%\dev.pitwall.desktop\config.json` on Windows, `~/.config/dev.pitwall.desktop/config.json` on Linux);
the browser version in `config.json` next to `server.js` (git-ignored). History is kept
beside it as `history.jsonl`.

## Run

**Desktop app, from source (macOS, Linux or Windows).** Needs Node 22+ and [Rust](https://rustup.rs).

```bash
npm install
npm run dev      # run it
npm run build    # make Pitwall.app in src-tauri/target/release/bundle/macos
```

**On Windows.** Releases have an installer (`.msi` or setup `.exe`). It isn't code-signed,
so SmartScreen may say it protected your PC: choose **More info**, then **Run anyway**.
Pitwall uses the OpenSSH client that ships with Windows 10 and 11 and your keys in
`%USERPROFILE%\.ssh`, plus the [GitHub CLI](https://cli.github.com) as on a Mac.

**Desktop app, downloaded.** Builds are published on
[Releases](https://github.com/nirtuttnauer/pitwall/releases). Every change is released, and the
app updates itself from there over the air: by itself when its window is in the background, or
with a click (Settings › About). The macOS build isn't notarized by Apple, so macOS blocks it
the first time:

- **macOS 15 (Sequoia) or later:** try to open the app once, then go to **System Settings ›
  Privacy & Security**, scroll down and choose **Open Anyway**.
- **macOS 14 or earlier:** right-click the app and choose **Open**.
- **Any version, in a terminal:** `xattr -dr com.apple.quarantine /Applications/Pitwall.app`.

<a id="in-a-browser-with-docker"></a>
**In a browser, with Docker.** One command, nothing to install but Docker. It uses your
SSH keys and your GitHub CLI login, and keeps targets and history in a `pitwall` volume:

```bash
docker run -d --init --name pitwall --restart unless-stopped -p 127.0.0.1:4377:4377 \
  -v pitwall:/data -v ~/.ssh:/ssh:ro -e GH_TOKEN="$(gh auth token)" \
  ghcr.io/nirtuttnauer/pitwall
```

Then open http://localhost:4377 and add a target in Settings. To try it on fictional data
first: `docker run --rm --init -p 127.0.0.1:4377:4377 -e PITWALL_DEMO=1 ghcr.io/nirtuttnauer/pitwall`.

- The image runs on Intel and ARM (a Mac, a PC or the Pi itself). To update, run
  `docker pull ghcr.io/nirtuttnauer/pitwall`, then remove and re-run the container.
- `~/.ssh` is mounted read-only and copied inside, so ssh accepts it. Hosts in your
  `~/.ssh/config` must be reachable from the container: an IP address or a DNS name works,
  a `.local` name may not.
- Keep the port as `4377:4377`: the dashboard only answers its own address.
- The token is stored with the container. `gh auth token` gives the one your GitHub CLI
  already uses.

<a id="in-your-cluster-with-helm"></a>
**In your cluster, with Helm.** Pitwall runs as one pod beside Actions Runner Controller and
reads the cluster through the Kubernetes API with a read-only service account, so there is no
SSH and no kubeconfig to copy:

```bash
helm install pitwall oci://ghcr.io/nirtuttnauer/charts/pitwall \
  --namespace pitwall --create-namespace \
  --set target.label=arc-runner-set --set github.token="$(gh auth token)"
kubectl port-forward -n pitwall svc/pitwall 4377:4377
```

Then open http://localhost:4377. `target.label` is your runners' `runs-on` label (with ARC,
the scale set's name), and `--set demo=true` shows fictional data instead.
[charts/pitwall/README.md](charts/pitwall/README.md) lists the values, the exact permissions it
asks for (live logs need exec in the runner namespace only, and can be turned off) and how to
put it behind an Ingress. In the browser version's Settings, the SSH host `in-cluster` means
"the cluster this pod runs in".

**In a browser, from source.** `npm install` once, then:

```bash
npm start
```

Then open http://localhost:4377 and add a target in Settings.

The browser version does what the app does, with the browser standing in for the desktop:
the tab's title and icon show what is running and queued, notifications come from the
browser once you allow them in Settings (while the tab is open), and Chrome or Edge can
install it as an app of its own from the install icon in the address bar.

**In a terminal.** `pitwall-tui` shows the bays, the queue, recent jobs and repos in any
terminal, so it works over SSH and on the Pi itself. It runs on the same Rust core as the
desktop app (`crates/core`) and reads the same `config.json`. Needs [Rust](https://rustup.rs):

```bash
cargo install --path crates/tui     # or download a build from Releases (linux-arm64 for a Pi)
pitwall-tui --demo                  # try it with fictional data
pitwall-tui                         # your targets, from the desktop app's config
```

`pitwall-tui --print` draws the dashboard once as plain text (for scripts or a quick look),
and `--help` lists the rest. [crates/tui/README.md](crates/tui/README.md) has the details.

**From scripts and agents.** `pitwall` answers the same questions as a command line tool,
and runs as an [MCP](https://modelcontextprotocol.io) server so Claude (or any MCP client) can
ask what is queued, why a PR is red, how hot the Pi is, or whether now is a good time to push. Same Rust core, same `config.json`:

```bash
brew install nirtuttnauer/tap/pitwall   # pitwall and pitwall-tui (Apple silicon, Linux)
cargo install --path crates/cli     # or from source, or download a build from Releases
pitwall status                      # targets, bays, the queue and the last six hours
pitwall jobs --status failed        # recent failures, with job and run ids
pitwall log 123456 --lines 50       # the end of a job's log, live while it runs
pitwall eta                         # how long a push from this clone would wait and run
pitwall rerun 123456                # asks first; --yes for scripts
pitwall update                      # install the latest release (pitwall-tui beside it too)
claude mcp add pitwall -- pitwall mcp
```

Every command takes `--json`, and `--demo` for fictional data. The MCP server is read-only
unless started with `pitwall mcp --allow-write`, which adds rerun, cancel and adding or
removing a repo's runners as tools your client asks about before each call.
[crates/cli/README.md](crates/cli/README.md) lists the commands and tools, and how to add it
to Claude Desktop.

**On a desk display.** The browser version serves `/api/display`, a small summary any
e-ink panel, LED strip, character LCD or smart lamp can poll: one lamp colour with its reason,
bays, the queue, what is running and the host's temperature. `?format=text` gives the same as
plain lines for a 20x4 LCD. It answers this machine only, unless you set
`PITWALL_DISPLAY_TOKEN`; then a device on your network can read that one route (and no other)
with the token. [docs/display.md](docs/display.md) has the format and a MicroPython example.

**In Prometheus and Grafana.** The browser version also serves `/metrics` in Prometheus' text
format: bays, the queue and how long it has waited, stuck runners, whether main is failing per
repo, the hosts' temperature and load, and counters and histograms of finished jobs, their run
times and waits. Scrape it with Prometheus, VictoriaMetrics or the OpenTelemetry Collector and
alert on it with Alertmanager. It answers this machine only, unless you set
`PITWALL_METRICS_TOKEN`. [docs/metrics.md](docs/metrics.md) lists the metrics, with example
alert rules.

**Recent changes.** Every change Pitwall applies is kept in `audit.jsonl` beside
`config.json`, and Settings lists the latest under Recent changes. The browser version
serves them at `GET /api/audit?limit=N`: newest first, damaged lines skipped, `N` 20 by
default and at most 200. It is read-only and answers this machine only, like the rest of
the API.

**Team sync bundles.** The browser version serves the same bundle `pitwall export` writes
(and one Pitwall can be another's relay - see [docs/relay.md](docs/relay.md) for Docker and Helm):
`GET /api/bundle` is `{ v, at, config, history, health }` from the running server's data.
`POST /api/bundle?config=1` (this page only, like every write) merges a posted bundle with
`pitwall import`'s rules: history by id (the local record wins, the bundle only fills its
gaps), health by `(target, t)` (the local sample wins), both pruned to 90 and 30 days, and
the config only when `?config=1` is given. History and health are written atomically, a new
config reloads the poller, and the answer is the CLI's summary
`{ history: { added, present }, health: { added, present }, config: { written } }`.
A bad bundle is a 400 with the reason and changes nothing.

When `PITWALL_SYNC_TOKEN` is set, `/api/bundle` (read and write) needs it as
`Authorization: Bearer <token>`, so another Pitwall instance can relay a bundle without being
this page. Unset, the rules above apply unchanged.

When `PITWALL_OIDC_ISSUER` and `PITWALL_OIDC_AUDIENCE` are set (both together),
`/api/bundle` also accepts `Authorization: Bearer <JWT>`: an RS256 token from that issuer,
made for that audience, whose signature matches a key in the issuer's JWKS. The discovery
document and keys are cached, a rotated key is fetched once more, and expired, not-yet-valid
or over-a-day-old tokens are refused. A bad token is a 401 with a short reason, and the
page's own headers and `PITWALL_SYNC_TOKEN` still work as before.

A verified OIDC bearer may always read the bundle, but it writes it only with a role
`PITWALL_OIDC_WRITE_ROLES` names: a comma-separated list of roles, read from the claim
`PITWALL_OIDC_ROLE_CLAIM` names (default `roles`; an array of strings, one string, or a
space-separated string, as IdPs send them). With no write roles set, no OIDC bearer writes.
A token with no role claim or no allowed role gets a 403 that says nothing about its claims.
Setting `PITWALL_OIDC_WRITE_ROLES` without the issuer and audience is a startup error.

**One history for both.** The browser version and the desktop app each keep their own
history unless told otherwise. To share the app's files, start the server with
`PITWALL_DATA="$HOME/Library/Application Support/dev.pitwall.desktop" npm start`.
Run only one of the two at a time against the same folder.

## Troubleshooting

The dashboard shows each target's error under its name. Common ones:

| Error | Fix |
| ----- | --- |
| `Permission denied (publickey)` or `Host key verification failed` | Run `ssh my-pi` once by hand to accept the host key and check your key is loaded (`ssh-add -l`). |
| `… can't read /etc/rancher/k3s/k3s.yaml` | Copy the kubeconfig to `~/.kube/config` (step 3 above). |
| `No route to host` in the app, while `ssh` works in Terminal | macOS is blocking the app from the local network. Turn Pitwall on in System Settings › Privacy & Security › Local Network. |
| `No runner scale sets … is Actions Runner Controller installed?` | Install ARC and a scale set, or point the target at the right cluster. |
| A target works but shows no jobs | The runner label must match your workflows' `runs-on`, and `gh` needs access to those repos. |
| No CPU or memory on nodes | metrics-server isn't running; everything else still works. |

[More problems and fixes](docs/quickstart.md#troubleshooting): starting it, ports, GitHub logins
and limits, Docker, Helm and GitLab.

## Working on Pitwall

```bash
npm test          # lint, type-check, build the page, then the JavaScript and Rust tests
cargo test --manifest-path crates/Cargo.toml   # the shared core, the terminal UI and the CLI
npm run lint      # formatting, import order and lint rules (Biome), without changing anything
npm run format    # the same, fixing what it can
```

CI runs `npm test` on every push and pull request, on GitHub-hosted runners; the macOS build runs when started by hand. One commit reformatted every file; to keep `git blame`
pointing at the change that wrote each line, tell git to skip it:

```bash
git config blame.ignoreRevsFile .git-blame-ignore-revs
```

[CONTRIBUTING.md](CONTRIBUTING.md) has the ground rules and how to release. Contributors sign the
[Contributor License Agreement](CLA.md) once, with one comment on their first pull request.

<details>
<summary><b>Where everything lives</b></summary>

<br>

- `src/` — the logic, in plain JavaScript with tests: `poller.js` (shared by both versions),
  `model.js` (bays, ETAs, timeline, metrics), `insights.js`, `history.js` (stored history),
  `health.js` (the hosts' vitals over time), `reasons.js` (why a job failed), `whatif.js`,
  `replay.js` (a past day laid out for playback),
  `actions.js`, `log.js`, `livelog.js`, `config.js` (target format and validation), `format.js`
- `src/ui/` — the interface (Now, Pull requests, Insights, Replay and Settings screens), in React
  and TypeScript with shadcn/ui components (`src/components/ui/`) and Tailwind. `app.tsx`
  is the shell, each screen part has its own file, and `panel.tsx` is the menu bar panel.
  `store.ts` is the state and everything that changes it, with its parts in `store/`
  (`state`, `source`, `view`, `actions`, `chrome`, `notify`, `updates`); `logic.ts` is the
  typed doorway to `src/*.js`, and `tauri.ts` the typed bridge to the Rust side. Vite
  builds it into `dist/`
- `pi-snapshot.sh` — what runs on a target over SSH; used by both versions
- `pi-livelog.sh` — reads a running job's log from its runner pod, for live logs
- `pi-repo.sh` — gives a repo runners on a target, or takes them away, from the dashboard
- `src/demo.js` — the fictional data behind `npm run demo` (and `PITWALL_DEMO=1` for the app)
- `runner-setup/` — scripts for the runner side: Actions Runner Controller on k3s
- `.github/workflows/` — `ci.yml` (tests on every push and pull request, and a macOS build on request) and `release.yml`
  (builds and publishes a release; a `release:patch/minor/major` label on a pull request starts it through
  `release-label.yml` and `tag-release.yml`; [CHANGELOG.md](CHANGELOG.md) has what changed in each), and `cla.yml`
  (asks contributors to sign the [CLA](CLA.md))
- `assets/logo.svg` — the logo source; the app icons and `src/icon.png` are exported from it
- `src-tauri/` — the desktop app. Rust exposes only narrow commands and re-checks every
  host and name before running `ssh` (through `crates/core`); the page calls GitHub directly. `src/main.rs` is the
  wiring, and the commands are grouped by file: `ssh.rs` (`pi_snapshot`, `live_log`),
  `github.rs` (`gh_token`, `job_log`), `config.rs` (`load_config`, `save_config`),
  `records.rs` (`log_load`, `log_append`, `log_save`), `tray.rs` (`update_tray`,
  `open_main`, the menu bar panel) and `updates.rs` (`check_update`, `install_update`)
- `crates/` — the shared Rust core, the terminal UI and the CLI. `core/` holds SSH (`ssh.rs`),
  `gh` (`gh.rs`) and the target format (`config.rs`) used by the desktop app, plus, behind
  its `poll` feature, a Rust port of the poller, model and demo data for the terminal UI.
  `tui/` is `pitwall-tui`, a ratatui frontend on that core; `cli/` is `pitwall`, the
  command line tool and MCP server
- `charts/pitwall/` — the Helm chart: the browser version as a pod, with read-only RBAC.
  Published to `oci://ghcr.io/nirtuttnauer/charts/pitwall` with each release (`chart.yml`)
- `packaging/homebrew/` — how the Homebrew tap is kept up to date: `scripts/homebrew.js`
  writes the formula and cask for each release (`homebrew.yml`)
- `server.js` — the browser version: runs the same poller, serves `dist/`, and saves
  targets and runs actions through `/api/config` and `/api/action` (accepted only from
  this page)

</details>

## Pitwall Pro (coming soon)

Pitwall stays free and open source under Apache 2.0, and everything in this repository
stays in it. Pro will be a separate paid layer for teams, built on top of Pitwall:
alerts to Slack or Discord, flaky-job and slow-step reports, runner cost per team, and
policies for AI agents' CI runs. It isn't out yet; the
[website](https://tutn.io/projects/pitwall) has the full list.

## License

Apache License 2.0. See [LICENSE](LICENSE) and [NOTICE](NOTICE). Pitwall Pro is a
separate product with its own license; it isn't part of this repository.
Contributions are accepted under the [Contributor License Agreement](CLA.md), which also lets
them be used in Pitwall Pro.
