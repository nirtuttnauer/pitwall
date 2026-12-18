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
use pitwall_core::{config, format, now_ms};
use serde_json::Value;
use std::io::{BufRead, IsTerminal, Write};
use std::path::{Path, PathBuf};

/// Write text to stdout, treating a closed pipe (`| head`, a reader that went away) as done:
/// there is no one left to report to. Other write errors come back for the caller to report.
pub(crate) fn say(text: &str) -> Result<(), String> {
    let mut out = std::io::stdout().lock();
    match out.write_all(text.as_bytes()).and_then(|()| out.flush()) {
        Ok(()) => Ok(()),
        Err(e) if e.kind() == std::io::ErrorKind::BrokenPipe => Ok(()),
        Err(e) => Err(format!("stdout: {e}")),
    }
}

/// `say` for bytes that aren't text (an encrypted export).
fn say_bytes(bytes: &[u8]) -> Result<(), String> {
    let mut out = std::io::stdout().lock();
    match out.write_all(bytes).and_then(|()| out.flush()) {
        Ok(()) => Ok(()),
        Err(e) if e.kind() == std::io::ErrorKind::BrokenPipe => Ok(()),
        Err(e) => Err(format!("stdout: {e}")),
    }
}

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
  cost                      Bay-hours and jobs per target and repo from stored history
      --days <n>            the last n days (default 30, 1 to 365)
      --hourly <rate>       also estimate the cost, at this price per bay-hour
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

TEAM SYNC
  export                    One JSON bundle of config.json, history.jsonl and health.jsonl
                            (never host-runner records, tokens or logs); --json prints it
      --out <file>          where to write it (default pitwall-export-YYYY-MM-DD.json,
                            - for stdout)
      --encrypt             encrypt it with a passphrase ($PITWALL_BUNDLE_PASSPHRASE,
                            else a prompt): age's binary format, .json.age by default
  import <file>             Merge a bundle back: history by id, health by target and time,
                            pruned to the usual windows. An encrypted bundle is decrypted
                            first, with the same passphrase source
      --config              also import the bundle's config (asks first; --yes to skip)
      --dry-run             show what it would do and write nothing (asks nothing)
  bundle inspect <file>     What a bundle holds - its version and time, the config's targets,
                            history and health counts and dates - read only, nothing written
                            (--json is the summary document)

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
    dry_run: bool,
    encrypt: bool,
    config: Option<PathBuf>,
    history: Option<PathBuf>,
    out: Option<PathBuf>,
    with_config: bool,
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
    days: Option<usize>,
    hourly: Option<f64>,
    org: Option<String>,
    group: Option<String>,
    watch: Option<String>,
    labels: Option<String>,
    name: Option<String>,
    accept_public: bool,
}

/// The value after an option, or a readable error.
fn next_value(it: &mut impl Iterator<Item = String>, name: &str) -> Result<String, String> {
    it.next().ok_or(format!("{name} needs a value"))
}

fn parse_args(raw: impl Iterator<Item = String>) -> Result<Args, String> {
    let mut a = Args {
        demo: std::env::var("PITWALL_DEMO").is_ok_and(|v| !v.is_empty() && v != "0"),
        ..Args::default()
    };
    let mut it = raw.peekable();
    while let Some(arg) = it.next() {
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
            "--dry-run" => a.dry_run = true,
            "--encrypt" => a.encrypt = true,
            "--brief" => a.brief = true,
            "--install-hook" => a.install_hook = true,
            "--event" => a.event = Some(next_value(&mut it, "--event")?),
            // For `import`, a bare --config (nothing after it, or another option) means
            // "import the bundle's config too"; with a value it still names the config file.
            "--config" => {
                let bare = a.command.first().is_some_and(|c| c.as_str() == "import")
                    && it.peek().is_none_or(|v| v.starts_with('-'));
                if bare {
                    a.with_config = true;
                } else {
                    a.config = Some(next_value(&mut it, "--config")?.into());
                }
            }
            "--history" => a.history = Some(next_value(&mut it, "--history")?.into()),
            "--out" => a.out = Some(next_value(&mut it, "--out")?.into()),
            "--status" => a.status = Some(next_value(&mut it, "--status")?),
            "--repo" => a.repo = Some(next_value(&mut it, "--repo")?),
            "--author" => a.author = Some(next_value(&mut it, "--author")?),
            "--target" => a.target = Some(next_value(&mut it, "--target")?),
            "--add-bays" => {
                a.add_bays = Some(number("--add-bays", next_value(&mut it, "--add-bays")?)?)
            }
            "--limit" => a.limit = Some(number("--limit", next_value(&mut it, "--limit")?)?),
            "--lines" => a.lines = Some(number("--lines", next_value(&mut it, "--lines")?)?),
            "--days" => a.days = Some(number("--days", next_value(&mut it, "--days")?)?),
            "--hourly" => {
                let v = next_value(&mut it, "--hourly")?;
                a.hourly = Some(
                    v.parse::<f64>()
                        .map_err(|_| format!("--hourly takes a number, like 0.08, not {v:?}"))?,
                );
            }
            "--org" => a.org = Some(next_value(&mut it, "--org")?),
            "--group" => a.group = Some(next_value(&mut it, "--group")?),
            "--watch" => a.watch = Some(next_value(&mut it, "--watch")?),
            "--labels" => a.labels = Some(next_value(&mut it, "--labels")?),
            "--name" => a.name = Some(next_value(&mut it, "--name")?),
            "--accept-public" => a.accept_public = true,
            "-h" | "--help" | "help" => {
                let _ = say(HELP);
                std::process::exit(0);
            }
            "-V" | "--version" => {
                let _ = say(&format!("pitwall {}\n", env!("CARGO_PKG_VERSION")));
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
    Ok(Pitwall::live(cfg, history)
        .with_audit(audit::beside(&path))
        .with_sync(ops::SyncFiles::resolve(
            args.config.clone(),
            args.history.clone(),
        )))
}

/// `pitwall audit`: the local log of applied changes, newest first.
fn show_audit(args: &Args) -> Result<(), String> {
    let entries = ops::audit(&audit::path(args.config.clone()), args.limit.unwrap_or(20));
    if args.json {
        say(&format!(
            "{}\n",
            serde_json::to_string_pretty(&entries).expect("JSON serializes")
        ))?;
    } else {
        say(&text::audit(&entries))?;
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

/// A bundle's passphrase, for `what` ("the bundle", or a file name):
/// $PITWALL_BUNDLE_PASSPHRASE when set, else a prompt. This repo has no hidden-input helper,
/// so the prompt reads a plain line. It is never echoed back, and never in an error.
fn bundle_passphrase(what: &str) -> Result<String, String> {
    if let Ok(p) = std::env::var("PITWALL_BUNDLE_PASSPHRASE") {
        if !p.is_empty() {
            return Ok(p);
        }
    }
    if !std::io::stdin().is_terminal() {
        return Err(format!(
            "A passphrase is needed for {what}: set PITWALL_BUNDLE_PASSPHRASE, or run this at a terminal to be asked for one"
        ));
    }
    eprint!("Passphrase for {what}: ");
    let _ = std::io::stderr().flush();
    let mut line = String::new();
    std::io::stdin()
        .lock()
        .read_line(&mut line)
        .map_err(|e| e.to_string())?;
    // Only the line's ending goes: a passphrase may have spaces.
    let passphrase = line.trim_end_matches(['\r', '\n']).to_string();
    if passphrase.is_empty() {
        return Err("No passphrase given.".into());
    }
    Ok(passphrase)
}

/// `pitwall export`: one bundle of config.json, history.jsonl and health.jsonl, optionally
/// encrypted with a passphrase (age's binary format).
fn sync_export(args: &Args) -> Result<(), String> {
    let at = now_ms();
    let bundle = if args.demo {
        ops::demo_export(at)
    } else {
        let files = ops::SyncFiles::resolve(args.config.clone(), args.history.clone());
        ops::export(&files, at)?
    };
    let mut text = serde_json::to_string_pretty(&bundle).map_err(|e| e.to_string())?;
    text.push('\n');
    // An encrypted bundle is age's binary file, not JSON: --json has nothing to print.
    if args.encrypt && args.json {
        return Err(
            "--json prints the bundle as JSON, but --encrypt writes an age file: use --out FILE (or -) instead"
                .into(),
        );
    }
    let bytes = if args.encrypt {
        let passphrase = bundle_passphrase("the bundle")?;
        ops::encrypt_bundle(&text, &passphrase)?
    } else {
        text.into_bytes()
    };
    let out = args.out.clone().unwrap_or_else(|| {
        PathBuf::from(format!(
            "pitwall-export-{}.json{}",
            &format::iso(at)[..10],
            if args.encrypt { ".age" } else { "" }
        ))
    });
    if args.json || out.as_os_str() == "-" {
        say_bytes(&bytes)?;
    } else {
        ops::write_atomic_bytes(&out, &bytes)?;
        say(&format!("Exported to {}\n", out.display()))?;
    }
    Ok(())
}

/// A bundle file's document, exactly as `import` reads it: plain JSON text, or an age file
/// decrypted with $PITWALL_BUNDLE_PASSPHRASE (else a prompt), then the same checks.
fn read_bundle(file: &Path) -> Result<Value, String> {
    let bytes = std::fs::read(file).map_err(|e| format!("{}: {e}", file.display()))?;
    // Auto-detect: age's header means encrypted; anything else is read as plain JSON text.
    let text = if ops::is_encrypted(&bytes) {
        let passphrase = bundle_passphrase(&file.display().to_string())?;
        ops::decrypt_bundle(&bytes, &passphrase).map_err(|e| format!("{}: {e}", file.display()))?
    } else {
        String::from_utf8(bytes)
            .map_err(|_| format!("{}: isn't a Pitwall export (not JSON text)", file.display()))?
    };
    ops::parse_bundle(&text)
}

/// `pitwall import`: merge a bundle back into the local files, decrypting an encrypted one.
fn sync_import(args: &Args) -> Result<(), String> {
    if args.demo {
        return Err(ops::DEMO_REFUSAL.into());
    }
    if args.encrypt {
        return Err(
            "--encrypt is an export option: import decrypts an encrypted bundle by itself".into(),
        );
    }
    let file = args
        .command
        .get(1)
        .ok_or("import needs a bundle file: pitwall import <file>")?;
    let bundle = read_bundle(Path::new(file))?;
    let files = ops::SyncFiles::resolve(args.config.clone(), args.history.clone());
    let summary = ops::import_bundle(
        &bundle,
        &files,
        args.with_config,
        args.yes,
        args.dry_run,
        ask,
        now_ms(),
    )?;
    if args.json {
        say(&format!(
            "{}\n",
            serde_json::to_string_pretty(&summary).expect("JSON serializes")
        ))?;
    } else {
        say(&text::import_summary(&summary))?;
    }
    Ok(())
}

/// `pitwall bundle ...`: the subcommands that only read a bundle.
fn bundle_command(args: &Args) -> Result<(), String> {
    match args.command.get(1).map(String::as_str) {
        Some("inspect") => bundle_inspect(args),
        Some(other) => Err(format!(
            "Unknown bundle command {other:?}: use `bundle inspect <file>`."
        )),
        None => Err("bundle inspect <file>: what a bundle holds, without importing it".into()),
    }
}

/// `pitwall bundle inspect FILE`: what a bundle holds, read-only. An encrypted bundle is read
/// exactly as `import` reads it. With --demo and no file, the demo bundle goes to a temporary
/// file first, so the same path is read, and is removed after.
fn bundle_inspect(args: &Args) -> Result<(), String> {
    match args.command.get(2) {
        Some(file) => show_bundle(Path::new(file), args.json),
        None if args.demo => {
            let path = std::env::temp_dir()
                .join(format!("pitwall-demo-bundle-{}.json", std::process::id()));
            let mut text = serde_json::to_string_pretty(&ops::demo_export(now_ms()))
                .map_err(|e| e.to_string())?;
            text.push('\n');
            ops::write_atomic(&path, &text)?;
            let shown = show_bundle(&path, args.json);
            let _ = std::fs::remove_file(&path);
            shown
        }
        None => Err("bundle inspect needs a bundle file: pitwall bundle inspect <file>".into()),
    }
}

/// Print one bundle file's summary: the document as JSON, or the few text lines.
fn show_bundle(file: &Path, json: bool) -> Result<(), String> {
    let doc = ops::inspect_bundle(&read_bundle(file)?)?;
    if json {
        say(&format!(
            "{}\n",
            serde_json::to_string_pretty(&doc).expect("JSON serializes")
        ))
    } else {
        say(&text::bundle(&file.display().to_string(), &doc))
    }
}

fn run(args: Args) -> Result<(), String> {
    let cmd: Vec<&str> = args.command.iter().map(String::as_str).collect();
    let Some(&first) = cmd.first() else {
        say(HELP)?;
        return Ok(());
    };
    // These need no config or targets.
    match first {
        "version" => {
            let v = env!("CARGO_PKG_VERSION");
            if args.json {
                say(&format!("{}\n", serde_json::json!({ "version": v })))?;
            } else {
                say(&format!("pitwall {v}\n"))?;
            }
            return Ok(());
        }
        "update" => return update::run(args.check, args.yes, args.json),
        "audit" => return show_audit(&args),
        "export" => return sync_export(&args),
        "import" => return sync_import(&args),
        "bundle" => return bundle_command(&args),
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
        "cost" => (
            p.cost(args.days.unwrap_or(ops::COST_DAYS), args.hourly)?,
            text::cost,
        ),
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
                    say(&format!(
                        "{}\n",
                        serde_json::to_string_pretty(&outcome.document).expect("JSON serializes")
                    ))?;
                } else {
                    say(&text::fleet_apply(&outcome.document, args.yes))?;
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
        say(&format!(
            "{}\n",
            serde_json::to_string_pretty(&value).expect("JSON serializes")
        ))?;
    } else {
        say(&draw(&value))?;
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
    say(&format!(
        "Added {}: each push now says how long it will wait and run.\n",
        path.display()
    ))?;
    Ok(())
}

fn main() {
    // args_os, not args: a non-UTF-8 argument is a usage error to explain, not a panic.
    let args = std::env::args_os()
        .skip(1)
        .map(|a| {
            a.into_string().map_err(|bad| {
                format!(
                    "that argument isn't valid UTF-8: {:?}",
                    bad.to_string_lossy()
                )
            })
        })
        .collect::<Result<Vec<_>, _>>()
        .and_then(|raw| parse_args(raw.into_iter()));
    let args = match args {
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
        // `import --config` alone imports the bundle's config; with a value it is the file.
        let a = parse("import bundle.json --config --yes");
        assert_eq!(a.command, ["import", "bundle.json"]);
        assert!(a.with_config && a.config.is_none() && a.yes);
        let a = parse("--config mine.json import bundle.json");
        assert_eq!(a.config.unwrap(), PathBuf::from("mine.json"));
        assert!(!a.with_config);
        let a = parse("import bundle.json --config mine.json");
        assert_eq!(a.config.unwrap(), PathBuf::from("mine.json"));
        assert!(!a.with_config);
        let a = parse("import bundle.json --dry-run");
        assert!(a.dry_run);
        assert!(!a.yes && !a.with_config);
        let a = parse("export --out -");
        assert_eq!(a.out.unwrap(), PathBuf::from("-"));
        assert!(!a.json);
        let a = parse("export --encrypt --out bundle.json.age");
        assert!(a.encrypt);
        assert_eq!(a.out.unwrap(), PathBuf::from("bundle.json.age"));
        let a = parse("bundle inspect bundle.json --json");
        assert_eq!(a.command, ["bundle", "inspect", "bundle.json"]);
        assert!(a.json);
        let a = parse("cost --days 7 --hourly 0.08 --json");
        assert_eq!(a.command, ["cost"]);
        assert_eq!(a.days, Some(7));
        assert_eq!(a.hourly, Some(0.08));
        assert!(a.json);
        assert!(parse_args(["--days".to_string(), "x".into()].into_iter()).is_err());
        assert!(parse_args(["--hourly".to_string(), "x".into()].into_iter()).is_err());
        assert!(parse_args(["--hourly".to_string()].into_iter()).is_err());
        // The range and the sign are checked where the ledger is made.
        assert_eq!(parse("cost --days 0").days, Some(0));
        assert_eq!(parse("cost --hourly -1").hourly, Some(-1.0));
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
