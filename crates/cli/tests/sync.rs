//! `pitwall export`, `import` and `bundle inspect` end to end: the real binary in a temp
//! folder, with no cluster or GitHub behind it.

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

/// The binary in `dir`, with `env` set (and no passphrase from the caller's own shell: each
/// test says when it has one). Stdin is null, so nothing can be asked interactively.
fn cmd_env(dir: &Path, args: &[&str], env: &[(&str, &str)]) -> Output {
    let mut c = Command::new(BIN);
    c.args(args)
        .env("PITWALL_CONFIG", dir.join("config.json"))
        .env("PITWALL_DEMO", "0")
        .env_remove("PITWALL_BUNDLE_PASSPHRASE")
        .current_dir(dir)
        .stdin(Stdio::null());
    for (k, v) in env {
        c.env(k, v);
    }
    c.output().unwrap()
}

fn ok(dir: &Path, args: &[&str]) -> String {
    ok_env(dir, args, &[])
}

fn ok_env(dir: &Path, args: &[&str], env: &[(&str, &str)]) -> String {
    let o = cmd_env(dir, args, env);
    assert!(
        o.status.success(),
        "{args:?}: {}",
        String::from_utf8_lossy(&o.stderr)
    );
    String::from_utf8_lossy(&o.stdout).to_string()
}

fn failed(dir: &Path, args: &[&str]) -> String {
    failed_env(dir, args, &[])
}

fn failed_env(dir: &Path, args: &[&str], env: &[(&str, &str)]) -> String {
    let o = cmd_env(dir, args, env);
    assert!(!o.status.success(), "{args:?} should fail: {:?}", o);
    String::from_utf8_lossy(&o.stderr).to_string()
}

/// The passphrase every encrypted test uses, through the environment.
const PASSPHRASE: &str = "pitwall test passphrase";

fn passphrase() -> [(&'static str, &'static str); 1] {
    [("PITWALL_BUNDLE_PASSPHRASE", PASSPHRASE)]
}

fn now_ms() -> i64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap()
        .as_millis() as i64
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

// ---------- Encrypted bundles ----------

#[test]
fn an_encrypted_export_then_import_round_trips() {
    let from = dir("encrypted-from");
    std::fs::write(from.join("config.json"), config().to_string()).unwrap();
    let now = now_ms();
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

    // The default name of an encrypted bundle says it is one: .json.age.
    ok_env(&from, &["export", "--encrypt"], &passphrase());
    let named: Vec<String> = std::fs::read_dir(&from)
        .unwrap()
        .filter_map(Result::ok)
        .map(|e| e.file_name().to_string_lossy().to_string())
        .filter(|n| n.starts_with("pitwall-export-") && n.ends_with(".json.age"))
        .collect();
    assert_eq!(named.len(), 1, "{named:?}");
    // age's binary format, not JSON: the bundle inside is sealed.
    let sealed = std::fs::read(from.join(&named[0])).unwrap();
    assert!(
        sealed.starts_with(b"age-encryption.org/v1\n"),
        "not an age file"
    );
    assert!(serde_json::from_slice::<Value>(&sealed).is_err());

    let to = dir("encrypted-to");
    std::fs::copy(from.join(&named[0]), to.join("bundle.json.age")).unwrap();
    let out = ok_env(
        &to,
        &["import", "bundle.json.age", "--config", "--yes"],
        &passphrase(),
    );
    assert_eq!(
        out,
        "History: 2 added, 0 already there\nHealth: 2 added, 0 already there\nConfig: written\n"
    );
    let written: Value =
        serde_json::from_str(&std::fs::read_to_string(to.join("config.json")).unwrap()).unwrap();
    assert_eq!(written["targets"][0]["id"], "pi");
    assert_eq!(lines(&to.join("history.jsonl")).len(), 2);
    assert_eq!(lines(&to.join("health.jsonl")).len(), 2);

    // Again: the inner JSON is exactly the plain bundle's, so nothing is new.
    let out = ok_env(&to, &["import", "bundle.json.age", "--yes"], &passphrase());
    assert_eq!(
        out,
        "History: 0 added, 2 already there\nHealth: 0 added, 2 already there\n\
         Config: not imported (pass --config to)\n"
    );
}

#[test]
fn a_wrong_passphrase_is_one_readable_error_and_changes_nothing() {
    let d = dir("encrypted-wrong");
    let now = now_ms();
    std::fs::write(d.join("config.json"), config().to_string()).unwrap();
    std::fs::write(
        d.join("history.jsonl"),
        format!(
            "{}\n",
            json!({"id": 1, "repo": "acme/app", "completed": now - 1000})
        ),
    )
    .unwrap();
    std::fs::write(
        d.join("health.jsonl"),
        format!("{}\n", json!({"t": now - 1000, "target": "pi"})),
    )
    .unwrap();
    ok_env(
        &d,
        &["export", "--encrypt", "--out", "bundle.json.age"],
        &passphrase(),
    );
    let before: Vec<String> = ["config.json", "history.jsonl", "health.jsonl"]
        .iter()
        .map(|f| std::fs::read_to_string(d.join(f)).unwrap())
        .collect();

    let err = failed_env(
        &d,
        &["import", "bundle.json.age", "--config", "--yes"],
        &[("PITWALL_BUNDLE_PASSPHRASE", "not the passphrase")],
    );
    assert!(err.contains("bundle.json.age"), "{err}");
    assert!(
        err.contains("wrong passphrase, or the file is damaged"),
        "{err}"
    );
    assert!(
        !err.contains(PASSPHRASE),
        "the passphrase was printed: {err}"
    );
    for (f, old) in ["config.json", "history.jsonl", "health.jsonl"]
        .iter()
        .zip(&before)
    {
        assert_eq!(
            &std::fs::read_to_string(d.join(f)).unwrap(),
            old,
            "{f} changed"
        );
    }
}

#[test]
fn a_damaged_encrypted_bundle_is_one_readable_error_and_changes_nothing() {
    let d = dir("encrypted-damaged");
    let now = now_ms();
    std::fs::write(
        d.join("history.jsonl"),
        format!(
            "{}\n",
            json!({"id": 1, "repo": "acme/app", "completed": now - 1000})
        ),
    )
    .unwrap();
    std::fs::write(
        d.join("health.jsonl"),
        format!("{}\n", json!({"t": now - 1000, "target": "pi"})),
    )
    .unwrap();
    ok_env(
        &d,
        &["export", "--encrypt", "--out", "bundle.json.age"],
        &passphrase(),
    );
    let sealed = std::fs::read(d.join("bundle.json.age")).unwrap();
    let mut corrupt = sealed.clone();
    let last = corrupt.len() - 1;
    corrupt[last] ^= 0xff;
    let before_history = std::fs::read_to_string(d.join("history.jsonl")).unwrap();
    let before_health = std::fs::read_to_string(d.join("health.jsonl")).unwrap();
    for (name, bytes) in [
        // Cut in half: still an age header, no complete payload.
        ("truncated.json.age", sealed[..sealed.len() / 2].to_vec()),
        // One flipped byte: age's authentication catches it.
        ("corrupt.json.age", corrupt),
    ] {
        std::fs::write(d.join(name), &bytes).unwrap();
        let err = failed_env(&d, &["import", name, "--yes"], &passphrase());
        assert!(err.contains(name), "{name}: {err}");
        assert!(
            err.contains("wrong passphrase, or the file is damaged"),
            "{name}: {err}"
        );
        assert_eq!(
            std::fs::read_to_string(d.join("history.jsonl")).unwrap(),
            before_history,
            "{name} changed history"
        );
        assert_eq!(
            std::fs::read_to_string(d.join("health.jsonl")).unwrap(),
            before_health,
            "{name} changed health"
        );
    }
}

#[test]
fn a_plain_bundle_still_imports_when_a_passphrase_is_set() {
    let d = dir("plain-with-passphrase");
    let now = now_ms();
    let bundle = json!({
        "v": 1,
        "at": now,
        "config": null,
        "history": [{"id": 1, "repo": "acme/app", "completed": now - 1000}],
        "health": [{"t": now - 1000, "target": "pi", "load": 0.5}],
    });
    std::fs::write(d.join("bundle.json"), bundle.to_string()).unwrap();
    // A passphrase in the environment changes nothing for a plain bundle: it isn't asked.
    let out = ok_env(&d, &["import", "bundle.json", "--yes"], &passphrase());
    assert_eq!(
        out,
        "History: 1 added, 0 already there\nHealth: 1 added, 0 already there\n\
         Config: not imported (pass --config to)\n"
    );
    assert_eq!(lines(&d.join("history.jsonl")).len(), 1);
    assert_eq!(lines(&d.join("health.jsonl")).len(), 1);
}

#[test]
fn a_dry_run_on_an_encrypted_bundle_writes_nothing() {
    let from = dir("encrypted-dry-from");
    let now = now_ms();
    std::fs::write(from.join("config.json"), config().to_string()).unwrap();
    std::fs::write(
        from.join("history.jsonl"),
        format!(
            "{}\n",
            json!({"id": 1, "repo": "acme/app", "completed": now - 1000})
        ),
    )
    .unwrap();
    std::fs::write(
        from.join("health.jsonl"),
        format!("{}\n", json!({"t": now - 1000, "target": "pi"})),
    )
    .unwrap();
    ok_env(
        &from,
        &["export", "--encrypt", "--out", "bundle.json.age"],
        &passphrase(),
    );

    let to = dir("encrypted-dry-to");
    std::fs::copy(from.join("bundle.json.age"), to.join("bundle.json.age")).unwrap();
    let out = ok_env(
        &to,
        &[
            "import",
            "bundle.json.age",
            "--config",
            "--dry-run",
            "--json",
        ],
        &passphrase(),
    );
    let dry: Value = serde_json::from_str(&out).unwrap();
    assert_eq!(dry["dryRun"], true);
    assert_eq!(dry["history"], json!({"added": 1, "present": 0}));
    assert_eq!(dry["health"], json!({"added": 1, "present": 0}));
    assert_eq!(dry["config"], json!({"written": false, "wouldWrite": true}));
    for f in ["config.json", "history.jsonl", "health.jsonl"] {
        assert!(!to.join(f).exists(), "a dry run wrote {f}");
    }
}

#[test]
fn encrypt_without_a_passphrase_source_is_one_readable_error() {
    let d = dir("encrypted-none");
    let err = failed(&d, &["export", "--encrypt", "--out", "bundle.json.age"]);
    assert!(err.contains("PITWALL_BUNDLE_PASSPHRASE"), "{err}");
    assert!(!d.join("bundle.json.age").exists());
    // The same when importing an encrypted bundle.
    std::fs::write(
        d.join("bundle.json.age"),
        b"age-encryption.org/v1\nnot really",
    )
    .unwrap();
    let err = failed(&d, &["import", "bundle.json.age"]);
    assert!(err.contains("PITWALL_BUNDLE_PASSPHRASE"), "{err}");
}

// ---------- Inspecting a bundle ----------

#[test]
fn bundle_inspect_summarizes_and_writes_nothing() {
    let d = dir("inspect");
    let now = now_ms();
    let bundle = json!({
        "v": 1,
        "at": now,
        "config": config(),
        "history": [
            {"id": 1, "repo": "acme/app", "completed": now - 86_400_000},
            {"id": 2, "repo": "acme/web", "completed": now - 1000},
        ],
        "health": [
            {"t": now - 86_400_000, "target": "pi", "load": 0.5},
            {"t": now - 1000, "target": "pi", "temp": 48},
        ],
    });
    std::fs::write(d.join("bundle.json"), bundle.to_string()).unwrap();

    // --json is the summary document, and nothing is written beside it.
    let out = ok(&d, &["bundle", "inspect", "bundle.json", "--json"]);
    let doc: Value = serde_json::from_str(&out).unwrap();
    assert_eq!(doc["v"], 1);
    assert_eq!(
        doc["config"]["targets"],
        json!([{"id": "pi", "name": "Pi"}])
    );
    assert_eq!(doc["history"]["count"], 2);
    assert_eq!(doc["history"]["repos"], 2);
    assert_eq!(doc["health"]["count"], 2);
    assert_eq!(doc["health"]["targets"], 1);
    for f in ["config.json", "history.jsonl", "health.jsonl"] {
        assert!(!d.join(f).exists(), "inspect wrote {f}");
    }

    // The text names the file and each part.
    let out = ok(&d, &["bundle", "inspect", "bundle.json"]);
    assert!(out.starts_with("bundle.json (v1, "), "{out}");
    assert!(out.contains("Config: 1 target (pi \"Pi\")"), "{out}");
    assert!(out.contains("History: 2 records, 2 repos, "), "{out}");
    assert!(out.contains("Health: 2 samples, 1 target, "), "{out}");

    // A missing or damaged file is one readable error.
    let err = failed(&d, &["bundle", "inspect", "nope.json"]);
    assert!(err.contains("nope.json"), "{err}");
    std::fs::write(d.join("bad.json"), "{nope").unwrap();
    let err = failed(&d, &["bundle", "inspect", "bad.json"]);
    assert!(err.contains("isn't a Pitwall export"), "{err}");

    // Encrypted: the same kind of bundle, sealed, reads with the passphrase.
    std::fs::write(d.join("config.json"), config().to_string()).unwrap();
    std::fs::write(
        d.join("history.jsonl"),
        format!(
            "{}\n",
            json!({"id": 1, "repo": "acme/app", "completed": now - 1000})
        ),
    )
    .unwrap();
    std::fs::write(
        d.join("health.jsonl"),
        format!("{}\n", json!({"t": now - 1000, "target": "pi"})),
    )
    .unwrap();
    ok_env(
        &d,
        &["export", "--encrypt", "--out", "sealed.json.age"],
        &passphrase(),
    );
    let out = ok_env(
        &d,
        &["bundle", "inspect", "sealed.json.age", "--json"],
        &passphrase(),
    );
    let doc: Value = serde_json::from_str(&out).unwrap();
    assert_eq!(doc["history"]["count"], 1);
    assert_eq!(doc["health"]["count"], 1);
    // A wrong passphrase is the import's error, and nothing is written.
    let before = std::fs::read_to_string(d.join("history.jsonl")).unwrap();
    let err = failed_env(
        &d,
        &["bundle", "inspect", "sealed.json.age"],
        &[("PITWALL_BUNDLE_PASSPHRASE", "not the passphrase")],
    );
    assert!(
        err.contains("wrong passphrase, or the file is damaged"),
        "{err}"
    );
    assert_eq!(
        std::fs::read_to_string(d.join("history.jsonl")).unwrap(),
        before
    );
}

#[test]
fn the_demo_bundle_inspects() {
    let d = dir("inspect-demo");
    let out = ok(&d, &["--demo", "bundle", "inspect"]);
    assert!(out.contains("Config: none"), "{out}");
    assert!(out.contains("History: "), "{out}");
    assert!(!out.contains("History: none"), "{out}");
    // The demo bundle goes through a temporary file, not this folder.
    assert_eq!(std::fs::read_dir(&d).unwrap().count(), 0);
    // And --json is the same document as any other bundle's.
    let out = ok(&d, &["--demo", "bundle", "inspect", "--json"]);
    let doc: Value = serde_json::from_str(&out).unwrap();
    assert_eq!(doc["config"], Value::Null);
    assert!(doc["history"]["count"].as_u64().unwrap() > 0);
}
