//! The local audit log: one JSON object per line in audit.jsonl, beside config.json (and
//! history.jsonl). Every applied change is recorded here: a repo added or removed, a job
//! rerun or cancelled, a fleet apply, a config save, a host runner registered or removed.
//!
//! The field names and meanings are identical on both sides: src/audit.js in the repository
//! root writes the same format for the browser version.
//!
//! One line:
//!   {"at":1766000000000,"source":"cli","action":"repo","target":"pi",
//!    "detail":{"op":"add","repo":"acme/web"},"ok":true,"message":"added acme/web"}
//!
//! - at: epoch milliseconds.
//! - source: "server" (the browser version), "cli" (this CLI, including its MCP server) or
//!   "desktop" (the desktop app; nothing writes it yet).
//! - action: "config" (targets saved), "action" (a job rerun or a run cancelled), "repo" (a
//!   repo's runners added or removed on a target), "host-runner" (this machine registered as
//!   a runner, or removed) or "fleet" (one change of `fleet apply`).
//! - target: what the change was about - a target's name, a repo, a runner - or null.
//! - detail: the specifics, an object; per action: repo {op, repo}; fleet {op, repo};
//!   action {op, id}; host-runner {op, runners?}; config {targets?} or {errors}.
//! - ok: whether the change went through.
//! - message: the result in words, or null.
//!
//! `pitwall audit` reads it back, newest first; damaged lines are skipped. Writing is best
//! effort: a failed write is logged to stderr and never fails the change.

use pitwall_core::{config, now_ms};
use serde_json::{json, Value};
use std::io::Write;
use std::path::{Path, PathBuf};

/// The fields of one entry, exactly (src/audit.js has the same list).
pub const FIELDS: [&str; 7] = [
    "at", "source", "action", "target", "detail", "ok", "message",
];
/// Who made a change.
pub const SOURCES: [&str; 3] = ["server", "cli", "desktop"];
/// What kind of change it was.
pub const ACTIONS: [&str; 5] = ["config", "action", "repo", "host-runner", "fleet"];

/// The audit log that goes with a config file: same folder, like history.jsonl.
pub fn beside(config: &Path) -> PathBuf {
    config.with_file_name("audit.jsonl")
}

/// The audit log for a run: beside the config.json the CLI resolves (--config, $PITWALL_CONFIG,
/// $PITWALL_DATA/config.json, the desktop app's folder, ./config.json).
pub fn path(config_flag: Option<PathBuf>) -> PathBuf {
    beside(&config::resolve(config_flag))
}

/// One entry with every field, null where there is nothing to say.
pub fn entry(
    source: &str,
    action: &str,
    target: Option<&str>,
    detail: Value,
    ok: bool,
    message: Option<&str>,
) -> Value {
    debug_assert!(SOURCES.contains(&source), "unknown audit source {source:?}");
    debug_assert!(ACTIONS.contains(&action), "unknown audit action {action:?}");
    json!({
        "at": now_ms(),
        "source": source,
        "action": action,
        "target": target,
        "detail": detail,
        "ok": ok,
        "message": message,
    })
}

/// Append one entry as a line. Creates the folder if it is missing.
pub fn append(path: &Path, entry: &Value) -> Result<(), String> {
    let line = serde_json::to_string(entry).map_err(|e| e.to_string())?;
    if let Some(dir) = path.parent().filter(|d| !d.as_os_str().is_empty()) {
        std::fs::create_dir_all(dir).map_err(|e| format!("{}: {e}", dir.display()))?;
    }
    let mut file = std::fs::OpenOptions::new()
        .create(true)
        .append(true)
        .open(path)
        .map_err(|e| format!("{}: {e}", path.display()))?;
    writeln!(file, "{line}").map_err(|e| format!("{}: {e}", path.display()))
}

/// Append one entry, never failing: a write error goes to stderr, the change goes on.
pub fn record(path: &Path, entry: &Value) {
    if let Err(e) = append(path, entry) {
        eprintln!("pitwall: couldn't write the audit log {e}");
    }
}

/// A line that is an entry: every documented field, with the right type. Anything else is a
/// damaged line (or something that isn't an audit entry at all) and is skipped.
fn parse_line(line: &str) -> Option<Value> {
    let v: Value = serde_json::from_str(line.trim()).ok()?;
    let o = v.as_object()?;
    let shaped = FIELDS.iter().all(|k| o.contains_key(*k))
        && o["at"].is_i64()
        && o["source"].is_string()
        && o["action"].is_string()
        && (o["target"].is_string() || o["target"].is_null())
        && o["detail"].is_object()
        && o["ok"].is_boolean()
        && (o["message"].is_string() || o["message"].is_null());
    shaped.then_some(v)
}

/// The entries, newest first, at most `limit` of them (0: all). A missing file is empty;
/// damaged lines are skipped.
pub fn read(path: &Path, limit: usize) -> Vec<Value> {
    let text = std::fs::read_to_string(path).unwrap_or_default();
    let mut entries: Vec<Value> = text.lines().filter_map(parse_line).collect();
    entries.reverse();
    if limit > 0 {
        entries.truncate(limit);
    }
    entries
}

#[cfg(test)]
mod tests {
    use super::*;

    /// A fresh folder under the temp dir, removed when the test is done.
    fn temp(name: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("pitwall-audit-{name}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    fn keys(v: &Value) -> Vec<&str> {
        let mut k: Vec<&str> = v.as_object().unwrap().keys().map(String::as_str).collect();
        k.sort_unstable();
        k
    }

    #[test]
    fn an_entry_has_exactly_the_documented_fields() {
        let e = entry(
            "cli",
            "repo",
            Some("pi"),
            json!({ "op": "add", "repo": "acme/web" }),
            true,
            Some("added acme/web"),
        );
        let mut want = FIELDS.to_vec();
        want.sort_unstable();
        assert_eq!(keys(&e), want);
        assert!(e["at"].as_i64().unwrap() > 0);
        assert_eq!(e["source"], "cli");
        assert_eq!(e["action"], "repo");
        assert_eq!(e["target"], "pi");
        assert_eq!(e["detail"]["repo"], "acme/web");
        assert_eq!(e["ok"], true);
        assert_eq!(e["message"], "added acme/web");
        // A change with nothing to name still has every field.
        let e = entry("server", "config", None, json!({}), false, None);
        assert_eq!(keys(&e), want);
        assert!(e["target"].is_null() && e["message"].is_null());
        // The names both sides agree on.
        assert_eq!(SOURCES, ["server", "cli", "desktop"]);
        assert_eq!(
            ACTIONS,
            ["config", "action", "repo", "host-runner", "fleet"]
        );
    }

    #[test]
    fn appended_entries_read_back_newest_first() {
        let dir = temp("read");
        let path = dir.join("audit.jsonl");
        for (i, action) in ["config", "repo", "fleet"].iter().enumerate() {
            append(
                &path,
                &entry("cli", action, None, json!({ "i": i }), true, None),
            )
            .unwrap();
        }
        let all = read(&path, 0);
        assert_eq!(all.len(), 3);
        assert_eq!(all[0]["action"], "fleet");
        assert_eq!(all[2]["action"], "config");
        // A limit keeps the newest.
        let two = read(&path, 2);
        assert_eq!(two.len(), 2);
        assert_eq!(two[0]["action"], "fleet");
        assert_eq!(two[1]["action"], "repo");
        std::fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn a_missing_file_is_empty_and_damaged_lines_are_skipped() {
        let dir = temp("damaged");
        let path = dir.join("audit.jsonl");
        assert!(read(&path, 20).is_empty());
        std::fs::write(
            &path,
            "not json\n\n{\"at\":1}\n[1,2]\n{\"at\":\"x\",\"source\":\"cli\",\"action\":\"repo\"}\n\
             {\"at\":1,\"source\":\"cli\",\"action\":\"repo\",\"target\":null,\"detail\":{},\"ok\":true}\n",
        )
        .unwrap();
        assert!(read(&path, 20).is_empty());
        append(&path, &entry("cli", "repo", None, json!({}), true, None)).unwrap();
        let entries = read(&path, 20);
        assert_eq!(entries.len(), 1);
        assert_eq!(entries[0]["action"], "repo");
        std::fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn the_log_sits_beside_the_config() {
        assert_eq!(
            beside(Path::new("/home/me/pitwall/config.json")),
            PathBuf::from("/home/me/pitwall/audit.jsonl")
        );
        assert_eq!(
            beside(Path::new("config.json")),
            PathBuf::from("audit.jsonl")
        );
    }

    #[test]
    fn a_failed_write_is_not_fatal() {
        // A folder where the file should be: append fails, record only says so.
        let dir = temp("fail");
        let path = dir.join("audit.jsonl");
        std::fs::create_dir_all(&path).unwrap();
        assert!(append(&path, &entry("cli", "repo", None, json!({}), true, None)).is_err());
        record(&path, &entry("cli", "repo", None, json!({}), true, None));
        std::fs::remove_dir_all(&dir).unwrap();
    }
}
