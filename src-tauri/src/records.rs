// The two line-per-record files beside the config: finished jobs ("history") and the hosts'
// vitals ("health"). The page owns their contents; this side only checks and stores lines.

use crate::config::config_path;
use std::path::PathBuf;
use tauri::AppHandle;

/// The file behind one of the two record logs. The name is checked, so the page can't reach other files.
fn log_path(app: &AppHandle, name: &str) -> Result<PathBuf, String> {
    match name {
        "history" | "health" => Ok(config_path(app)?.with_file_name(format!("{name}.jsonl"))),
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
}
