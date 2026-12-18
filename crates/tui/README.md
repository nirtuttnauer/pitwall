# pitwall-tui

Pitwall in the terminal: each target's nodes and bays, the queue with start estimates, recent
jobs and repos. Built for SSH sessions, including on the Raspberry Pi that runs your runners.

It runs on the same Rust core as the desktop app ([`../core`](../core)): the same SSH calls,
`pi-snapshot.sh`, `gh` token, target format and checks. The poller and the dashboard model
(bays, queue estimates, repo summaries) are a Rust port of `src/poller.js` and `src/model.js`
that lives in the core behind its `poll` feature.

## Install

```bash
cargo install --path crates/tui          # from a checkout
```

Or download `pitwall-tui-linux-arm64.tar.gz` (Raspberry Pi), `-linux-x86_64`, `-macos-arm64` or
`-windows-x86_64.zip` from [Releases](https://github.com/nirtuttnauer/pitwall/releases) and put the binary on your
`PATH`. Like the app, it needs `ssh` access to your targets and a signed-in
[GitHub CLI](https://cli.github.com) (`gh auth login`).

## Use

```bash
pitwall-tui --demo                 # fictional data, nothing to set up
pitwall-tui                        # your targets
pitwall-tui --print                # draw once as plain text and exit
pitwall-tui --json                 # the collected state as JSON
pitwall-tui --config ./config.json --tab strategy
```

| Key | Does |
| --- | ---- |
| `1` `2` `3` `4`, `Tab` | Overview, Repos, Activity, Strategy |
| `↑` `↓` or `j` `k` | Move through jobs (repos on Strategy) |
| `Enter` | A job's details and steps |
| `l` | Its log: GitHub's for finished jobs, the runner pod's (over SSH) for running ones |
| `r` | Ask again now |
| `q`, `Ctrl-C` | Quit |

**Strategy** answers "should I push now?" for every repo: when a push's jobs would get
runners, how long they'd run and when it'd be done, the selected repo's jobs on a timeline,
and which busy bays free up first. It's the same estimate as `pitwall eta`.

`NO_COLOR=1` turns colors off. Narrow terminals stack the panels.

## Config

The same `config.json` the desktop app and browser version use, found in this order:
`--config`, `$PITWALL_CONFIG`, `$PITWALL_DATA/config.json`, the desktop app's config folder
(`~/.config/dev.pitwall.desktop` on Linux, `~/Library/Application Support/dev.pitwall.desktop`
on macOS), then `./config.json`. To use it on the Pi, copy your config there, or write one:

```json
{ "targets": [ { "id": "pi", "name": "garage", "hosts": ["localhost"],
  "label": "pi-k3s", "slotsPerNode": null, "enabled": true } ] }
```

Start estimates use `history.jsonl` beside the config when it's there (the desktop app and
browser version write it); the terminal UI only reads it.
