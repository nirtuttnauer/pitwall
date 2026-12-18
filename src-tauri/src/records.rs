// The line-per-record files beside the config: finished jobs ("history"), the hosts' vitals
// ("health") and the local audit log ("audit"). The page owns history and health; the audit
// log is written by the CLI and the browser version too, and Settings only reads it.

use crate::config::config_path;
use serde::{Deserialize, Serialize};
use std::path::PathBuf;
use tauri::AppHandle;

/// The file behind one of the record logs. The name is checked, so the page can't reach other files.
fn log_path(app: &AppHandle, name: &str) -> Result<PathBuf, String> {
    match name {
        "history" | "health" | "audit" => Ok(config_path(app)?.with_file_name(format!("{name}.jsonl"))),
        _ => Err("Unknown log.".into()),
    }
}

/// Each line must be one JSON object on a single line, so the file stays line-delimited.
fn check_lines(lines: &[String]) -> Result<(), String> {
    if lines.len() > 100_000 {
        return Err("Too many lines.".into());
    }
    for l in lines {
        let ok = l.len() <= 20_000
            && !l.contains('\n')
            && serde_json::from_str::<serde_json::Value>(l).is_ok_and(|v| v.is_object());
        if !ok {
            return Err("Lines must be single-line JSON objects.".into());
        }
    }
    Ok(())
}

#[tauri::command]
pub fn log_load(app: AppHandle, name: String) -> Result<String, String> {
    match std::fs::read_to_string(log_path(&app, &name)?) {
        Ok(text) => Ok(text),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(String::new()),
        Err(e) => Err(e.to_string()),
    }
}

#[tauri::command]
pub fn log_append(app: AppHandle, name: String, lines: Vec<String>) -> Result<(), String> {
    use std::io::Write;
    check_lines(&lines)?;
    let mut f = std::fs::OpenOptions::new()
        .create(true)
        .append(true)
        .open(log_path(&app, &name)?)
        .map_err(|e| e.to_string())?;
    for l in &lines {
        writeln!(f, "{l}").map_err(|e| e.to_string())?;
    }
    Ok(())
}

/// Replace the whole file (used after pruning old records).
#[tauri::command]
pub fn log_save(app: AppHandle, name: String, lines: Vec<String>) -> Result<(), String> {
    check_lines(&lines)?;
    let path = log_path(&app, &name)?;
    let tmp = path.with_extension("jsonl.tmp");
    let mut text = lines.join("\n");
    if !text.is_empty() {
        text.push('\n');
    }
    std::fs::write(&tmp, text).map_err(|e| e.to_string())?;
    std::fs::rename(&tmp, &path).map_err(|e| e.to_string())
}

/// One entry of the audit log, as `src/audit.js` and the CLI's `audit.rs` document it.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct AuditEntry {
    /// Epoch milliseconds.
    pub at: i64,
    /// "server", "cli" or "desktop".
    pub source: String,
    /// "config", "action", "repo", "host-runner" or "fleet".
    pub action: String,
    /// What the change was about, or null.
    pub target: Option<String>,
    /// The specifics, an object.
    pub detail: serde_json::Value,
    /// Whether the change went through.
    pub ok: bool,
    /// The result in words, or null.
    pub message: Option<String>,
}

/// A line that is an entry: every documented field, with the right type. Anything else is a
/// damaged line (or something that isn't an audit entry at all) and is skipped.
fn parse_audit_line(line: &str) -> Option<AuditEntry> {
    let v: serde_json::Value = serde_json::from_str(line.trim()).ok()?;
    let o = v.as_object()?;
    let shaped = ["at", "source", "action", "target", "detail", "ok", "message"]
        .iter()
        .all(|k| o.contains_key(*k))
        && o["at"].is_i64()
        && o["source"].is_string()
        && o["action"].is_string()
        && (o["target"].is_string() || o["target"].is_null())
        && o["detail"].is_object()
        && o["ok"].is_boolean()
        && (o["message"].is_string() || o["message"].is_null());
    if !shaped {
        return None;
    }
    serde_json::from_value(v).ok()
}

/// The entries in a log's text, newest first, at most `limit` (0: all). Damaged lines are skipped.
fn read_audit_entries(text: &str, limit: usize) -> Vec<AuditEntry> {
    let mut entries: Vec<AuditEntry> = text.lines().filter_map(parse_audit_line).collect();
    entries.reverse();
    if limit > 0 {
        entries.truncate(limit);
    }
    entries
}

/// The audit log's latest entries, newest first, for Settings' "Recent changes". Reads only;
/// `limit` 0 is all of them.
#[tauri::command]
pub fn read_audit(app: AppHandle, limit: usize) -> Result<Vec<AuditEntry>, String> {
    let text = match std::fs::read_to_string(log_path(&app, "audit")?) {
        Ok(text) => text,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(Vec::new()),
        Err(e) => return Err(e.to_string()),
    };
    Ok(read_audit_entries(&text, limit))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn history_lines() {
        assert!(check_lines(&[r#"{"id":1,"repo":"a/b"}"#.into()]).is_ok());
        for bad in ["[1]", "not json", "{\"a\":1}\n{\"b\":2}", "\"str\""] {
            assert!(check_lines(&[bad.to_string()]).is_err(), "{bad:?}");
        }
    }

    fn audit_line(at: i64, action: &str) -> String {
        format!(
            r#"{{"at":{at},"source":"server","action":"{action}","target":null,"detail":{{}},"ok":true,"message":"ok"}}"#
        )
    }

    #[test]
    fn audit_entries_read_newest_first_with_a_limit() {
        let text = [audit_line(1, "config"), audit_line(2, "repo"), audit_line(3, "fleet")].join("\n");
        let all = read_audit_entries(&text, 0);
        assert_eq!(all.len(), 3);
        assert_eq!(all[0].action, "fleet", "the newest first");
        assert_eq!(all[0].at, 3);
        assert_eq!(all[2].action, "config");
        let two = read_audit_entries(&text, 2);
        assert_eq!(two.len(), 2);
        assert_eq!(two[0].action, "fleet");
        assert_eq!(two[1].action, "repo");
        assert!(two[0].target.is_none() && two[0].message.as_deref() == Some("ok"));
        assert!(read_audit_entries("", 20).is_empty(), "no log yet");
    }

    #[test]
    fn damaged_audit_lines_are_skipped() {
        let text = [
            "not json",
            "",
            r#"{"at":1}"#,
            "[1,2]",
            r#"{"at":"x","source":"cli","action":"repo","target":null,"detail":{},"ok":true,"message":null}"#,
            r#"{"at":1,"source":"cli","action":"repo","target":null,"detail":[],"ok":true,"message":null}"#,
            r#"{"at":1,"source":"cli","action":"repo","target":7,"detail":{},"ok":true,"message":null}"#,
            &audit_line(9, "repo"),
        ]
        .join("\n");
        let entries = read_audit_entries(&text, 20);
        assert_eq!(entries.len(), 1);
        assert_eq!(entries[0].at, 9);
        assert_eq!(entries[0].source, "server");
    }
}
