//! stdout that a pipe can cut, and arguments that aren't UTF-8: the binary exits like a
//! normal command, never panics (a panic would be exit 101).

use std::process::{Command, Stdio};

const BIN: &str = env!("CARGO_BIN_EXE_pitwall");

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
    // The export is bigger than a pipe's buffer, so it can't finish before the pipe closes.
    for args in [
        &["--demo", "export", "--json"][..],
        &["--demo", "status"][..],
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
