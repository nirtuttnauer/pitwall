//! Pitwall's shared core, used by the desktop app (../../src-tauri) and the terminal UI (../tui).
//!
//! Always built:
//!   ssh    — SSH to a target's hosts with a hard time limit: the cluster snapshot and live logs
//!   gh     — GitHub through the `gh` CLI: the token, and a job's log
//!   repos  — give a repo runners or take them away (pi-repo.sh), streaming its progress
//!   config — the targets to watch, their checks, and the JSON file they live in
//!   authors — who is behind a run: a person, a bot or an AI agent (src/authors.js)
//!   hostrunner — this machine as a GitHub Actions runner: register, run, read and remove it
//!   source — the Source trait: any jobs-on-machines system as plain data, gathered onto one wall
//!
//! With the `poll` feature (the terminal UI):
//!   poller — polls each target and GitHub, like src/poller.js does for the page
//!   model  — turns that state into bays, the queue with start estimates, and repo summaries (src/model.js)
//!   rightsize — what each repo's runner pod reserves against what its jobs used (src/rightsize.js)
//!   eta    — how long a push would wait for a runner and run (strategy calls)
//!   demo   — fictional data, so the TUI can be tried without a cluster (src/demo.js)
//!   format — durations and times as the page writes them (src/format.js)
//!   logs   — a job's log: the runner pod's while it runs, GitHub's once it finished
//!   release — Pitwall's own releases: a newer version, and installing the CLI/TUI from one

pub mod authors;
pub mod config;
pub mod gh;
pub mod hostrunner;
pub mod repos;
pub mod source;
pub mod ssh;

#[cfg(feature = "poll")]
pub mod demo;
#[cfg(feature = "poll")]
pub mod eta;
#[cfg(feature = "poll")]
pub mod format;
#[cfg(feature = "poll")]
pub mod ghost;
#[cfg(feature = "poll")]
pub mod logs;
#[cfg(feature = "poll")]
pub mod model;
#[cfg(feature = "poll")]
pub mod poller;
#[cfg(feature = "poll")]
pub mod release;
#[cfg(feature = "poll")]
pub mod rightsize;

/// Milliseconds since the Unix epoch.
pub fn now_ms() -> i64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map_or(0, |d| d.as_millis() as i64)
}
