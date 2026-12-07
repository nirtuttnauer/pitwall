// Give a repo runners, or take them away, from the app: pi-repo.sh over SSH, with each
// progress line sent to the page as it comes. The page checks the request against what it
// knows (src/registry.js); this side re-checks every name, so nothing reaches the shell
// but plain names.

use crate::github::valid_slug;
use crate::ssh::{last_line, valid_host};
use std::io::{BufRead, BufReader, Read};
use std::process::{Command, Stdio};
use std::time::{Duration, Instant};
use tauri::ipc::Channel;

const REPO_SCRIPT: &str = include_str!("../../pi-repo.sh");

/// helm waits up to 3 minutes, then the listener check: the same limit as the browser server.
const TIMEOUT: Duration = Duration::from_secs(6 * 60);

/// The command sent over SSH: the checked names as variables, then the script.
fn command(op: &str, owner: &str, repo: &str, label: &str) -> Result<String, String> {
    if !matches!(op, "add" | "remove") {
        return Err("Unknown change.".into());
    }
    if !valid_slug(owner) || !valid_slug(repo) || !valid_slug(label) {
        return Err("That isn't a GitHub repo name.".into());
    }
    Ok(format!("OP={op} OWNER={owner} REPO={repo} LABEL={label}\n{REPO_SCRIPT}"))
}

fn run(host: &str, command: &str, on_line: &Channel<String>) -> Result<String, String> {
    let mut child = Command::new("/usr/bin/ssh")
        .args([
            "-o",
            "BatchMode=yes",
            "-o",
            "ConnectTimeout=4",
            "-o",
            "ServerAliveInterval=5",
            "-o",
            "ServerAliveCountMax=2",
            "-o",
            "ControlMaster=auto",
            "-o",
            "ControlPath=/tmp/pitwall-%C",
            "-o",
            "ControlPersist=120",
            host,
            command,
        ])
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .map_err(|e| e.to_string())?;
    let stdout = child.stdout.take().expect("piped");
    let mut stderr = child.stderr.take().expect("piped");
    let channel = on_line.clone();
    let lines = std::thread::spawn(move || {
        let mut last = String::new();
        for line in BufReader::new(stdout).lines().map_while(Result::ok) {
            let line = line.trim().to_string();
            if line.is_empty() {
                continue;
            }
            let _ = channel.send(line.clone());
            last = line;
        }
        last
    });
    let errors = std::thread::spawn(move || {
        let mut buf = Vec::new();
        let _ = stderr.read_to_end(&mut buf);
        buf
    });
    let started = Instant::now();
    let status = loop {
        match child.try_wait().map_err(|e| e.to_string())? {
            Some(status) => break status,
            None if started.elapsed() >= TIMEOUT => {
                let _ = child.kill();
                let _ = child.wait();
                return Err(format!("no answer within {} minutes", TIMEOUT.as_secs() / 60));
            }
            None => std::thread::sleep(Duration::from_millis(100)),
        }
    };
    let last = lines.join().unwrap_or_default();
    let stderr = errors.join().unwrap_or_default();
    if status.success() {
        Ok(last)
    } else {
        Err(last_line(&stderr))
    }
}

#[tauri::command]
pub async fn change_repo(
    hosts: Vec<String>,
    op: String,
    owner: String,
    repo: String,
    label: String,
    on_line: Channel<String>,
) -> Result<String, String> {
    if hosts.is_empty() || hosts.len() > 4 || !hosts.iter().all(|h| valid_host(h)) {
        return Err("Invalid SSH host.".into());
    }
    let command = command(&op, &owner, &repo, &label)?;
    tauri::async_runtime::spawn_blocking(move || {
        // Only the first host: a change half done on one host must not be tried again on another.
        let host = &hosts[0];
        run(host, &command, &on_line).map_err(|e| format!("{host}: {e}"))
    })
    .await
    .map_err(|e| e.to_string())?
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn commands() {
        let c = command("add", "acme", "my-repo", "pi-k3s").unwrap();
        assert!(c.starts_with("OP=add OWNER=acme REPO=my-repo LABEL=pi-k3s\n"));
        for (op, owner, repo, label) in [
            ("drop", "acme", "r", "pi-k3s"),
            ("add", "acme;rm", "r", "pi-k3s"),
            ("add", "acme", "$(id)", "pi-k3s"),
            ("add", "acme", "r", "a b"),
            ("remove", "-x", "r", "pi-k3s"),
            ("remove", "acme", "r\nid", "pi-k3s"),
        ] {
            assert!(command(op, owner, repo, label).is_err(), "{op} {owner} {repo} {label}");
        }
    }
}
