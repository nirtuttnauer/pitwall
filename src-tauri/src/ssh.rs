// SSH to a target's hosts: the cluster snapshot, and a running job's log read from its pod.
// Hosts and Kubernetes names are checked here, so the page can't pass ssh options or shell.

use serde::Serialize;
use std::io::Read;
use std::process::{Command, Output, Stdio};
use std::sync::{mpsc, Arc, Mutex};
use std::time::{Duration, Instant};

/// Runs on the target; the same script the browser server uses.
const REMOTE: &str = include_str!("../../pi-snapshot.sh");
const LIVE_LOG: &str = include_str!("../../pi-livelog.sh");

#[derive(Serialize)]
pub struct Snapshot {
    host: String,
    stdout: String,
}

/// An SSH alias, host name or user@host. Never starts with '-', so ssh can't read it as an option.
pub fn valid_host(h: &str) -> bool {
    let (user, host) = match h.split_once('@') {
        Some((u, rest)) => (Some(u), rest),
        None => (None, h),
    };
    let part_ok = |s: &str, extra: &[char], max: usize| {
        !s.is_empty()
            && s.len() <= max
            && s.chars()
                .next()
                .is_some_and(|c| c.is_ascii_alphanumeric() || (extra.contains(&'_') && c == '_'))
            && s.chars()
                .all(|c| c.is_ascii_alphanumeric() || extra.contains(&c))
    };
    user.is_none_or(|u| part_ok(u, &['.', '_', '-'], 63)) && part_ok(host, &['.', '-'], 253)
}

/// How long one SSH call may take before it is given up on.
const SSH_TIMEOUT: Duration = Duration::from_secs(20);

/// Run a command on a host over SSH, with a hard time limit: a host that accepts the
/// connection and then hangs must not stall polling.
fn ssh(host: &str, command: &str) -> Result<Output, String> {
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
    // Read both pipes on their own threads: a large snapshot would otherwise fill the pipe and block ssh.
    let stdout = Pipe::read(Box::new(child.stdout.take().expect("piped")));
    let stderr = Pipe::read(Box::new(child.stderr.take().expect("piped")));
    let started = Instant::now();
    let status = loop {
        match child.try_wait().map_err(|e| e.to_string())? {
            Some(status) => break status,
            None if started.elapsed() >= SSH_TIMEOUT => {
                let _ = child.kill();
                let _ = child.wait();
                return Err(format!("no answer within {}s", SSH_TIMEOUT.as_secs()));
            }
            None => std::thread::sleep(Duration::from_millis(40)),
        }
    };
    // ssh has exited, but something it started (a ControlPersist master) can still hold the
    // pipes open, and then they never reach their end. Wait a moment, then take what arrived.
    let drained = Instant::now() + PIPE_GRACE;
    Ok(Output {
        status,
        stdout: stdout.finish(drained),
        stderr: stderr.finish(drained),
    })
}

/** How long to wait for ssh's pipes to close once ssh itself has exited. */
const PIPE_GRACE: Duration = Duration::from_secs(2);

/// One of ssh's output pipes, read on its own thread into a shared buffer.
struct Pipe {
    buf: Arc<Mutex<Vec<u8>>>,
    done: mpsc::Receiver<()>,
}

impl Pipe {
    fn read(mut pipe: Box<dyn Read + Send>) -> Pipe {
        let buf = Arc::new(Mutex::new(Vec::new()));
        let (tx, done) = mpsc::channel();
        let into = Arc::clone(&buf);
        std::thread::spawn(move || {
            let mut chunk = [0u8; 64 * 1024];
            loop {
                match pipe.read(&mut chunk) {
                    Ok(0) | Err(_) => break,
                    Ok(n) => into
                        .lock()
                        .map(|mut b| b.extend_from_slice(&chunk[..n]))
                        .unwrap_or(()),
                }
            }
            let _ = tx.send(());
        });
        Pipe { buf, done }
    }

    /// Everything read by the end of the pipe, or by `deadline` if the pipe stays open.
    fn finish(self, deadline: Instant) -> Vec<u8> {
        let _ = self
            .done
            .recv_timeout(deadline.saturating_duration_since(Instant::now()));
        std::mem::take(&mut *self.buf.lock().unwrap_or_else(|e| e.into_inner()))
    }
}

pub fn last_line(bytes: &[u8]) -> String {
    let text = String::from_utf8_lossy(bytes);
    text.trim().lines().last().unwrap_or("failed").to_string()
}

#[tauri::command]
pub async fn pi_snapshot(hosts: Vec<String>, full: bool) -> Result<Snapshot, String> {
    if hosts.is_empty() || hosts.len() > 4 || !hosts.iter().all(|h| valid_host(h)) {
        return Err("Invalid SSH host.".into());
    }
    tauri::async_runtime::spawn_blocking(move || {
        // FULL=0 lets the script skip what rarely changes; the page reuses its last full snapshot.
        let command = format!("FULL={}\n{REMOTE}", if full { 1 } else { 0 });
        let mut errors = Vec::new();
        for host in hosts {
            match ssh(&host, &command) {
                Ok(o) if o.status.success() => {
                    return Ok(Snapshot {
                        host,
                        stdout: String::from_utf8_lossy(&o.stdout).into_owned(),
                    });
                }
                Ok(o) => errors.push(format!("{host}: {}", last_line(&o.stderr))),
                Err(e) => errors.push(format!("{host}: {e}")),
            }
        }
        Err(errors.join(" · "))
    })
    .await
    .map_err(|e| e.to_string())?
}

/// A Kubernetes name: lowercase letters, digits and dashes, so it is safe inside a shell command.
fn valid_kube_name(s: &str) -> bool {
    !s.is_empty()
        && s.len() <= 63
        && !s.starts_with('-')
        && !s.ends_with('-')
        && s.chars()
            .all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || c == '-')
}

#[tauri::command]
pub async fn live_log(
    hosts: Vec<String>,
    namespace: String,
    pod: String,
) -> Result<String, String> {
    if hosts.is_empty() || hosts.len() > 4 || !hosts.iter().all(|h| valid_host(h)) {
        return Err("Invalid SSH host.".into());
    }
    if !valid_kube_name(&namespace) || !valid_kube_name(&pod) {
        return Err("Invalid pod name.".into());
    }
    tauri::async_runtime::spawn_blocking(move || {
        let command = format!("NS={namespace} POD={pod}\n{LIVE_LOG}");
        let mut errors = Vec::new();
        for host in hosts {
            match ssh(&host, &command) {
                Ok(o) if o.status.success() => {
                    return Ok(String::from_utf8_lossy(&o.stdout).into_owned())
                }
                Ok(o) => errors.push(last_line(&o.stderr)),
                Err(e) => errors.push(format!("{host}: {e}")),
            }
        }
        Err(errors.join(" · "))
    })
    .await
    .map_err(|e| e.to_string())?
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn kube_names() {
        for ok in ["arc-my-repo", "pi-k3s-runner-x7k2p", "a", "n1"] {
            assert!(valid_kube_name(ok), "{ok}");
        }
        for bad in [
            "", "-x", "x-", "Arc", "a b", "a;rm", "a$(id)", "a\nb", "a.b", "a/b",
        ] {
            assert!(!valid_kube_name(bad), "{bad:?}");
        }
    }

    #[test]
    fn hosts() {
        for ok in [
            "my-pi",
            "my-pi-local",
            "pi.local",
            "me@pi.local",
            "build_bot@192.0.2.10",
        ] {
            assert!(valid_host(ok), "{ok}");
        }
        for bad in [
            "",
            "-oProxyCommand=sh",
            "a b",
            "pi;rm",
            "@pi",
            "me@-x",
            "pi\nhost",
            "me@@pi",
        ] {
            assert!(!valid_host(bad), "{bad:?}");
        }
    }
}
