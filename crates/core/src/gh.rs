//! GitHub through the `gh` command line tool: the token for API calls, a job's log, and the
//! few POSTs Pitwall makes (rerun a job, cancel a run).

use crate::ssh::{last_line, quiet_command};
use std::path::Path;

/// Bytes of a job log handed back (the end is where failures are).
pub const LOG_TAIL: usize = 400_000;

/// Apps opened from Finder get a minimal PATH, so look for Homebrew's `gh` directly.
/// PITWALL_GH names another one (tests use a fake).
pub fn gh_path() -> String {
    if let Some(p) = std::env::var_os("PITWALL_GH").filter(|p| !p.is_empty()) {
        return p.to_string_lossy().into_owned();
    }
    ["/opt/homebrew/bin/gh", "/usr/local/bin/gh"]
        .into_iter()
        .find(|p| Path::new(p).exists())
        .unwrap_or("gh")
        .to_string()
}

/// The token from `gh auth token`.
pub fn token() -> Result<String, String> {
    let o = quiet_command(&gh_path())
        .args(["auth", "token"])
        .output()
        .map_err(|e| format!("Couldn't run gh ({e}). Is the GitHub CLI installed?"))?;
    if !o.status.success() {
        return Err(format!("gh auth token: {}", last_line(&o.stderr)));
    }
    Ok(String::from_utf8_lossy(&o.stdout).trim().to_string())
}

/// A GitHub owner or repo name: letters, digits, '.', '_' and '-', up to 100, starting with a
/// letter, digit or '_', and never the '.git' suffix GitHub itself strips. One rule for every
/// place a name is checked (targets, repo changes, logs); src/config.js has the same.
pub fn valid_slug(s: &str) -> bool {
    !s.is_empty()
        && s.len() <= 100
        && !s.ends_with(".git")
        && s.chars()
            .next()
            .is_some_and(|c| c.is_ascii_alphanumeric() || c == '_')
        && s.chars()
            .all(|c| c.is_ascii_alphanumeric() || "._-".contains(c))
}

/// The end of one job's log.
pub fn job_log(owner: &str, repo: &str, job_id: u64) -> Result<String, String> {
    if !valid_slug(owner) || !valid_slug(repo) {
        return Err("Unknown repo.".into());
    }
    // Logs carry color codes, which newer gh versions only print when allowed;
    // older ones don't know the flag, so retry without it.
    let path = format!("repos/{owner}/{repo}/actions/jobs/{job_id}/logs");
    let run = |args: &[&str]| {
        quiet_command(&gh_path())
            .args(args)
            .output()
            .map_err(|e| format!("Couldn't run gh ({e})."))
    };
    let mut o = run(&["api", "--allow-escape-sequences", &path])?;
    if !o.status.success() && String::from_utf8_lossy(&o.stderr).contains("unknown flag") {
        o = run(&["api", &path])?;
    }
    if !o.status.success() {
        let err = String::from_utf8_lossy(&o.stderr);
        return Err(if err.contains("404") || err.contains("Not Found") {
            "GitHub has no log for this job yet (logs appear once a job finishes, and expire after a while).".into()
        } else {
            last_line(&o.stderr)
        });
    }
    let start = o.stdout.len().saturating_sub(LOG_TAIL);
    Ok(String::from_utf8_lossy(&o.stdout[start..]).into_owned())
}

/// A POST to GitHub's API through `gh` (rerun a job, cancel a run). `path` has no leading slash.
pub fn post(path: &str) -> Result<(), String> {
    let o = quiet_command(&gh_path())
        .args(["api", "--method", "POST", path])
        .output()
        .map_err(|e| format!("Couldn't run gh ({e}). Is the GitHub CLI installed?"))?;
    if o.status.success() {
        Ok(())
    } else {
        Err(last_line(&o.stderr))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn slugs() {
        for ok in ["acme", "my-repo", "Repo_1.2", "_x"] {
            assert!(valid_slug(ok), "{ok}");
        }
        for bad in [
            "",
            "-x",
            ".hidden",
            "a/b",
            "a b",
            "a;b",
            "../x",
            "x.git",
            &"a".repeat(101),
        ] {
            assert!(!valid_slug(bad), "{bad:?}");
        }
    }
}
