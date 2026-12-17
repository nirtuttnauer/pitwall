//! The runners Pitwall registered here: runners.json under the runners directory.

use super::*;

/// A runner Pitwall registered here (runners.json).
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct Record {
    pub name: String,
    pub url: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub repo: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub org: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub group: Option<String>,
    #[serde(default)]
    pub labels: Vec<String>,
    pub label: String,
    #[serde(default)]
    pub watch: Vec<String>,
    pub dir: String,
    #[serde(default)]
    pub platform: String,
    #[serde(default)]
    pub version: String,
    #[serde(default)]
    pub at: i64,
    /// launchd, systemd or process.
    pub service: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub pid: Option<u32>,
}

/// The runners in runners.json; anything malformed is left out.
pub fn parse_records(text: &str) -> Vec<Record> {
    let raw: Value = serde_json::from_str(text).unwrap_or(Value::Null);
    raw["runners"]
        .as_array()
        .map(|a| {
            a.iter()
                .filter_map(|r| serde_json::from_value::<Record>(r.clone()).ok())
                .filter(|r| {
                    valid_name(&r.name)
                        && valid_label(&r.label)
                        && matches!(r.service.as_str(), "launchd" | "systemd" | "process")
                })
                .collect()
        })
        .unwrap_or_default()
}

/// Where the runners live: $PITWALL_RUNNERS, else ~/.pitwall/runners.
pub fn base_dir() -> PathBuf {
    if let Some(p) = std::env::var_os("PITWALL_RUNNERS").filter(|p| !p.is_empty()) {
        return PathBuf::from(p);
    }
    home().join(".pitwall").join("runners")
}

pub(super) fn home() -> PathBuf {
    std::env::var_os(if cfg!(windows) { "USERPROFILE" } else { "HOME" })
        .filter(|p| !p.is_empty())
        .map(PathBuf::from)
        .unwrap_or_else(|| PathBuf::from("."))
}

pub fn records() -> Vec<Record> {
    let file = base_dir().join("runners.json");
    let Ok(text) = std::fs::read_to_string(&file) else {
        return Vec::new();
    };
    if !serde_json::from_str::<Value>(&text).is_ok_and(|v| v["runners"].is_array()) {
        // Set the damaged file aside, so the next save can't overwrite the only copy.
        let aside = file.with_extension(format!("json.damaged-{}", crate::now_ms() / 1000));
        let _ = std::fs::rename(&file, &aside);
        eprintln!(
            "Couldn't read {}. A copy is at {}; starting with no runners.",
            file.display(),
            aside.display()
        );
        return Vec::new();
    }
    parse_records(&text)
}

pub(super) fn save_records(list: &[Record]) -> Result<(), String> {
    let base = base_dir();
    std::fs::create_dir_all(&base).map_err(|e| e.to_string())?;
    let file = base.join("runners.json");
    let tmp = base.join("runners.json.tmp");
    let text =
        serde_json::to_string_pretty(&json!({ "runners": list })).map_err(|e| e.to_string())?;
    std::fs::write(&tmp, text).map_err(|e| e.to_string())?;
    std::fs::rename(&tmp, &file).map_err(|e| e.to_string())
}
