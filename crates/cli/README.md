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
| `pitwall repos` | The repos with runners: pass rate, typical wait and run time, latest job |
| `pitwall prs` | Pull requests' runs: passing, failing or running, with the failed jobs and steps |
| `pitwall health` | The hosts' load, temperature, memory, uptime and Pi throttling; each node's use |
| `pitwall log <job-id> [--lines N]` | The end of a job's log: live from the runner pod while it runs, from GitHub after |
| `pitwall rerun <job-id>` | Rerun a finished job |
| `pitwall rerun-failed <run-id>` | Rerun a finished run's failed jobs |
| `pitwall cancel <run-id>` | Cancel a queued or running run |
| `pitwall repo add <owner/name> [--target T]` | Give a repo runners on a target (like the dashboard's Add repo) |
| `pitwall repo remove <owner/name> [--target T]` | Take a repo's runners away |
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
| `repos` | | Repos with runners and how they're doing |
| `pull_requests` | | PRs' runs, with failing jobs and steps |
| `machine_health` | | The hosts' vitals and nodes' use |
| `job_log` | | The end of a job's log (`job_id`, `lines`) |
| `rerun_job` | yes | Rerun a finished job (`job_id`) |
| `rerun_failed_jobs` | yes | Rerun a run's failed jobs (`run_id`) |
| `cancel_run` | yes | Cancel a run (`run_id`) |
| `add_repo` | yes | Give a repo runners (`repo`, `target`) |
| `remove_repo` | yes | Take a repo's runners away (`repo`, `target`) |

The five that change something are only offered with `--allow-write`, and are marked
destructive so the client asks you before each call. Each is checked against the live state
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
