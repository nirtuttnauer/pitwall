# pitwall

Pitwall for scripts and agents: your self-hosted GitHub Actions runners from the command line,
and as an [MCP](https://modelcontextprotocol.io) server so Claude, or any MCP client, can ask
what is queued, which PR is red and why, or how the Pi is doing.

It runs on the same Rust core as the desktop app and [`pitwall-tui`](../tui): the same SSH
calls, `pi-snapshot.sh`, `gh` login, `config.json` and checks. It doesn't need the desktop app
or the browser version running, so it works on the Pi itself too.

## Install

```bash
cargo install --path crates/cli          # from a checkout
```

Or download `pitwall-linux-arm64.tar.gz` (Raspberry Pi), `-linux-x86_64`, `-macos-arm64` or
`-windows-x86_64` from [Releases](https://github.com/nirtuttnauer/pitwall/releases) and put the
binary on your `PATH`. Like the app, it needs `ssh` access to your targets and a signed-in
[GitHub CLI](https://cli.github.com) (`gh auth login`).

## Commands

| Command | Shows or does |
| ------- | ------------- |
| `pitwall status` | Each target (up or down, nodes, bays busy/total, queue), GitHub, repos whose latest job failed, the last six hours |
| `pitwall queue` | Waiting jobs, oldest first, with when each should start |
| `pitwall jobs [--status S] [--repo R] [--author A] [--limit N]` | Recent jobs, running and queued first. `S` is `all`, `active`, `running`, `queued`, `failed`, `passed` or `cancelled`; `A` is `all`, `human`, `bot` or `agent` (AI coding agents). Each job says who is behind it |
| `pitwall runners` | Each node's CPU and memory, and its bays: which repo and job, for how long, and how long that job usually takes |
| `pitwall graph [--target <id>]` | Every runner as one tree: each target (up or down), its nodes, and each bay's job (repo, name, for how long), starting runner pod or free. `--json` is the stable document (`v`, `at`, `targets`) agents query |
| `pitwall predict [--add-bays N] [--target <id>]` | Each target's queue now, and replayed with `N` more free bays (0..64, default 0): wait p50/p90, when the last job starts and the queue is done, and each waiting job's start range. `--json` is the document (`v`, `at`, `addBays`, `targets`) |
| `pitwall fleet plan <file>` | Compare a desired-state file (`{"targets":[{"id":"pi","repos":["acme/web"]}]}`) with what each target serves now: the repos to add (`+`) and remove (`-`), and the unchanged ones. Nothing is changed; `--json` is the plan document |
| `pitwall fleet apply <file>` | Apply that plan: per target the removals first, then the additions, one repo at a time, each checked like `repo add`/`repo remove`. Without `--yes` it only prints the plan; `--json` adds each change's result (`applied`) |
| `pitwall repos` | The repos with runners: pass rate, typical wait and run time, latest job |
| `pitwall prs` | Pull requests' runs: passing, failing or running, with the failed jobs and steps |
| `pitwall health` | The hosts' load, temperature, memory, uptime and Pi throttling; each node's use |
| `pitwall audit [--limit N]` | The local audit log (`audit.jsonl` beside `config.json`): every applied change from the CLI, the MCP server and the browser version, newest first. `N` defaults to 20 (`0` for all); `--json` is the entries |
| `pitwall cost [--days N] [--hourly RATE]` | Bay-hours and jobs over the last `N` days of stored history (default 30, 1..365), per target and per repo, busiest first. Text rounds bay-hours to one decimal and lists the five busiest repos; `--json` has every repo and the exact sums. `--hourly` also estimates the cost at that price per bay-hour |
| `pitwall export [--out FILE] [--encrypt]` | One JSON bundle of the local data: `config.json`, `history.jsonl` and `health.jsonl`. `--out` picks the file (default `pitwall-export-YYYY-MM-DD.json` here, `-` for stdout) and `--json` prints it instead. `--encrypt` seals it with a passphrase instead: age's binary format, `.json.age` by default |
| `pitwall import FILE [--config] [--dry-run]` | Merge a bundle back: history by id, health by target and time, pruned to the usual windows. An encrypted bundle is decrypted first, with the same passphrase source. `--config` also imports the bundle's config (validated, then asks; `--yes` to skip). `--dry-run` does all of it read-only: no question, no write |
| `pitwall bundle inspect FILE` | What a bundle holds, without importing it: version and time, the config's targets, history records (count, distinct repos, oldest and newest), health samples (count, distinct targets, oldest and newest). An encrypted bundle is decrypted the same way as `import`. `--json` is the summary document; nothing is written |
| `pitwall log <job-id> [--lines N]` | The end of a job's log: live from the runner pod while it runs, from GitHub after |
| `pitwall eta [owner/name] [--event E] [--brief]` | If you pushed now: when each job would get a runner, how long it runs, and when the push is done, with a quick-to-slow range. The repo defaults to the clone you're in |
| `pitwall eta --install-hook` | Add a git pre-push hook to this clone that prints that estimate on every push (it never blocks one) |
| `pitwall rerun <job-id>` | Rerun a finished job |
| `pitwall rerun-failed <run-id>` | Rerun a finished run's failed jobs |
| `pitwall cancel <run-id>` | Cancel a queued or running run |
| `pitwall repo add <owner/name> [--target T]` | Give a repo runners on a target (like the dashboard's Add repo) |
| `pitwall repo remove <owner/name> [--target T]` | Take a repo's runners away |
| `pitwall host-runner [status\|add\|remove]` | This machine as a self-hosted runner: what is registered here, or register/remove one (like Settings › This machine as a runner) |
| `pitwall update [--check]` | Update `pitwall` (and `pitwall-tui` beside it) from the latest release, or only say whether one is out |
| `pitwall version` | Print the version |
| `pitwall mcp [--allow-write]` | Run as an MCP server on stdio |

Every command takes `--json` (the same objects the MCP tools return) and `--demo` (fictional
data, nothing to set up). The ones that change something check it against what is there now,
then ask `… ? [y/N]`; pass `--yes` to skip the question, which scripts must do since there is
no terminal to ask at. Exit status is 0 on success, 1 when something failed or was refused,
2 for an unknown option.

```console
$ pitwall --demo status
3 running · 3 queued · 9 bays
  garage  pi-k3s  up · 2/2 nodes ready · 3/9 bays busy · 3 queued

Last 6 hours: 28 jobs, 5 failed, 77% passed · wait p50 2m 48s (p90 3m 52s) · run p50 9m 34s · bays busy 7%
```

### How `fleet plan` reads a file

A fleet file is the desired state, one entry per target:

```json
{ "targets": [ { "id": "pi", "repos": ["acme/web", "acme/api"] } ] }
```

`id` is a target's id or name, and `repos` is owner/name. Each target's served repos come
from the last poll (the same ones `repos` lists), so the plan is what would be added and
removed if this were applied. Targets not in the file are left alone, and an unknown target
is an error listing the known ones. Nothing is applied; `--json` is
`{ v, at, targets, add, remove }`.

`fleet apply` applies that plan: for each target, the removals first, then the additions (so
bays are freed before they are allocated), one repo at a time, each through the same checks
as `repo add`/`repo remove` against the live state, then the same host change over SSH. It
prints a line per change and the steps the host reports, and stops at the first error (with
the target and repo) with exit status 1. Without `--yes` it applies nothing: it prints the
plan and stops. `--json` is the plan document plus `applied`, one
`{ target, op, repo, ok, message | error }` per change (empty for a dry run). The demo plans
but refuses to apply.

### The cost ledger

`pitwall cost` reads the same stored history as every command (`history.jsonl` beside
`config.json`, or `--history`) and counts bay-hours: a job that both started and finished
held a bay for `(completed - started) / 3.6e6` hours, counted in the window it finished in
and attributed to its target (its id, or `unknown` when the record doesn't say) and its repo.
`--days N` picks the window (default 30, 1..365). Text rounds bay-hours to one decimal and
shows at most the five busiest repos; `--json` keeps every repo and the exact sums:

```json
{ "v": 1, "at": "2026-12-18T02:41:00Z", "days": 30, "hourly": null,
  "targets": [{ "id": "pi", "name": "Pi", "bayHours": 24.1, "jobs": 271 }],
  "repos": [{ "repo": "acme/webshop", "bayHours": 12.4, "jobs": 120 }],
  "totalBayHours": 38.6, "totalCost": null }
```

`--hourly RATE` (a non-negative number) fills `hourly` and `totalCost` and adds
`Estimated cost at RATE/hour` to the text. There is no default price: without it nothing is
estimated.

### Team sync: export and import

`pitwall export` writes one self-contained JSON bundle of the local data:

```json
{ "v": 1, "at": 1796763923000, "config": { "targets": [] }, "history": [], "health": [] }
```

`config` is the resolved `config.json` (or `null` when there isn't one), `history` is
`history.jsonl` and `health` is `health.jsonl`, read from the same paths every command uses:
`--config`/`$PITWALL_CONFIG`/... for the config, `history.jsonl` beside it (or `--history`), and
`health.jsonl` beside it. **Only those three:** host-runner records, tokens and job logs are
never in a bundle. `--out FILE` picks where it goes (default `pitwall-export-YYYY-MM-DD.json`,
the UTC date, in this folder; `-` for stdout), and `--json` prints it instead of writing a file.

`--encrypt` seals an export with a passphrase instead: the file is
[age](https://age-encryption.org)'s binary format (passphrase mode, scrypt), so it isn't JSON,
and its default name says so: `pitwall-export-YYYY-MM-DD.json.age`. The passphrase comes from
`$PITWALL_BUNDLE_PASSPHRASE` when set, else from a prompt (a plain read: there is no
hidden-input helper here); with neither a terminal nor the variable, `--encrypt` is a readable
error. It is never printed. `--json` can't print an encrypted bundle; `--out -` writes its
bytes to stdout, so it can be piped.

`pitwall import FILE` merges a bundle back and prints what it did. An encrypted bundle is
decrypted first (age's header gives it away), with the same passphrase source; a wrong
passphrase or a damaged encrypted file is one readable error, and nothing is written:

- **History** merges by record `id`. A record that is already there is kept as it is, and the
  bundle's copy only fills in fields it doesn't have (a gap, never an overwrite). The merged
  list is then pruned to the same 90 days as the app: a record whose `completed` (else
  `created`) time is older is dropped.
- **Health** merges by `(target, t)`, de-duplicated: the local sample is kept when both have
  one. It is pruned to the app's 30 days.
- **Config** is imported only with `--config`: it is checked with the app's own validation,
  then `pitwall` asks before writing `config.json` (atomically); `--yes` skips the question.
  Without `--config` the config is untouched. A bare `--config` means "import it too";
  `--config <file>` still names the config file to write.

A damaged bundle - bad JSON, another version, a history or health entry that isn't one, a
history record without an id, a config that doesn't validate - is one readable error, and
nothing is written. Writes are atomic (a temporary file, then a rename), and nothing is written
until the whole bundle has been checked (and, for the config, agreed to).

`--dry-run` does everything except write: it reads and checks the bundle, computes the same
merged and pruned history and health (and validates the config with `--config`), and prints the
same summary plus `Nothing written (--dry-run).`. No file changes, and `--config` asks nothing.
`--json` adds `dryRun` (`true`, or `false` for a real import); a dry run's config is
`{ "written": false, "wouldWrite": ... }`, and its text line says the config "would be written
(--dry-run)" when it would be imported.

`pitwall bundle inspect FILE` reads a bundle exactly as `import` does - plain, or encrypted and
decrypted with the same passphrase source - and prints what it holds instead of merging it:
its version and time, the config's targets (`none` when there is no config), the history
records (count, distinct repos, the oldest and newest `completed`-or-`created` time) and the
health samples (count, distinct targets, the oldest and newest `t`):

```console
$ pitwall bundle inspect pitwall-export-2026-12-18.json
pitwall-export-2026-12-18.json (v1, 2026-12-18 02:41)
Config: 2 targets (pi "Pi", mini "Mac mini")
History: 412 records, 3 repos, 2026-10-01 .. 2026-12-18
Health: 1,204 samples, 1 target, 2026-12-11 .. 2026-12-18
```

Nothing is written, and a damaged bundle is the import's one readable error. `--json` is
`{ v, at, config, history, health }`: `config` is `{ "targets": [{ "id", "name" }] }` or `null`,
each of `history` and `health` has `count` and `oldest`/`newest` ISO times (plus `repos` or
`targets`), and `at` is the bundle's time. With `--demo` and no file, it inspects the demo
bundle.

### How `eta` predicts a push

The jobs a push starts come from the repo's latest runs: for each workflow, the jobs of its
newest finished run for that event (`push` by default; `--event pull_request` for a PR update). Then it
plays the target forward like the dashboard's queue does: each busy bay frees up when its job
should finish, the jobs already waiting take the first free bays, and the push's jobs take the
next ones. Run times come from each job's past runs (from `history.jsonl` and what GitHub still
lists), at the 25th, 50th and 75th percentile for the quick, typical and slow cases.

```console
$ pitwall --demo eta webshop
A push to acme/webshop starts now and runs about 15m, so it's done in about 15m (13m–18m).

JOB                       STARTS  RUNS            DONE            BASED ON
Browser tests (Chromium)  now     ~15m (13m–18m)  ~15m (13m–18m)  this job's past runs (68 runs)
Unit tests                now     ~6m             ~6m             this job's past runs (60 runs)

3 of 9 bays busy · 3 jobs waiting ahead · job list from the push run CI #10675 on main
```

`--json` adds a `verdict` (`clear`: every job starts within a minute, `busy`: under ten
minutes, `backed_up`: longer) for scripts. The hook polls your targets once per push, so it
adds a few seconds to `git push`; it prints nothing if Pitwall has nothing to go on.

## MCP server

`pitwall mcp` speaks MCP over stdio. It polls in the background like the app does, so answers
are quick and current, and after a change it waits for a fresh look before answering again.

**Claude Code**

```bash
claude mcp add pitwall -- pitwall mcp                   # read-only
claude mcp add pitwall -- pitwall mcp --allow-write     # also rerun, cancel, add and remove repos
claude mcp add pitwall-demo -- pitwall --demo mcp       # try it on fictional data
```

**Claude Desktop** (Settings › Developer › Edit Config), or any client that takes the same
shape:

```json
{
  "mcpServers": {
    "pitwall": { "command": "/path/to/pitwall", "args": ["mcp"] }
  }
}
```

Apps started from the Dock get a short `PATH`: give the full path to `pitwall`, and if your
config isn't the desktop app's, add `"env": { "PITWALL_CONFIG": "/path/to/config.json" }`.

| Tool | Changes something | Does |
| ---- | :---------------: | ---- |
| `status` | | Everything at a glance |
| `queue` | | Waiting jobs with start estimates |
| `jobs` | | Recent jobs; filter by `status`, `repo`, `limit` |
| `runners` | | Nodes and their bays |
| `runner_graph` | | Every runner as one stable document (`v`, `at`, `targets`), or one target's (`target`) |
| `predict` | | The queue now and with more bays: waits, last start and finish, each job's start range (`add_bays`, `target`) |
| `fleet_plan` | | A fleet file's plan: per target, the repos to add and remove, and the unchanged ones (`file`) |
| `propose_fleet_change` | | That plan as a proposal to approve (`file`); changes nothing |
| `propose_rightsize` | | A target's per-repo right-sizing suggestion and its `gha-runner-scale-set` values (`target`); changes nothing |
| `propose_runner_setup` | | The checked request and config.sh arguments to make this machine a runner (`repos` or `org`); registers nothing |
| `propose_import` | | A bundle's dry-run import as a proposal to approve (`file`); writes nothing |
| `repos` | | Repos with runners and how they're doing |
| `pull_requests` | | PRs' runs, with failing jobs and steps |
| `machine_health` | | The hosts' vitals and nodes' use |
| `audit` | | Applied changes, newest first (`limit`, default 20, 0 for all) |
| `cost` | | Bay-hours and jobs per target and repo from history (`days`, `hourly`) |
| `job_log` | | The end of a job's log (`job_id`, `lines`) |
| `push_eta` | | If you pushed now: wait, run and done times for each job (`repo`, `event`) |
| `rerun_job` | yes | Rerun a finished job (`job_id`) |
| `rerun_failed_jobs` | yes | Rerun a run's failed jobs (`run_id`) |
| `cancel_run` | yes | Cancel a run (`run_id`) |
| `add_repo` | yes | Give a repo runners (`repo`, `target`) |
| `remove_repo` | yes | Take a repo's runners away (`repo`, `target`) |

The five that change something are only offered with `--allow-write`, and are marked
destructive so the client asks you before each call. The `propose_*` tools are the opposite:
always offered, read-only, and they never apply anything. Each returns a proposal -
`{ at, kind, summary, detail, applies: false, approve_with }` - where `detail` is the plan,
the sizing, the checked request or the dry-run import summary, and `approve_with` is the command a human runs to do it. Each is checked against the live state
first (the job exists and has finished, the repo is or isn't served there, the target is up),
and a refusal comes back as a message the model can read. Adding or removing a repo takes a
few minutes; its steps arrive as progress notifications when the client asks for them.

## Config

The same `config.json` the desktop app, the browser version and `pitwall-tui` use, found in
this order: `--config`, `$PITWALL_CONFIG`, `$PITWALL_DATA/config.json`, the desktop app's
config folder (`~/.config/dev.pitwall.desktop` on Linux,
`~/Library/Application Support/dev.pitwall.desktop` on macOS), then `./config.json`. Start
estimates use `history.jsonl` beside it when it's there; `pitwall` only reads it.

For the browser version's targets, point it at that folder: `PITWALL_DATA=/path/to/pitwall`
(from source) or the Docker volume's folder.
