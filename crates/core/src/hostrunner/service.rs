//! Running a runner as a service: launchd on macOS, a systemd user unit on Linux, or a plain
//! process Pitwall starts again when it starts.

use super::*;

pub fn unit_name(name: &str) -> String {
    format!("pitwall-runner-{name}.service")
}

/// The systemd user unit for a runner on Linux: started with the session, restarted if it stops.
pub fn systemd_unit(dir: &str, name: &str) -> String {
    format!(
        "[Unit]
Description=GitHub Actions runner {name} (set up by Pitwall)
After=network-online.target

[Service]
ExecStart={dir}/run.sh
WorkingDirectory={dir}
KillMode=process
KillSignal=SIGTERM
TimeoutStopSec=5min
Restart=always
RestartSec=10

[Install]
WantedBy=default.target
"
    )
}

fn units_dir() -> PathBuf {
    std::env::var_os("XDG_CONFIG_HOME")
        .filter(|p| !p.is_empty())
        .map(PathBuf::from)
        .unwrap_or_else(|| home().join(".config"))
        .join("systemd")
        .join("user")
}

fn systemctl(args: &[&str]) -> Command {
    let mut c = quiet_command("systemctl");
    c.arg("--user").args(args);
    c
}

/// Starts run.sh (run.cmd) in the background, in its own process group, and returns its pid.
pub(super) fn spawn_detached(dir: &Path) -> Result<u32, String> {
    let mut cmd = if cfg!(windows) {
        let mut c = Command::new("cmd.exe");
        c.args(["/d", "/s", "/c", "run.cmd"]);
        c
    } else {
        Command::new(dir.join("run.sh"))
    };
    cmd.current_dir(dir)
        .env_remove("RUNNER_ALLOW_RUNASROOT")
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null());
    #[cfg(unix)]
    {
        use std::os::unix::process::CommandExt;
        cmd.process_group(0);
    }
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NEW_PROCESS_GROUP: u32 = 0x0000_0200;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        cmd.creation_flags(CREATE_NEW_PROCESS_GROUP | CREATE_NO_WINDOW);
    }
    let mut child = cmd.spawn().map_err(|e| e.to_string())?;
    let pid = child.id();
    // Nobody else ever waits on this child. Without a waiter a finished runner stays a zombie,
    // and `kill -0` keeps calling it alive, so status says running and resume never restarts it.
    std::thread::spawn(move || {
        let _ = child.wait();
    });
    Ok(pid)
}

pub(super) fn alive(pid: u32) -> bool {
    if cfg!(windows) {
        quiet_command("tasklist")
            .args(["/FI", &format!("PID eq {pid}"), "/NH"])
            .output()
            .is_ok_and(|o| String::from_utf8_lossy(&o.stdout).contains(&pid.to_string()))
    } else {
        quiet_command("kill")
            .args(["-0", &pid.to_string()])
            .stderr(Stdio::null())
            .status()
            .is_ok_and(|s| s.success())
    }
}

fn kill(pid: u32) {
    let _ = if cfg!(windows) {
        quiet_command("taskkill")
            .args(["/t", "/f", "/pid", &pid.to_string()])
            .output()
    } else {
        // The runner and the worker it starts are one process group (spawn_detached). The
        // shell's own kill takes "-<pid>" as that group everywhere; /usr/bin/kill may not.
        quiet_command("/bin/sh")
            .args(["-c", "kill -s TERM -- \"-$1\"", "sh", &pid.to_string()])
            .output()
    };
}

/// Runs the runner in the background: (service, pid).
pub(super) fn start_service(
    name: &str,
    dir: &Path,
    say: &mut dyn FnMut(String),
) -> Result<(String, Option<u32>), String> {
    match std::env::consts::OS {
        "macos" => {
            ok(script(dir, "svc", &["install".into()]), "svc.sh install")?;
            ok(script(dir, "svc", &["start".into()]), "svc.sh start")?;
            say("Running as a launchd service: it starts again when you log in.".into());
            return Ok(("launchd".into(), None));
        }
        "linux" => {
            let unit = units_dir().join(unit_name(name));
            let tried = std::fs::create_dir_all(units_dir())
                .map_err(|e| e.to_string())
                .and_then(|_| {
                    std::fs::write(&unit, systemd_unit(&dir.to_string_lossy(), name))
                        .map_err(|e| e.to_string())
                })
                .and_then(|_| ok(systemctl(&["daemon-reload"]), "systemctl"))
                .and_then(|_| {
                    ok(
                        systemctl(&["enable", "--now", &unit_name(name)]),
                        "systemctl",
                    )
                });
            if tried.is_ok() {
                say(format!(
                    "Running as the systemd user service {}.",
                    unit_name(name)
                ));
                return Ok(("systemd".into(), None));
            }
            let _ = std::fs::remove_file(&unit);
            say("No systemd user session here, so Pitwall runs it and starts it again whenever Pitwall starts.".into());
        }
        _ => say(
            "Running in the background: Pitwall starts it again whenever Pitwall starts.".into(),
        ),
    }
    Ok(("process".into(), Some(spawn_detached(dir)?)))
}

pub(super) fn stop_service(r: &Record, say: &mut dyn FnMut(String)) {
    let dir = Path::new(&r.dir);
    match r.service.as_str() {
        "launchd" => {
            let _ = run(script(dir, "svc", &["stop".into()]));
            if let Err(e) = ok(
                script(dir, "svc", &["uninstall".into()]),
                "svc.sh uninstall",
            ) {
                say(format!("Couldn't stop {}'s service cleanly ({e}).", r.name));
                return;
            }
        }
        "systemd" => {
            let _ = run(systemctl(&["disable", "--now", &unit_name(&r.name)]));
            let _ = std::fs::remove_file(units_dir().join(unit_name(&r.name)));
            let _ = run(systemctl(&["daemon-reload"]));
        }
        _ => {
            if let Some(pid) = r.pid.filter(|p| alive(*p)) {
                kill(pid);
            }
        }
    }
    say(format!("Stopped {}.", r.name));
}
