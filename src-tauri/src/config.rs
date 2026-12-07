// The targets Pitwall watches, kept as JSON in the app's config folder. The format, its
// checks and the safe load/save are in the shared core (crates/core/src/config.rs), so the
// terminal UI reads the same file the same way.

use pitwall_core::config::{self, Config};
use std::path::PathBuf;
use tauri::{AppHandle, Manager};

pub fn config_path(app: &AppHandle) -> Result<PathBuf, String> {
    let dir = app.path().app_config_dir().map_err(|e| e.to_string())?;
    std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    Ok(dir.join("config.json"))
}

#[tauri::command]
pub fn load_config(app: AppHandle) -> Result<Config, String> {
    config::load(&config_path(&app)?)
}

#[tauri::command]
pub fn save_config(app: AppHandle, config: Config) -> Result<(), String> {
    config::save(&config_path(&app)?, &config)
}
