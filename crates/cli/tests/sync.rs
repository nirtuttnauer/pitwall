//! `pitwall export` and `pitwall import` end to end: the real binary in a temp folder, with
//! no cluster or GitHub behind it.

use serde_json::{json, Value};
use std::path::{Path, PathBuf};
use std::process::{Command, Output, Stdio};

const BIN: &str = env!("CARGO_BIN_EXE_pitwall");

fn dir(name: &str) -> PathBuf {
    let dir = std::env::temp_dir().join(format!("pitwall-sync-e2e-{name}-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&dir);
    std::fs::create_dir_all(&dir).unwrap();
    dir
}

fn cmd(dir: &Path, args: &[&str]) -> Output {
    Command::new(BIN)
        .args(args)
        .env("PITWALL_CONFIG", dir.join("config.json"))
        .env("PITWALL_DEMO", "0")
        .current_dir(dir)
        .stdin(Stdio::null())
        .output()
        .unwrap()
}

fn ok(dir: &Path, args: &[&str]) -> String {
    let o = cmd(dir, args);
    assert!(
        o.status.success(),
        "{args:?}: {}",
        String::from_utf8_lossy(&o.stderr)
    );
    String::from_utf8_lossy(&o.stdout).to_string()
}

fn failed(dir: &Path, args: &[&str]) -> String {
    let o = cmd(dir, args);
    assert!(!o.status.success(), "{args:?} should fail: {:?}", o);
    String::from_utf8_lossy(&o.stderr).to_string()
}

fn lines(path: &Path) -> Vec<Value> {
    std::fs::read_to_string(path)
        .unwrap_or_default()
        .lines()
        .map(|l| serde_json::from_str(l).unwrap())
        .collect()
}

fn config() -> Value {
    json!({"targets": [{ "id": "pi", "name": "Pi", "hosts": ["tuttnpi"], "label": "pi-k3s",
                         "slotsPerNode": null, "enabled": true }]})
}

#[test]
fn export_then_import_round_trips_and_merges() {
    let from = dir("from");
    std::fs::write(from.join("config.json"), config().to_string()).unwrap();
    let now = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap()
        .as_millis() as i64;
    std::fs::write(
        from.join("history.jsonl"),
        format!(
            "{}\n{}\n",
            json!({"id": 1, "repo": "acme/app", "name": "tests", "completed": now - 1000}),
            json!({"id": 2, "repo": "acme/app", "name": "lint", "completed": now - 2000})
        ),
    )
    .unwrap();
    std::fs::write(
        from.join("health.jsonl"),
        format!(
            "{}\n{}\n",
            json!({"t": now - 60_000, "target": "pi", "load": 0.5}),
            json!({"t": now - 120_000, "target": "pi", "temp": 48})
        ),
    )
    .unwrap();

    // Default name: pitwall-export-YYYY-MM-DD.json in this folder.
    ok(&from, &["export"]);
    let named: Vec<_> = std::fs::read_dir(&from)
        .unwrap()
        .filter_map(Result::ok)
        .map(|e| e.file_name().to_string_lossy().to_string())
        .filter(|n| n.starts_with("pitwall-export-") && n.ends_with(".json"))
        .collect();
    assert_eq!(named.len(), 1, "{named:?}");
    assert_eq!(named[0].len(), "pitwall-export-YYYY-MM-DD.json".len());

    // Or a chosen file.
    ok(&from, &["export", "--out", "bundle.json"]);
    let bundle: Value =
        serde_json::from_str(&std::fs::read_to_string(from.join("bundle.json")).unwrap()).unwrap();
    assert_eq!(bundle["v"], 1);
    assert_eq!(bundle["config"], config());
    assert_eq!(bundle["history"].as_array().unwrap().len(), 2);
    assert_eq!(bundle["health"].as_array().unwrap().len(), 2);

    let to = dir("to");
    std::fs::copy(from.join("bundle.json"), to.join("bundle.json")).unwrap();
    let out = ok(&to, &["import", "bundle.json", "--config", "--yes"]);
    assert_eq!(
        out,
        "History: 2 added, 0 already there\nHealth: 2 added, 0 already there\nConfig: written\n"
    );
    let written: Value =
        serde_json::from_str(&std::fs::read_to_string(to.join("config.json")).unwrap()).unwrap();
    assert_eq!(written["targets"][0]["id"], "pi");
    assert_eq!(lines(&to.join("history.jsonl")).len(), 2);
    assert_eq!(lines(&to.join("health.jsonl")).len(), 2);

    // Again: everything is already there, and without --config the config is left alone.
    let out = ok(&to, &["import", "bundle.json", "--yes"]);
    assert_eq!(
        out,
        "History: 0 added, 2 already there\nHealth: 0 added, 2 already there\n\
         Config: not imported (pass --config to)\n"
    );

    // --config without --yes refuses at a non-terminal, and writes nothing at all.
    let before = std::fs::read_to_string(to.join("config.json")).unwrap();
    let err = failed(&to, &["import", "bundle.json", "--config"]);
    assert!(err.contains("add --yes"), "{err}");
    assert_eq!(
        std::fs::read_to_string(to.join("config.json")).unwrap(),
        before
    );
}

#[test]
fn a_damaged_bundle_is_one_readable_error_and_changes_nothing() {
    let d = dir("damaged");
    std::fs::write(
        d.join("history.jsonl"),
        "{\"id\":1,\"repo\":\"a\",\"completed\":1}\n",
    )
    .unwrap();
    std::fs::write(d.join("health.jsonl"), "{\"t\":1,\"target\":\"pi\"}\n").unwrap();
    let cases = [
        ("{nope", "isn't a Pitwall export"),
        (
            r#"{"v":2,"history":[],"health":[]}"#,
            "this pitwall reads version 1",
        ),
        (
            r#"{"v":1,"history":{},"health":[]}"#,
            "\"history\" should be a list",
        ),
        (
            r#"{"v":1,"history":[{"repo":"a"}],"health":[]}"#,
            "has no id",
        ),
        (
            r#"{"v":1,"history":[],"health":[],"config":{"targets":[{"id":"x","name":"","hosts":[],"label":"","enabled":true}]}}"#,
            "config isn't valid",
        ),
    ];
    for (i, (text, why)) in cases.iter().enumerate() {
        let file = format!("bad-{i}.json");
        std::fs::write(d.join(&file), text).unwrap();
        let err = failed(&d, &["import", &file, "--config", "--yes"]);
        assert!(err.contains(why), "{why}: {err}");
        assert_eq!(
            std::fs::read_to_string(d.join("history.jsonl")).unwrap(),
            "{\"id\":1,\"repo\":\"a\",\"completed\":1}\n"
        );
        assert_eq!(
            std::fs::read_to_string(d.join("health.jsonl")).unwrap(),
            "{\"t\":1,\"target\":\"pi\"}\n"
        );
        assert!(!d.join("config.json").exists(), "{file} wrote a config");
    }
}

#[test]
fn a_dry_run_import_writes_nothing_and_a_real_one_agrees() {
    let d = dir("dry-run");
    let now = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap()
        .as_millis() as i64;
    let bundle = json!({
        "v": 1,
        "at": now,
        "config": config(),
        "history": [{"id": 1, "repo": "acme/app", "name": "tests", "completed": now - 1000}],
        "health": [{"t": now - 60_000, "target": "pi", "load": 0.5}],
    });
    std::fs::write(d.join("bundle.json"), bundle.to_string()).unwrap();

    // --json says dryRun, and no file appears.
    let out = ok(&d, &["import", "bundle.json", "--dry-run", "--json"]);
    let dry: Value = serde_json::from_str(&out).unwrap();
    assert_eq!(dry["dryRun"], true);
    assert_eq!(
        dry["config"],
        json!({"written": false, "wouldWrite": false})
    );
    for f in ["config.json", "history.jsonl", "health.jsonl"] {
        assert!(!d.join(f).exists(), "a dry run wrote {f}");
    }

    // --config asks nothing (stdin is null, so a real import would refuse) and writes nothing.
    let out = ok(&d, &["import", "bundle.json", "--config", "--dry-run"]);
    assert_eq!(
        out,
        "History: 1 added, 0 already there\nHealth: 1 added, 0 already there\n\
         Config: would be written (--dry-run)\nNothing written (--dry-run).\n"
    );
    for f in ["config.json", "history.jsonl", "health.jsonl"] {
        assert!(!d.join(f).exists(), "a dry run wrote {f}");
    }

    // The real import right after reports the same counts.
    let out = ok(
        &d,
        &["import", "bundle.json", "--config", "--yes", "--json"],
    );
    let real: Value = serde_json::from_str(&out).unwrap();
    assert_eq!(real["dryRun"], false);
    assert_eq!(real["history"], dry["history"]);
    assert_eq!(real["health"], dry["health"]);
    assert_eq!(real["config"], json!({"written": true}));
    assert_eq!(lines(&d.join("history.jsonl")).len(), 1);
    assert_eq!(lines(&d.join("health.jsonl")).len(), 1);
}

#[test]
fn the_demo_exports_and_refuses_to_import() {
    let d = dir("demo");
    let out = ok(&d, &["--demo", "export", "--json"]);
    let bundle: Value = serde_json::from_str(&out).unwrap();
    assert_eq!(bundle["v"], 1);
    assert!(bundle["config"].is_null());
    assert!(!bundle["history"].as_array().unwrap().is_empty());
    // A missing config.json and no history or health files is still an export.
    let out = ok(&d, &["export", "--out", "-"]);
    assert_eq!(
        serde_json::from_str::<Value>(&out).unwrap()["config"],
        Value::Null
    );
    // The demo changes nothing, and an import is a change.
    std::fs::write(d.join("bundle.json"), out).unwrap();
    let err = failed(&d, &["--demo", "import", "bundle.json", "--yes"]);
    assert!(err.contains("This is the demo"), "{err}");
}
