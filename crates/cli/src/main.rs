//! pitwall: Pitwall for scripts and agents. The same Rust core as the desktop app and the
//! terminal UI, with answers as text or JSON, a few confirmed changes, and an MCP server.
//!
//!   pitwall status                 targets, bays, queue and the last six hours
//!   pitwall jobs --status failed   recent failures, with job and run ids
//!   pitwall eta                    how long a push from this repo would wait and run
//!   pitwall mcp                    an MCP server on stdio, for Claude and other agents

mod audit;
mod host;
mod mcp;
mod ops;
mod text;
mod update;

use ops::{Change, Pitwall};
use pitwall_core::config;
use serde_json::Value;
use std::io::{BufRead, IsTerminal, Write};
use std::path::PathBuf;

const HELP: &str = "\
pitwall — your self-hosted GitHub Actions runners from the command line, and as an MCP server

USAGE
  pitwall <command> [options]

LOOK
  status                    Targets, bays busy/total, the queue, GitHub, the last six hours
  queue                     Waiting jobs, with when each should start
  jobs                      Recent jobs, running and queued first
      --status <s>          all, active, running, queued, failed, passed or cancelled
      --repo <name>         only this repo (owner/name or name)
      --author <a>          all, human, bot or agent (AI coding agents)
      --limit <n>           at most n jobs (default 25)
  runners                   Each node's bays: what runs where, for how long
  graph                     Every runner as one tree: targets, their nodes and bays
      --target <id>         only this target (id or name)
  repos                     The repos with runners, their pass rate and latest job
  prs                       Pull requests' runs: passing, failing or running
  health                    The hosts' vitals and each node's CPU and memory use
  audit                     Applied changes (fleet, repo, host runner, rerun, cancel), newest first
      --limit <n>           at most n entries (default 20, 0 for all)
  log <job-id>              The end of a job's log (live while it runs)
      --lines <n>           lines from the end (default 200, 0 for all)

PLAN
  eta [owner/name]          How long a push now would wait for runners and run, job by job.
                            The repo defaults to this folder's git remote (origin)
      --event <e>           whose runs give the push's jobs (default push; e.g. pull_request)
      --brief               one line, for scripts and git hooks
      --install-hook        add a git pre-push hook here that prints that line on each push
                            (it never blocks a push)
  predict                   Each target's queue now, and with more bays: when every
                            waiting job starts, and when the queue is done
      --add-bays <n>        how many more bays to imagine (0..64, default 0)
      --target <id>         only this target (id or name)
  fleet plan <file>         Compare a desired-state file with your targets: the repos to
                            add and remove on each (nothing is changed)
  fleet apply <file>        Apply that plan: removals first, then additions, one repo at a
                            time. Without --yes it only prints the plan

CHANGE (asks first; --yes to skip, needed when not at a terminal)
  rerun <job-id>            Rerun a finished job
  rerun-failed <run-id>     Rerun a finished run's failed jobs
  cancel <run-id>           Cancel a queued or running run
  repo add <owner/name>     Give a repo runners on a target
  repo remove <owner/name>  Take a repo's runners away
      --target <id>         which target, when there is more than one

THIS MACHINE AS A RUNNER (asks first; --yes to skip)
  host-runner               Whether this machine can be a runner, and the runners Pitwall registered here
  host-runner add <owner/name>...
                            Register this machine as a self-hosted runner: one per repo (up to 5).
                            Downloads GitHub's runner, checks its SHA-256, and keeps it running
                            (launchd on macOS, a systemd user service on Linux). Jobs run as you
      --org <org>           instead, one runner for an organization
      --group <name>        its runner group (default: the organization's default group)
      --watch <a/b,c/d>     the organization's repos whose jobs to show
      --labels <a,b>        its labels (default pitwall-local; runs-on: [self-hosted, pitwall-local])
      --name <name>         its name (default: this machine's host name)
      --accept-public       go on although a public repo (or the group) lets anyone run code here
  host-runner remove <name> Stop it, unregister it on GitHub and delete its files

UPDATES
  update                    Install the latest release, if newer (asks first; --yes to skip).
                            Also updates pitwall-tui when it sits in the same folder
      --check               only say whether there is a newer release
  version                   Show this build's version

AGENTS
  mcp                       Run as an MCP server on stdio (read-only)
      --allow-write         also offer rerun, cancel and repo add/remove as tools

OPTIONS
  --json                    Print JSON instead of text
  --demo                    Fictional data, nothing to set up (also PITWALL_DEMO=1)
  --config <file>           The targets to watch (default: see below)
  --history <file>          Finished-job history for estimates (default: beside the config)
  -y, --yes                 Don't ask before changing something
  -h, --help                Show this help
  -V, --version             Show the version

CONFIG
  The same config.json the desktop app, browser version and pitwall-tui use. Looked for in
  order: --config, $PITWALL_CONFIG, $PITWALL_DATA/config.json, the desktop app's config folder
  (~/.config/dev.pitwall.desktop on Linux, ~/Library/Application Support/dev.pitwall.desktop
  on macOS), then ./config.json. Like the app, it needs ssh to your targets and `gh auth login`.

MCP
  claude mcp add pitwall -- pitwall mcp
";

#[derive(Default)]
struct Args {
    command: Vec<String>,
    json: bool,
    demo: bool,
    yes: bool,
    allow_write: bool,
    check: bool,
    config: Option<PathBuf>,
    history: Option<PathBuf>,
    status: Option<String>,
    event: Option<String>,
    brief: bool,
    install_hook: bool,
    repo: Option<String>,
    author: Option<String>,
    target: Option<String>,
    add_bays: Option<usize>,
    limit: Option<usize>,
    lines: Option<usize>,
    org: Option<String>,
    group: Option<String>,
    watch: Option<String>,
    labels: Option<String>,
    name: Option<String>,
    accept_public: bool,
}

fn parse_args(raw: impl Iterator<Item = String>) -> Result<Args, String> {
    let mut a = Args {
        demo: std::env::var("PITWALL_DEMO").is_ok_and(|v| !v.is_empty() && v != "0"),
        ..Args::default()
    };
    let mut it = raw;
    while let Some(arg) = it.next() {
        let mut value = |name: &str| it.next().ok_or(format!("{name} needs a value"));
        let number = |name: &str, v: String| {
            v.parse::<usize>()
                .map_err(|_| format!("{name} takes a whole number"))
        };
        match arg.as_str() {
            "--json" => a.json = true,
            "--demo" => a.demo = true,
            "-y" | "--yes" => a.yes = true,
            "--allow-write" => a.allow_write = true,
            "--check" => a.check = true,
            "--brief" => a.brief = true,
            "--install-hook" => a.install_hook = true,
            "--event" => a.event = Some(value("--event")?),
            "--config" => a.config = Some(value("--config")?.into()),
            "--history" => a.history = Some(value("--history")?.into()),
            "--status" => a.status = Some(value("--status")?),
            "--repo" => a.repo = Some(value("--repo")?),
            "--author" => a.author = Some(value("--author")?),
            "--target" => a.target = Some(value("--target")?),
            "--add-bays" => a.add_bays = Some(number("--add-bays", value("--add-bays")?)?),
            "--limit" => a.limit = Some(number("--limit", value("--limit")?)?),
            "--lines" => a.lines = Some(number("--lines", value("--lines")?)?),
            "--org" => a.org = Some(value("--org")?),
            "--group" => a.group = Some(value("--group")?),
            "--watch" => a.watch = Some(value("--watch")?),
            "--labels" => a.labels = Some(value("--labels")?),
            "--name" => a.name = Some(value("--name")?),
            "--accept-public" => a.accept_public = true,
            "-h" | "--help" | "help" => {
                print!("{HELP}");
                std::process::exit(0);
            }
            "-V" | "--version" => {
                println!("pitwall {}", env!("CARGO_PKG_VERSION"));
                std::process::exit(0);
            }
            s if s.starts_with('-') => return Err(format!("unknown option {s:?} (see --help)")),
            _ => a.command.push(arg),
        }
    }
    Ok(a)
}

fn open(args: &Args) -> Result<Pitwall, String> {
    if args.demo {
        return Ok(Pitwall::demo());
    }
    let path = config::resolve(args.config.clone());
    let (cfg, history) = config::load_live(Some(path.clone()), args.history.clone())?;
    Ok(Pitwall::live(cfg, history).with_audit(audit::beside(&path)))
}

/// `pitwall audit`: the local log of applied changes, newest first.
fn show_audit(args: &Args) -> Result<(), String> {
    let entries = ops::audit(&audit::path(args.config.clone()), args.limit.unwrap_or(20));
    if args.json {
        println!(
            "{}",
            serde_json::to_string_pretty(&entries).expect("JSON serializes")
        );
    } else {
        print!("{}", text::audit(&entries));
    }
    Ok(())
}

/// A positive id from the command line.
fn id_arg(v: Option<&String>, what: &str) -> Result<u64, String> {
    v.and_then(|s| s.parse::<u64>().ok())
        .filter(|n| *n > 0)
        .ok_or_else(|| format!("give a {what} (see --help)"))
}

/// Ask before a change, unless --yes. Without a terminal to ask at, refuse.
fn confirm(change: &Change, yes: bool) -> Result<(), String> {
    ask(&change.describe(), yes)
}

/// Ask "<question>? [y/N]" on the terminal, unless --yes.
pub(crate) fn ask(question: &str, yes: bool) -> Result<(), String> {
    if yes {
        return Ok(());
    }
    if !std::io::stdin().is_terminal() {
        return Err(format!(
            "{question}? Not changed: add --yes to do this without a prompt."
        ));
    }
    eprint!("{question}? [y/N] ");
    let _ = std::io::stderr().flush();
    let mut answer = String::new();
    std::io::stdin()
        .lock()
        .read_line(&mut answer)
        .map_err(|e| e.to_string())?;
    if matches!(answer.trim(), "y" | "Y" | "yes") {
        Ok(())
    } else {
        Err("Nothing changed.".into())
    }
}

fn run(args: Args) -> Result<(), String> {
    let cmd: Vec<&str> = args.command.iter().map(String::as_str).collect();
    let Some(&first) = cmd.first() else {
        print!("{HELP}");
        return Ok(());
    };
    // These need no config or targets.
    match first {
        "version" => {
            let v = env!("CARGO_PKG_VERSION");
            if args.json {
                println!("{}", serde_json::json!({ "version": v }));
            } else {
                println!("pitwall {v}");
            }
            return Ok(());
        }
        "update" => return update::run(args.check, args.yes, args.json),
        "audit" => return show_audit(&args),
        "eta" if args.install_hook => return install_hook(),
        "host-runner" if args.demo => {
            return Err("This is the demo: nothing runs on this machine.".into())
        }
        "host-runner" => {
            return host::run(
                &cmd,
                &host::Options {
                    org: args.org.clone(),
                    group: args.group.clone(),
                    watch: args.watch.clone(),
                    labels: args.labels.clone(),
                    name: args.name.clone(),
                    accept_public: args.accept_public,
                    yes: args.yes,
                    json: args.json,
                    config: args.config.clone(),
                },
            )
        }
        _ => {}
    }
    let mut p = open(&args)?;
    if first == "mcp" {
        let mut server = mcp::Server::new(
            p.in_background(),
            args.allow_write,
            Box::new(std::io::stdout()),
        );
        server.run(std::io::stdin().lock());
        return Ok(());
    }
    let demo = p.is_demo();
    let (value, draw): (Value, fn(&Value) -> String) = match first {
        "status" => (ops::status(&p.snapshot(), demo), text::status),
        "queue" => (ops::queue(&p.snapshot()), text::queue),
        "jobs" => (
            ops::jobs(
                &p.snapshot(),
                args.status.as_deref().unwrap_or("all"),
                args.repo.as_deref(),
                args.author.as_deref(),
                args.limit.unwrap_or(25).max(1),
            )?,
            text::jobs,
        ),
        "runners" => (ops::runners(&p.snapshot()), text::runners),
        "graph" => (
            ops::graph(&p.snapshot(), args.target.as_deref())?,
            text::graph,
        ),
        "predict" => (
            ops::predict(
                &p.snapshot(),
                args.add_bays.unwrap_or(0),
                args.target.as_deref(),
            )?,
            text::predict,
        ),
        "repos" => (ops::repos(&p.snapshot()), text::repos),
        "prs" => (ops::prs(&p.snapshot()), text::prs),
        "health" => (ops::health(&p.snapshot()), text::health),
        "eta" => {
            let repo = match args.command.get(1).or(args.repo.as_ref()) {
                Some(r) => r.clone(),
                None => origin_repo()?,
            };
            let snap = p.snapshot();
            match ops::eta(&snap, &repo, args.event.as_deref()) {
                Ok(v) => (
                    v,
                    if args.brief {
                        text::eta_brief
                    } else {
                        text::eta
                    },
                ),
                // A hook should stay out of the way when there's nothing to say.
                Err(_) if args.brief && !args.json => return Ok(()),
                Err(e) => return Err(e),
            }
        }
        "log" => (
            p.log(
                id_arg(args.command.get(1), "job id")?,
                args.lines.unwrap_or(200),
            )?,
            text::log,
        ),
        "fleet" => {
            let (sub, file) = match cmd.get(1).copied() {
                Some(sub @ ("plan" | "apply")) => (
                    sub,
                    cmd.get(2)
                        .ok_or(format!("fleet {sub} needs a file: pitwall fleet {sub} <file>"))?,
                ),
                Some(other) => {
                    return Err(format!(
                        "Unknown fleet command {other:?}: use `fleet plan <file>` or `fleet apply <file>`."
                    ))
                }
                None => {
                    return Err(
                        "fleet plan <file> or fleet apply <file>: compare a desired-state file with your targets, or apply it"
                            .into(),
                    )
                }
            };
            let file = std::path::Path::new(file);
            if sub == "plan" {
                (p.fleet_plan(file)?, text::fleet_plan)
            } else {
                let quiet = args.json;
                let outcome = p.fleet_apply(file, args.yes, move |line| {
                    if !quiet {
                        eprintln!("{line}");
                    }
                })?;
                if args.json {
                    println!(
                        "{}",
                        serde_json::to_string_pretty(&outcome.document).expect("JSON serializes")
                    );
                } else {
                    print!("{}", text::fleet_apply(&outcome.document, args.yes));
                }
                return match outcome.error {
                    Some(e) => Err(e),
                    None => Ok(()),
                };
            }
        }
        "rerun" | "rerun-failed" | "cancel" | "repo" => {
            let change = match first {
                "rerun" => p.check_rerun_job(id_arg(args.command.get(1), "job id")?)?,
                "rerun-failed" => p.check_rerun_failed(id_arg(args.command.get(1), "run id")?)?,
                "cancel" => p.check_cancel_run(id_arg(args.command.get(1), "run id")?)?,
                _ => {
                    let op = match cmd.get(1) {
                        Some(&"add") => "add",
                        Some(&"remove") => "remove",
                        _ => return Err("repo add <owner/name> or repo remove <owner/name>".into()),
                    };
                    let repo = cmd.get(2).ok_or("give the repo as owner/name")?;
                    p.check_repo(op, repo, args.target.as_deref())?
                }
            };
            confirm(&change, args.yes)?;
            let quiet = args.json;
            let mut v = p.apply(&change, move |line| {
                if !quiet {
                    eprintln!("  {line}");
                }
            })?;
            v["change"] = change.describe().into();
            (v, text::done)
        }
        other => return Err(format!("unknown command {other:?} (see --help)")),
    };
    if args.json {
        println!(
            "{}",
            serde_json::to_string_pretty(&value).expect("JSON serializes")
        );
    } else {
        print!("{}", draw(&value));
    }
    Ok(())
}

/// Run git in the current folder and return its output.
fn git(args: &[&str]) -> Result<String, String> {
    let out = std::process::Command::new("git")
        .args(args)
        .output()
        .map_err(|e| format!("couldn't run git: {e}"))?;
    if !out.status.success() {
        return Err(String::from_utf8_lossy(&out.stderr).trim().to_string());
    }
    Ok(String::from_utf8_lossy(&out.stdout).trim().to_string())
}

/// owner/name from this folder's origin remote.
fn origin_repo() -> Result<String, String> {
    let url = git(&["remote", "get-url", "origin"]).map_err(|_| {
        "give a repo (owner/name), or run this inside a git clone with an origin remote".to_string()
    })?;
    pitwall_core::eta::repo_from_remote(&url).ok_or(format!(
        "can't tell the repo from the origin remote {url:?}: give it as owner/name"
    ))
}

const HOOK_MARK: &str = "# pitwall eta hook";

/// The pre-push hook: print the estimate, never fail the push.
fn hook_script() -> String {
    format!(
        "#!/bin/sh\n{HOOK_MARK}: says how long this push will wait and run. It never blocks a push.\n\
         command -v pitwall >/dev/null 2>&1 && pitwall eta --brief >&2\nexit 0\n"
    )
}

/// Add the pre-push hook to this clone, unless another hook is already there.
fn install_hook() -> Result<(), String> {
    let dir = PathBuf::from(
        git(&["rev-parse", "--git-path", "hooks"])
            .map_err(|_| "not inside a git clone".to_string())?,
    );
    let path = dir.join("pre-push");
    if let Ok(old) = std::fs::read_to_string(&path) {
        if !old.contains(HOOK_MARK) {
            return Err(format!(
                "{} already has a pre-push hook. Add this line to it instead:\n  \
                 command -v pitwall >/dev/null 2>&1 && pitwall eta --brief >&2",
                path.display()
            ));
        }
    }
    std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    std::fs::write(&path, hook_script()).map_err(|e| format!("{}: {e}", path.display()))?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        std::fs::set_permissions(&path, std::fs::Permissions::from_mode(0o755))
            .map_err(|e| e.to_string())?;
    }
    println!(
        "Added {}: each push now says how long it will wait and run.",
        path.display()
    );
    Ok(())
}

fn main() {
    let args = match parse_args(std::env::args().skip(1)) {
        Ok(a) => a,
        Err(e) => {
            eprintln!("pitwall: {e}");
            std::process::exit(2);
        }
    };
    if let Err(e) = run(args) {
        eprintln!("pitwall: {e}");
        std::process::exit(1);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn parse(s: &str) -> Args {
        parse_args(s.split_whitespace().map(String::from)).unwrap()
    }

    #[test]
    fn options_and_commands() {
        let a = parse("jobs --status failed --repo api --limit 5 --json");
        assert_eq!(a.command, ["jobs"]);
        assert_eq!(a.status.as_deref(), Some("failed"));
        assert_eq!(a.repo.as_deref(), Some("api"));
        assert_eq!(a.limit, Some(5));
        assert!(a.json);
        let a = parse("repo add acme/web --target pi -y");
        assert_eq!(a.command, ["repo", "add", "acme/web"]);
        assert_eq!(a.target.as_deref(), Some("pi"));
        assert!(a.yes);
        assert!(parse_args(["--limit".to_string(), "x".into()].into_iter()).is_err());
        assert!(parse_args(["--bogus".to_string()].into_iter()).is_err());
        assert!(parse_args(["--repo".to_string()].into_iter()).is_err());
        let a = parse("eta acme/api --event pull_request --brief");
        assert_eq!(a.command, ["eta", "acme/api"]);
        assert_eq!(a.event.as_deref(), Some("pull_request"));
        assert!(a.brief && !a.install_hook);
    }

    #[test]
    fn the_hook_never_blocks_a_push() {
        let h = hook_script();
        assert!(h.starts_with("#!/bin/sh\n"));
        assert!(h.contains(HOOK_MARK));
        assert!(h.trim_end().ends_with("exit 0"));
    }

    #[test]
    fn ids() {
        assert_eq!(id_arg(Some(&"42".into()), "job id"), Ok(42));
        assert!(id_arg(Some(&"0".into()), "job id").is_err());
        assert!(id_arg(Some(&"-3".into()), "job id").is_err());
        assert!(id_arg(None, "job id").is_err());
    }
}
