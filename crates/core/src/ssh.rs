//! SSH to a target's hosts: the cluster snapshot, and a running job's log read from its pod.
//! Hosts and Kubernetes names are checked here, so a caller can't pass ssh options or shell.

use std::io::Read;
use std::path::Path;
use std::process::{Command, Output, Stdio};
use std::sync::{mpsc, Arc, Mutex};
use std::time::{Duration, Instant};

/// Runs on the target; the same script the browser server uses.
pub const REMOTE: &str = include_str!("../../../pi-snapshot.sh");
/// Prints the log a runner pod is writing; also shared with the browser server.
pub const LIVE_LOG: &str = include_str!("../../../pi-livelog.sh");

/// How long one SSH call may take before it is given up on.
pub const SSH_TIMEOUT: Duration = Duration::from_secs(20);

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

/// 1–4 hosts, each valid.
pub fn valid_hosts(hosts: &[String]) -> bool {
    !hosts.is_empty() && hosts.len() <= 4 && hosts.iter().all(|h| valid_host(h))
}

/// A Kubernetes name: lowercase letters, digits and dashes, so it is safe inside a shell command.
pub fn valid_kube_name(s: &str) -> bool {
    !s.is_empty()
        && s.len() <= 63
        && !s.starts_with('-')
        && !s.ends_with('-')
        && s.chars()
            .all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || c == '-')
}

/// Apps opened from Finder get a minimal PATH, so prefer the system ssh by its full path.
/// PITWALL_SSH names another one (tests use a fake).
pub(crate) fn ssh_path() -> String {
    if let Some(p) = std::env::var_os("PITWALL_SSH").filter(|p| !p.is_empty()) {
        return p.to_string_lossy().into_owned();
    }
    if Path::new("/usr/bin/ssh").exists() {
        "/usr/bin/ssh".into()
    } else {
        "ssh".into()
    }
}

/// A program run without a console window: on Windows, a GUI app that starts ssh or gh
/// would otherwise flash a terminal on every poll.
pub(crate) fn quiet_command(program: &str) -> Command {
    #[allow(unused_mut)]
    let mut cmd = Command::new(program);
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        cmd.creation_flags(CREATE_NO_WINDOW);
    }
    cmd
}

/// ssh to a host, non-interactive and with short keepalives. Where the ssh supports it,
/// calls share one connection for two minutes; Windows' OpenSSH has no connection sharing.
pub(crate) fn ssh_command(host: &str, command: &str) -> Command {
    let mut cmd = quiet_command(&ssh_path());
    cmd.args([
        "-o",
        "BatchMode=yes",
        "-o",
        "ConnectTimeout=4",
        "-o",
        "ServerAliveInterval=5",
        "-o",
        "ServerAliveCountMax=2",
    ]);
    if cfg!(unix) {
        cmd.args([
            "-o",
            "ControlMaster=auto",
            "-o",
            "ControlPath=/tmp/pitwall-%C",
            "-o",
            "ControlPersist=120",
        ]);
    }
    cmd.args([host, command]);
    cmd
}

/// Run a command on a host over SSH, with a hard time limit: a host that accepts the
/// connection and then hangs must not stall polling.
pub fn run(host: &str, command: &str) -> Result<Output, String> {
    let mut child = ssh_command(host, command)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .map_err(|e| match e.kind() {
            std::io::ErrorKind::NotFound => "ssh isn't installed on this machine".to_string(),
            _ => e.to_string(),
        })?;
    let stdout = Pipe::read(child.stdout.take().expect("piped"));
    let stderr = Pipe::read(child.stderr.take().expect("piped"));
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
    // A ControlPersist master started by this call inherits the pipes and can hold them open
    // long after ssh exits, so wait only briefly for them to close and keep what arrived.
    let deadline = Instant::now() + PIPE_GRACE;
    Ok(Output {
        status,
        stdout: stdout.finish(deadline),
        stderr: stderr.finish(deadline),
    })
}

/// After ssh exits, how long to wait for its output pipes to close.
const PIPE_GRACE: Duration = Duration::from_secs(2);

/// One of the child's output pipes, read to the end on its own thread (a large snapshot
/// would otherwise fill the pipe and block ssh).
struct Pipe {
    buf: Arc<Mutex<Vec<u8>>>,
    done: mpsc::Receiver<()>,
}

impl Pipe {
    fn read(mut pipe: impl Read + Send + 'static) -> Pipe {
        let buf = Arc::new(Mutex::new(Vec::new()));
        let (tx, done) = mpsc::channel();
        let sink = buf.clone();
        std::thread::spawn(move || {
            let mut chunk = [0u8; 64 * 1024];
            loop {
                match pipe.read(&mut chunk) {
                    Ok(0) | Err(_) => break,
                    Ok(n) => sink.lock().unwrap().extend_from_slice(&chunk[..n]),
                }
            }
            let _ = tx.send(());
        });
        Pipe { buf, done }
    }

    /// What was read, once the pipe closes or the deadline passes, whichever is first.
    fn finish(self, deadline: Instant) -> Vec<u8> {
        let _ = self
            .done
            .recv_timeout(deadline.saturating_duration_since(Instant::now()));
        std::mem::take(&mut *self.buf.lock().unwrap())
    }
}

/// The last line of a command's error output: the part worth showing.
pub fn last_line(bytes: &[u8]) -> String {
    let text = String::from_utf8_lossy(bytes);
    text.trim().lines().last().unwrap_or("failed").to_string()
}

/// A target's cluster snapshot from the first host that answers: (host, JSON text).
/// `full: false` lets the script skip what rarely changes (the scale sets and node list).
pub fn snapshot(hosts: &[String], full: bool) -> Result<(String, String), String> {
    if !valid_hosts(hosts) {
        return Err("Invalid SSH host.".into());
    }
    let command = format!("FULL={}\n{REMOTE}", if full { 1 } else { 0 });
    let mut errors = Vec::new();
    for host in hosts {
        match run(host, &command) {
            Ok(o) if o.status.success() => {
                return Ok((
                    host.clone(),
                    String::from_utf8_lossy(&o.stdout).into_owned(),
                ));
            }
            Ok(o) => errors.push(format!("{host}: {}", last_line(&o.stderr))),
            Err(e) => errors.push(format!("{host}: {e}")),
        }
    }
    Err(errors.join(" · "))
}

/// The log a runner pod is writing for its running job.
pub fn live_log(hosts: &[String], namespace: &str, pod: &str) -> Result<String, String> {
    if !valid_hosts(hosts) {
        return Err("Invalid SSH host.".into());
    }
    if !valid_kube_name(namespace) || !valid_kube_name(pod) {
        return Err("Invalid pod name.".into());
    }
    let command = format!("NS={namespace} POD={pod}\n{LIVE_LOG}");
    let mut errors = Vec::new();
    for host in hosts {
        match run(host, &command) {
            Ok(o) if o.status.success() => {
                return Ok(String::from_utf8_lossy(&o.stdout).into_owned())
            }
            Ok(o) => errors.push(last_line(&o.stderr)),
            Err(e) => errors.push(format!("{host}: {e}")),
        }
    }
    Err(errors.join(" · "))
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
        assert!(!valid_hosts(&[]));
        assert!(!valid_hosts(&vec!["a".to_string(); 5]));
    }

    #[test]
    fn scripts_are_compiled_in() {
        assert!(REMOTE.contains("autoscalingrunnersets"));
        assert!(LIVE_LOG.contains("POD"));
    }
}
