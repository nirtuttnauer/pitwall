//! GitHub through the `gh` command line tool: the token for API calls, and a job's log.

use crate::ssh::last_line;
use std::path::Path;
use std::process::Command;

/// Bytes of a job log handed back (the end is where failures are).
pub const LOG_TAIL: usize = 400_000;

/// Apps opened from Finder get a minimal PATH, so look for Homebrew's `gh` directly.
pub fn gh_path() -> &'static str {
    ["/opt/homebrew/bin/gh", "/usr/local/bin/gh"]
        .into_iter()
        .find(|p| Path::new(p).exists())
        .unwrap_or("gh")
}

/// The token from `gh auth token`.
pub fn token() -> Result<String, String> {
    let o = Command::new(gh_path())
        .args(["auth", "token"])
        .output()
        .map_err(|e| format!("Couldn't run gh ({e}). Is the GitHub CLI installed?"))?;
    if !o.status.success() {
        return Err(format!("gh auth token: {}", last_line(&o.stderr)));
    }
    Ok(String::from_utf8_lossy(&o.stdout).trim().to_string())
}

/// A GitHub owner or repo name: letters, digits, '.', '_' and '-', not starting with '-' or '.'.
pub fn valid_slug(s: &str) -> bool {
    !s.is_empty()
        && s.len() <= 100
        && !s.starts_with(['-', '.'])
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
        Command::new(gh_path())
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

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn slugs() {
        for ok in ["acme", "my-repo", "Repo_1.2"] {
            assert!(valid_slug(ok), "{ok}");
        }
        for bad in ["", "-x", ".hidden", "a/b", "a b", "a;b", "../x"] {
            assert!(!valid_slug(bad), "{bad:?}");
        }
    }
}
