//! A job's log, wherever it is: the runner pod's (over SSH) while the job runs, GitHub's
//! (through `gh`) once it finished. Shared by the terminal UI and the `pitwall` CLI.

use crate::model::{JobView, Kind};
use crate::poller::State;
use crate::{gh, ssh};

/// Where a running job's log can be read: the SSH hosts, and its runner pod's namespace and name.
pub fn runner_pod(state: &State, j: &JobView) -> Option<(Vec<String>, String, String)> {
    if j.kind != Kind::Running {
        return None;
    }
    let runner = j.job.runner.as_deref()?;
    state.targets.iter().find_map(|t| {
        let p = t.pods.iter().find(|p| p.name == runner)?;
        let hosts = t.host.clone().map_or(t.hosts.clone(), |h| vec![h]);
        Some((hosts, p.namespace.clone(), p.name.clone()))
    })
}

/// The job's log as plain text. Blocks on SSH or `gh`.
pub fn fetch(state: &State, j: &JobView) -> Result<String, String> {
    let raw = match runner_pod(state, j) {
        Some((hosts, ns, name)) => ssh::live_log(&hosts, &ns, &name)?,
        None => {
            let (owner, repo) = j.repo_full.rsplit_once('/').unwrap_or(("", ""));
            gh::job_log(owner, repo, j.job.id)?
        }
    };
    Ok(clean(&raw))
}

/// Drop color codes and GitHub's timestamp at the start of each line, so the log reads plainly.
pub fn clean(text: &str) -> String {
    let mut out = String::with_capacity(text.len());
    for line in text.lines() {
        let line = match line.split_once(' ') {
            Some((ts, rest)) if ts.len() >= 20 && ts.as_bytes()[4] == b'-' && ts.ends_with('Z') => {
                rest
            }
            _ => line,
        };
        let mut chars = line.chars().peekable();
        while let Some(c) = chars.next() {
            if c == '\u{1b}' {
                if chars.peek() == Some(&'[') {
                    chars.next();
                    for c in chars.by_ref() {
                        if c.is_ascii_alphabetic() {
                            break;
                        }
                    }
                }
                continue;
            }
            if c != '\r' {
                out.push(c);
            }
        }
        out.push('\n');
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn logs_read_plainly() {
        let raw = "2026-12-07T00:29:14.1234567Z \u{1b}[36;1mnpm test\u{1b}[0m\r\nplain line";
        assert_eq!(clean(raw), "npm test\nplain line\n");
    }
}
