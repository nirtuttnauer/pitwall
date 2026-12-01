// The targets Pitwall watches, kept as JSON in the app's config folder.

use crate::ssh::valid_host;
use serde::{Deserialize, Serialize};
use std::path::PathBuf;
use tauri::{AppHandle, Manager};

#[derive(Serialize, Deserialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct Target {
    id: String,
    name: String,
    hosts: Vec<String>,
    label: String,
    slots_per_node: Option<u32>,
    enabled: bool,
}

#[derive(Serialize, Deserialize, Default)]
pub struct Config {
    targets: Vec<Target>,
}

fn valid_label(l: &str) -> bool {
    !l.is_empty()
        && l.len() <= 64
        && l.chars().next().is_some_and(|c| c.is_ascii_alphanumeric())
        && l.chars()
            .all(|c| c.is_ascii_alphanumeric() || "._-".contains(c))
}

fn validate(config: &Config) -> Result<(), String> {
    for t in &config.targets {
        if t.name.trim().is_empty() || t.name.len() > 40 {
            return Err("Each target needs a name of up to 40 characters.".into());
        }
        if t.hosts.is_empty() || t.hosts.len() > 4 || !t.hosts.iter().all(|h| valid_host(h)) {
            return Err(format!(
                "{}: hosts must be 1–4 SSH aliases or host names.",
                t.name
            ));
        }
        if !valid_label(&t.label) {
            return Err(format!("{}: the runner label isn't valid.", t.name));
        }
        if t.slots_per_node.is_some_and(|n| n == 0 || n > 32) {
            return Err(format!("{}: bays per node must be 1–32.", t.name));
        }
    }
    Ok(())
}

pub fn config_path(app: &AppHandle) -> Result<PathBuf, String> {
    let dir = app.path().app_config_dir().map_err(|e| e.to_string())?;
    std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    Ok(dir.join("config.json"))
}

#[tauri::command]
pub fn load_config(app: AppHandle) -> Result<Config, String> {
    let path = config_path(&app)?;
    match std::fs::read_to_string(&path) {
        Ok(text) => serde_json::from_str(&text).map_err(|e| {
            // Set the damaged file aside, so the next save can't overwrite the only copy of the targets.
            let aside = path.with_extension(format!("json.damaged-{}", crate::now_ms() / 1000));
            let _ = std::fs::copy(&path, &aside);
            format!(
                "Couldn't read your targets ({e}). A copy of the file is at {}.",
                aside.display()
            )
        }),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(Config::default()),
        Err(e) => Err(e.to_string()),
    }
}

#[tauri::command]
pub fn save_config(app: AppHandle, config: Config) -> Result<(), String> {
    validate(&config)?;
    let path = config_path(&app)?;
    let tmp = path.with_extension("json.tmp");
    let text = serde_json::to_string_pretty(&config).map_err(|e| e.to_string())?;
    std::fs::write(&tmp, text).map_err(|e| e.to_string())?;
    std::fs::rename(&tmp, &path).map_err(|e| e.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn labels() {
        assert!(valid_label("pi-k3s"));
        assert!(!valid_label("-x") && !valid_label("a b") && !valid_label(""));
    }
}
