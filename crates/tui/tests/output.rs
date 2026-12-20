//! The TUI's one-shot output (--json, --print) through a pipe that closes early, and
//! arguments that aren't UTF-8: it exits like a normal command, never panics (exit 101).

use std::process::{Command, Stdio};

const BIN: &str = env!("CARGO_BIN_EXE_pitwall-tui");

/// Run the binary with stdout on a pipe whose reader is gone, so its writes hit a broken pipe.
fn closed_stdout(args: &[&str]) -> std::process::Output {
    let mut child = Command::new(BIN)
        .args(args)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .unwrap();
    // Drop the read end: nothing will ever read what the child writes.
    drop(child.stdout.take());
    child.wait_with_output().unwrap()
}

#[test]
fn a_closed_stdout_is_not_a_panic() {
    // A 1000x1000 --print is a megabyte: it can't finish before the pipe closes.
    for args in [
        &["--demo", "--print", "--size", "1000x1000"][..],
        &["--demo", "--json"][..],
        &["--help"][..],
    ] {
        let o = closed_stdout(args);
        assert_ne!(o.status.code(), Some(101), "{args:?} panicked: {o:?}");
        let err = String::from_utf8_lossy(&o.stderr);
        assert!(!err.contains("panicked"), "{args:?}: {err}");
    }
}

#[cfg(unix)]
#[test]
fn a_non_utf8_argument_is_a_usage_error() {
    use std::os::unix::ffi::OsStrExt;
    let o = Command::new(BIN)
        .arg(std::ffi::OsStr::from_bytes(b"\xff"))
        .stdin(Stdio::null())
        .output()
        .unwrap();
    assert_eq!(o.status.code(), Some(2), "{o:?}");
    let err = String::from_utf8_lossy(&o.stderr);
    assert!(err.contains("isn't valid UTF-8"), "{err}");
}
