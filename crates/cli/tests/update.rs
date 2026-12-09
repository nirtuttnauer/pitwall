//! `pitwall update` end to end against a pretend GitHub: a newer release whose archives hold
//! stand-in binaries, installed over a copy of pitwall (and a pitwall-tui beside it).

use pitwall_core::release;
use serde_json::json;
use std::collections::HashMap;
use std::io::{BufRead, BufReader, Write};
use std::net::TcpListener;
use std::path::{Path, PathBuf};
use std::process::{Command, Output};
use std::sync::{Arc, Mutex};

const BIN: &str = env!("CARGO_BIN_EXE_pitwall");

/// Serves `files` by path, and /repos/<REPO>/releases/latest from `release`.
fn github(files: Arc<Mutex<HashMap<String, Vec<u8>>>>) -> String {
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    let base = format!("http://{}", listener.local_addr().unwrap());
    std::thread::spawn(move || {
        for stream in listener.incoming().flatten() {
            let mut reader = BufReader::new(stream.try_clone().unwrap());
            let mut line = String::new();
            if reader.read_line(&mut line).is_err() {
                continue;
            }
            loop {
                let mut h = String::new();
                if reader.read_line(&mut h).unwrap_or(0) == 0 || h == "\r\n" {
                    break;
                }
            }
            let path = line.split_whitespace().nth(1).unwrap_or("").to_string();
            let body = files.lock().unwrap().get(&path).cloned();
            let mut s = stream;
            let (status, body) = match body {
                Some(b) => ("200 OK", b),
                None => ("404 Not Found", b"{}".to_vec()),
            };
            let _ = write!(
                s,
                "HTTP/1.1 {status}\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
                body.len()
            );
            let _ = s.write_all(&body);
        }
    });
    base
}

/// A shell script standing in for a newer binary: it prints its name and 9.9.9.
fn stand_in(dir: &Path, bin: &str) -> Vec<u8> {
    let platform = release::platform().unwrap();
    let inner = format!("{bin}-{platform}");
    let work = dir.join(format!("build-{bin}"));
    std::fs::create_dir_all(&work).unwrap();
    std::fs::write(
        work.join(&inner),
        format!("#!/bin/sh\necho '{bin} 9.9.9'\n"),
    )
    .unwrap();
    let archive = work.join("out.tar.gz");
    let ok = Command::new("tar")
        .arg("czf")
        .arg(&archive)
        .arg("-C")
        .arg(&work)
        .arg(&inner)
        .status()
        .unwrap()
        .success();
    assert!(ok);
    std::fs::read(archive).unwrap()
}

struct Setup {
    dir: PathBuf,
    base: String,
    files: Arc<Mutex<HashMap<String, Vec<u8>>>>,
    pitwall: PathBuf,
    tui: PathBuf,
}

fn setup(name: &str) -> Option<Setup> {
    if !cfg!(unix) || release::platform().is_none() {
        return None;
    }
    let dir = std::env::temp_dir().join(format!("pitwall-update-{name}-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&dir);
    let bin_dir = dir.join("bin");
    std::fs::create_dir_all(&bin_dir).unwrap();
    let pitwall = bin_dir.join("pitwall");
    std::fs::copy(BIN, &pitwall).unwrap();
    let tui = bin_dir.join("pitwall-tui");
    std::fs::write(&tui, "#!/bin/sh\necho 'pitwall-tui old'\n").unwrap();
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        std::fs::set_permissions(&tui, std::fs::Permissions::from_mode(0o755)).unwrap();
    }

    let files = Arc::new(Mutex::new(HashMap::new()));
    let base = github(files.clone());
    let mut assets = vec![];
    for bin in ["pitwall", "pitwall-tui"] {
        let name = release::archive_name(bin).unwrap();
        let bytes = stand_in(&dir, bin);
        let sum = format!("{}  {name}\n", release::sha256_hex(&bytes));
        let mut f = files.lock().unwrap();
        f.insert(format!("/dl/{name}"), bytes);
        f.insert(format!("/dl/{name}.sha256"), sum.into_bytes());
        assets.push(json!({ "name": name, "browser_download_url": format!("{base}/dl/{name}") }));
        assets.push(json!({ "name": format!("{name}.sha256"), "browser_download_url": format!("{base}/dl/{name}.sha256") }));
    }
    files.lock().unwrap().insert(
        format!("/repos/{}/releases/latest", release::REPO),
        json!({ "tag_name": "v9.9.9", "html_url": "https://example.com/v9.9.9", "body": "", "assets": assets })
            .to_string()
            .into_bytes(),
    );
    Some(Setup {
        dir,
        base,
        files,
        pitwall,
        tui,
    })
}

fn run(s: &Setup, exe: &Path, args: &[&str]) -> Output {
    Command::new(exe)
        .args(args)
        .env("PITWALL_GITHUB_API", &s.base)
        .output()
        .unwrap()
}

fn stdout(o: &Output) -> String {
    String::from_utf8_lossy(&o.stdout).into_owned()
}

#[test]
fn check_says_a_newer_release_is_out() {
    let Some(s) = setup("check") else { return };
    let o = run(&s, &s.pitwall, &["update", "--check", "--json"]);
    assert!(o.status.success(), "{o:?}");
    let v: serde_json::Value = serde_json::from_str(&stdout(&o)).unwrap();
    assert_eq!(v["latest"], "9.9.9");
    assert_eq!(v["update_available"], true);
    assert_eq!(v["current"], env!("CARGO_PKG_VERSION"));
    // Nothing installed by a check.
    assert!(stdout(&run(&s, &s.pitwall, &["version"])).contains(env!("CARGO_PKG_VERSION")));
    let _ = std::fs::remove_dir_all(&s.dir);
}

#[test]
fn update_refuses_without_yes_when_not_at_a_terminal() {
    let Some(s) = setup("ask") else { return };
    let o = run(&s, &s.pitwall, &["update"]);
    assert!(!o.status.success());
    assert!(
        String::from_utf8_lossy(&o.stderr).contains("--yes"),
        "{o:?}"
    );
    let _ = std::fs::remove_dir_all(&s.dir);
}

#[test]
fn update_installs_pitwall_and_the_tui_beside_it() {
    let Some(s) = setup("install") else { return };
    let o = run(&s, &s.pitwall, &["update", "--yes"]);
    assert!(o.status.success(), "{o:?}");
    assert!(stdout(&o).contains("to 9.9.9"), "{}", stdout(&o));
    assert_eq!(stdout(&run(&s, &s.pitwall, &[])).trim(), "pitwall 9.9.9");
    assert_eq!(stdout(&run(&s, &s.tui, &[])).trim(), "pitwall-tui 9.9.9");
    let _ = std::fs::remove_dir_all(&s.dir);
}

#[test]
fn a_bad_checksum_installs_nothing() {
    let Some(s) = setup("checksum") else { return };
    let name = release::archive_name("pitwall-tui").unwrap();
    s.files.lock().unwrap().insert(
        format!("/dl/{name}.sha256"),
        format!("{}  {name}\n", "0".repeat(64)).into_bytes(),
    );
    let o = run(&s, &s.pitwall, &["update", "--yes"]);
    assert!(!o.status.success());
    assert!(
        String::from_utf8_lossy(&o.stderr).contains("doesn't match its checksum"),
        "{o:?}"
    );
    // Not even pitwall, whose own archive was fine: everything is checked before anything moves.
    assert!(stdout(&run(&s, &s.pitwall, &["version"])).contains(env!("CARGO_PKG_VERSION")));
    assert_eq!(stdout(&run(&s, &s.tui, &[])).trim(), "pitwall-tui old");
    let _ = std::fs::remove_dir_all(&s.dir);
}

#[test]
fn up_to_date_says_so() {
    let Some(s) = setup("current") else { return };
    s.files.lock().unwrap().insert(
        format!("/repos/{}/releases/latest", release::REPO),
        json!({ "tag_name": format!("v{}", env!("CARGO_PKG_VERSION")), "assets": [] })
            .to_string()
            .into_bytes(),
    );
    let o = run(&s, &s.pitwall, &["update", "--yes"]);
    assert!(o.status.success(), "{o:?}");
    assert!(
        stdout(&o).contains("is the latest release"),
        "{}",
        stdout(&o)
    );
    let _ = std::fs::remove_dir_all(&s.dir);
}
