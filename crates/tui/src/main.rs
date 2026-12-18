//! pitwall-tui: Pitwall in the terminal. The same Rust core as the desktop app
//! (crates/core), with a ratatui frontend that works well over SSH, on the Pi itself too.
//!
//!   pitwall-tui                 watch the targets in your Pitwall config
//!   pitwall-tui --demo          fictional data, no cluster or GitHub login needed
//!   pitwall-tui --print         draw the screen once as plain text and exit (scripts, cron, CI)
//!   pitwall-tui --json          print the poller's state as JSON and exit

mod app;
mod ui;

use app::{App, Source};
use pitwall_core::{config, demo, now_ms, poller, release};
use std::io::Write;
use std::path::PathBuf;
use std::sync::atomic::AtomicBool;
use std::sync::Arc;
use std::time::Duration;

/// Write text to stdout, treating a closed pipe (`| head`, a reader that went away) as done:
/// there is no one left to report to. Other write errors come back for the caller to report.
fn say(text: &str) -> Result<(), String> {
    let mut out = std::io::stdout().lock();
    match out.write_all(text.as_bytes()).and_then(|()| out.flush()) {
        Ok(()) => Ok(()),
        Err(e) if e.kind() == std::io::ErrorKind::BrokenPipe => Ok(()),
        Err(e) => Err(format!("stdout: {e}")),
    }
}

/// `say`, with a real write error ending the program the same way any other error does.
fn say_or_exit(text: &str) {
    if let Err(e) = say(text) {
        eprintln!("pitwall-tui: {e}");
        std::process::exit(1);
    }
}

const HELP: &str = "\
pitwall-tui — Pitwall's runners, queue and recent jobs in the terminal

USAGE
  pitwall-tui [options]

OPTIONS
  --demo              Show fictional data (also PITWALL_DEMO=1)
  --config <file>     The targets to watch (default: see below)
  --history <file>    Finished-job history used for start estimates (default: history.jsonl beside the config)
  --print             Draw the dashboard once as plain text and exit
  --json              Print the collected state as JSON and exit
  --size <W>x<H>      Screen size for --print (default: the terminal's, else 120x40)
  --tab <name>        Open on overview, repos, activity or strategy
  -h, --help          Show this help
  -V, --version       Show the version

UPDATES
  The footer says when a newer release is out (PITWALL_NO_UPDATE_CHECK=1 to never ask GitHub).
  `pitwall update` installs it, for pitwall-tui too when the two sit in the same folder.

CONFIG
  The same config.json the desktop app and browser version use. Looked for in order:
  --config, $PITWALL_CONFIG, $PITWALL_DATA/config.json, the desktop app's config folder
  (~/.config/dev.pitwall.desktop on Linux, ~/Library/Application Support/dev.pitwall.desktop
  on macOS), then ./config.json.

KEYS
  1 2 3 4 / Tab switch view          ↑ ↓ / j k   move
  Enter         job details          l           job log
  r             refresh now          Esc         close
  q / Ctrl-C    quit
";

struct Args {
    demo: bool,
    config: Option<PathBuf>,
    history: Option<PathBuf>,
    print: bool,
    json: bool,
    size: Option<(u16, u16)>,
    tab: usize,
}

fn parse_args() -> Result<Args, String> {
    let mut a = Args {
        demo: std::env::var("PITWALL_DEMO").is_ok_and(|v| !v.is_empty() && v != "0"),
        config: None,
        history: None,
        print: false,
        json: false,
        size: None,
        tab: 0,
    };
    // args_os, not args: a non-UTF-8 argument is a usage error to explain, not a panic.
    let mut it = std::env::args_os()
        .skip(1)
        .map(|a| {
            a.into_string().map_err(|bad| {
                format!(
                    "that argument isn't valid UTF-8: {:?}",
                    bad.to_string_lossy()
                )
            })
        })
        .collect::<Result<Vec<_>, _>>()?
        .into_iter();
    while let Some(arg) = it.next() {
        let mut value = |name: &str| it.next().ok_or(format!("{name} needs a value"));
        match arg.as_str() {
            "--demo" => a.demo = true,
            "--config" => a.config = Some(value("--config")?.into()),
            "--history" => a.history = Some(value("--history")?.into()),
            "--print" => a.print = true,
            "--json" => a.json = true,
            "--size" => {
                let v = value("--size")?;
                let (w, h) = v.split_once('x').ok_or("--size looks like 120x40")?;
                let parse =
                    |s: &str, min: u16| s.parse::<u16>().ok().filter(|n| (min..=1000).contains(n));
                a.size = Some((
                    parse(w, 20).ok_or("bad width")?,
                    parse(h, 8).ok_or("bad height")?,
                ));
            }
            "--tab" => {
                a.tab = match value("--tab")?.as_str() {
                    "overview" => 0,
                    "repos" => 1,
                    "activity" => 2,
                    "strategy" | "eta" => 3,
                    other => return Err(format!("unknown tab {other:?}")),
                }
            }
            "-h" | "--help" => {
                let _ = say(HELP);
                std::process::exit(0);
            }
            "-V" | "--version" => {
                let _ = say(&format!("pitwall-tui {}\n", env!("CARGO_PKG_VERSION")));
                std::process::exit(0);
            }
            other => return Err(format!("unknown option {other:?} (see --help)")),
        }
    }
    Ok(a)
}

fn main() {
    let args = match parse_args() {
        Ok(a) => a,
        Err(e) => {
            eprintln!("pitwall-tui: {e}");
            std::process::exit(2);
        }
    };

    let source = if args.demo {
        Source::Demo
    } else {
        let (cfg, history) = match config::load_live(args.config, args.history) {
            Ok(v) => v,
            Err(e) => {
                eprintln!("pitwall-tui: {e}");
                std::process::exit(1);
            }
        };
        let refresh = Arc::new(AtomicBool::new(false));
        let p = poller::Poller::new(cfg, poller::Settings::default());
        if args.print || args.json {
            // One pass, no thread: wait for both sources once.
            let mut p = p;
            p.poll_targets();
            p.poll_github();
            Source::Live {
                state: p.state.clone(),
                refresh,
                history: Arc::new(history),
            }
        } else {
            let state = p.spawn(refresh.clone());
            Source::Live {
                state,
                refresh,
                history: Arc::new(history),
            }
        }
    };

    if args.json {
        let state = match &source {
            Source::Demo => demo::state(now_ms()),
            Source::Live { state, .. } => state.lock().unwrap().clone(),
        };
        say_or_exit(&format!(
            "{}\n",
            serde_json::to_string_pretty(&state).expect("state serializes")
        ));
        return;
    }

    let mut app = App::new(source, args.tab);
    if args.print {
        let (w, h) = args
            .size
            .or_else(|| {
                ratatui::crossterm::terminal::size()
                    .ok()
                    .filter(|(w, h)| *w >= 20 && *h >= 10)
            })
            .unwrap_or((120, 40));
        say_or_exit(&ui::render_text(&mut app, w, h));
        return;
    }

    // Mention a newer release in the footer. Once, in the background, and never in the demo.
    if !app.demo() && !release::checks_disabled() {
        let slot = app.update.clone();
        std::thread::spawn(move || {
            if let Ok(r) = release::latest() {
                if r.is_newer() {
                    *slot.lock().unwrap() = Some(r.version);
                }
            }
        });
    }

    let mut terminal = ratatui::init();
    let result = run(&mut terminal, &mut app);
    ratatui::restore();
    if let Err(e) = result {
        eprintln!("pitwall-tui: {e}");
        std::process::exit(1);
    }
}

fn run(terminal: &mut ratatui::DefaultTerminal, app: &mut App) -> std::io::Result<()> {
    use ratatui::crossterm::event::{self, Event, KeyEventKind};
    loop {
        terminal.draw(|f| ui::draw(f, app))?;
        // Redraw at least once a second, so the clocks on running jobs tick.
        if event::poll(Duration::from_millis(1000))? {
            match event::read()? {
                Event::Key(k) if k.kind == KeyEventKind::Press && app.key(k) => {
                    return Ok(());
                }
                _ => {}
            }
        }
    }
}
