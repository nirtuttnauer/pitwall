//! Pitwall's releases on GitHub: is there a newer one, and which of its downloads fits this
//! machine. `pitwall update` installs from here and `pitwall-tui` mentions a newer release.
//! (The desktop app updates through Tauri's updater, and the browser version asks in server.js.)
//!
//! Only published releases count: drafts and pre-releases never show up as updates.

use serde_json::Value;
use sha2::{Digest, Sha256};
use std::path::{Path, PathBuf};
use std::process::Command;
use std::time::Duration;

/// Where releases are published.
pub const REPO: &str = "nirtuttnauer/pitwall";

/// The version this build was made from (the same for every crate in the workspace).
pub const CURRENT: &str = env!("CARGO_PKG_VERSION");

/// Set PITWALL_NO_UPDATE_CHECK=1 to never ask GitHub about releases without being told to.
pub fn checks_disabled() -> bool {
    std::env::var("PITWALL_NO_UPDATE_CHECK").is_ok_and(|v| !v.is_empty() && v != "0")
}

/// One published release.
#[derive(Debug, Clone, PartialEq)]
pub struct Release {
    /// Without the leading "v".
    pub version: String,
    pub url: String,
    pub notes: String,
    pub assets: Vec<Asset>,
}

#[derive(Debug, Clone, PartialEq)]
pub struct Asset {
    pub name: String,
    pub url: String,
}

impl Release {
    pub fn from_json(v: &Value) -> Option<Release> {
        let tag = v["tag_name"].as_str()?;
        Some(Release {
            version: tag.trim_start_matches('v').to_string(),
            url: v["html_url"].as_str().unwrap_or_default().to_string(),
            notes: v["body"].as_str().unwrap_or_default().to_string(),
            assets: v["assets"]
                .as_array()
                .map(|a| {
                    a.iter()
                        .filter_map(|x| {
                            Some(Asset {
                                name: x["name"].as_str()?.to_string(),
                                url: x["browser_download_url"].as_str()?.to_string(),
                            })
                        })
                        .collect()
                })
                .unwrap_or_default(),
        })
    }

    pub fn is_newer(&self) -> bool {
        newer(&self.version, CURRENT)
    }

    pub fn asset(&self, name: &str) -> Option<&Asset> {
        self.assets.iter().find(|a| a.name == name)
    }
}

/// "1.2.3" or "1.2.3-beta.1" as numbers. A pre-release sorts before its release.
fn parse(v: &str) -> Option<(u64, u64, u64, bool)> {
    let v = v.trim().trim_start_matches('v');
    let (core, pre) = match v.split_once('-') {
        Some((c, _)) => (c, true),
        None => (v, false),
    };
    let mut it = core.split('.').map(|p| p.parse::<u64>().ok());
    let (a, b, c) = (it.next()??, it.next()??, it.next()??);
    if it.next().is_some() {
        return None;
    }
    Some((a, b, c, !pre))
}

/// Whether `latest` is a later version than `current`. Anything unreadable is not.
pub fn newer(latest: &str, current: &str) -> bool {
    match (parse(latest), parse(current)) {
        (Some(l), Some(c)) => l > c,
        _ => false,
    }
}

/// This machine's name in release downloads, as release.yml builds them. None where there
/// is no build (Intel Macs, 32-bit systems): those install with `cargo install`.
pub fn platform() -> Option<&'static str> {
    match (std::env::consts::OS, std::env::consts::ARCH) {
        ("linux", "x86_64") => Some("linux-x86_64"),
        ("linux", "aarch64") => Some("linux-arm64"),
        ("macos", "aarch64") => Some("macos-arm64"),
        ("windows", "x86_64") => Some("windows-x86_64"),
        _ => None,
    }
}

/// The download for `bin` (pitwall or pitwall-tui) on this machine.
pub fn archive_name(bin: &str) -> Option<String> {
    let ext = if cfg!(windows) { "zip" } else { "tar.gz" };
    Some(format!("{bin}-{}.{ext}", platform()?))
}

/// GitHub's API: PITWALL_GITHUB_API points it at a fake in tests.
fn api() -> String {
    crate::poller::api_base()
}

fn agent() -> &'static ureq::Agent {
    static AGENT: std::sync::OnceLock<ureq::Agent> = std::sync::OnceLock::new();
    AGENT.get_or_init(|| {
        let tls = ureq::tls::TlsConfig::builder()
            .root_certs(ureq::tls::RootCerts::PlatformVerifier)
            .build();
        ureq::Agent::config_builder()
            .http_status_as_error(false)
            .timeout_global(Some(Duration::from_secs(60)))
            .tls_config(tls)
            .user_agent(concat!("pitwall/", env!("CARGO_PKG_VERSION")))
            .build()
            .into()
    })
}

/// The latest published release. Asks without a token (60 an hour per address is plenty
/// for this), so it works before `gh auth login` too.
pub fn latest() -> Result<Release, String> {
    let url = format!("{}/repos/{REPO}/releases/latest", api());
    let mut res = agent()
        .get(&url)
        .header("Accept", "application/vnd.github+json")
        .call()
        .map_err(|e| format!("couldn't reach GitHub: {e}"))?;
    match res.status().as_u16() {
        200 => {}
        404 => return Err("no release has been published yet".into()),
        403 | 429 => return Err("GitHub's rate limit: try again in a while".into()),
        s => return Err(format!("GitHub answered {s}")),
    }
    let v: Value = res
        .body_mut()
        .read_json()
        .map_err(|e| format!("GitHub's answer: {e}"))?;
    Release::from_json(&v).ok_or("GitHub's answer had no tag".into())
}

fn download(url: &str) -> Result<Vec<u8>, String> {
    let mut res = agent()
        .get(url)
        .call()
        .map_err(|e| format!("couldn't download {url}: {e}"))?;
    if res.status().as_u16() != 200 {
        return Err(format!("{url} answered {}", res.status().as_u16()));
    }
    res.body_mut()
        .with_config()
        .limit(200 * 1024 * 1024)
        .read_to_vec()
        .map_err(|e| format!("couldn't download {url}: {e}"))
}

/// The hash in a `sha256sum` line ("<hex>  <file>"), if it is one.
pub fn parse_sha256(text: &str) -> Option<String> {
    let hex = text.split_whitespace().next()?.to_ascii_lowercase();
    (hex.len() == 64 && hex.bytes().all(|b| b.is_ascii_hexdigit())).then_some(hex)
}

pub fn sha256_hex(bytes: &[u8]) -> String {
    Sha256::digest(bytes)
        .iter()
        .map(|b| format!("{b:02x}"))
        .collect()
}

/// Download `bin`'s archive from the release, check it against its .sha256, and unpack the
/// binary into `dir`. Returns the unpacked binary's path.
pub fn fetch_binary(release: &Release, bin: &str, dir: &Path) -> Result<PathBuf, String> {
    let name = archive_name(bin).ok_or(format!(
        "there's no {bin} download for {} {}: install it with `cargo install`",
        std::env::consts::OS,
        std::env::consts::ARCH
    ))?;
    let asset = release
        .asset(&name)
        .ok_or(format!("release {} has no {name}", release.version))?;
    let sum = release.asset(&format!("{name}.sha256")).ok_or(format!(
        "release {} has no checksum for {name}",
        release.version
    ))?;
    let want = parse_sha256(&String::from_utf8_lossy(&download(&sum.url)?))
        .ok_or(format!("{name}.sha256 isn't a SHA-256 checksum"))?;
    let bytes = download(&asset.url)?;
    let got = sha256_hex(&bytes);
    if got != want {
        return Err(format!(
            "{name} doesn't match its checksum (expected {want}, got {got}): not installed"
        ));
    }
    let archive = dir.join(&name);
    std::fs::write(&archive, &bytes).map_err(|e| format!("{}: {e}", archive.display()))?;
    // tar unpacks both: GNU or BSD tar on Linux and macOS, and Windows 10+'s tar.exe reads .zip.
    let out = Command::new("tar")
        .arg("-xf")
        .arg(&archive)
        .arg("-C")
        .arg(dir)
        .output()
        .map_err(|e| format!("couldn't run tar to unpack {name}: {e}"))?;
    if !out.status.success() {
        return Err(format!(
            "couldn't unpack {name}: {}",
            String::from_utf8_lossy(&out.stderr).trim()
        ));
    }
    let exe = if cfg!(windows) { ".exe" } else { "" };
    let unpacked = dir.join(format!("{bin}-{}{exe}", platform().unwrap_or_default()));
    if !unpacked.is_file() {
        return Err(format!("{name} didn't hold {}", unpacked.display()));
    }
    Ok(unpacked)
}

/// Put `new` in place of the binary at `target`. The new file is copied beside the target
/// first so the swap is a rename on the same disk. A running program can't be overwritten on
/// Windows but can be renamed, so there the old one steps aside as `<name>.old`.
pub fn replace_binary(new: &Path, target: &Path) -> Result<(), String> {
    let dir = target.parent().ok_or("the binary has no folder")?;
    let file = target.file_name().ok_or("the binary has no name")?;
    let staged = dir.join(format!(".{}.new", file.to_string_lossy()));
    let denied = |e: std::io::Error| {
        if e.kind() == std::io::ErrorKind::PermissionDenied {
            format!(
                "can't write to {} (permission denied): run it again with the rights to change that folder, e.g. with sudo",
                dir.display()
            )
        } else {
            format!("{}: {e}", dir.display())
        }
    };
    std::fs::copy(new, &staged).map_err(denied)?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        std::fs::set_permissions(&staged, std::fs::Permissions::from_mode(0o755))
            .map_err(denied)?;
    }
    if cfg!(windows) {
        let old = dir.join(format!("{}.old", file.to_string_lossy()));
        let _ = std::fs::remove_file(&old);
        std::fs::rename(target, &old).map_err(denied)?;
    }
    std::fs::rename(&staged, target).map_err(|e| {
        let _ = std::fs::remove_file(&staged);
        denied(e)
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn versions_compare_as_numbers() {
        assert!(newer("0.10.0", "0.9.9"));
        assert!(newer("v1.0.0", "0.2.0"));
        assert!(newer("0.3.0", "0.3.0-beta.2"));
        assert!(!newer("0.3.0-beta.2", "0.3.0"));
        assert!(!newer("0.2.0", "0.2.0"));
        assert!(!newer("0.1.9", "0.2.0"));
        assert!(!newer("nightly", "0.2.0"));
        assert!(!newer("1.2", "0.2.0"));
        assert!(!newer("1.2.3.4", "0.2.0"));
    }

    #[test]
    fn reads_a_release() {
        let r = Release::from_json(&json!({
            "tag_name": "v0.3.0", "html_url": "https://github.com/x/releases/tag/v0.3.0", "body": "notes",
            "assets": [{ "name": "pitwall-linux-arm64.tar.gz", "browser_download_url": "https://dl/a" },
                       { "name": "broken" }]
        }))
        .unwrap();
        assert_eq!(r.version, "0.3.0");
        assert_eq!(r.assets.len(), 1);
        assert_eq!(
            r.asset("pitwall-linux-arm64.tar.gz").unwrap().url,
            "https://dl/a"
        );
        assert!(Release::from_json(&json!({ "message": "Not Found" })).is_none());
    }

    #[test]
    fn checksums() {
        let h = sha256_hex(b"pitwall");
        assert_eq!(h.len(), 64);
        assert_eq!(
            parse_sha256(&format!("{h}  pitwall-linux-x86_64.tar.gz\n")),
            Some(h.clone())
        );
        assert_eq!(parse_sha256(&h.to_uppercase()), Some(h));
        assert_eq!(parse_sha256("not a hash"), None);
        assert_eq!(parse_sha256(""), None);
    }

    #[test]
    fn archive_names_match_release_yml() {
        if let Some(p) = platform() {
            let n = archive_name("pitwall").unwrap();
            assert!(n.starts_with(&format!("pitwall-{p}.")));
            assert!(n.ends_with(if cfg!(windows) { ".zip" } else { ".tar.gz" }));
        }
    }

    #[test]
    fn replaces_a_binary_in_place() {
        let dir = std::env::temp_dir().join(format!("pitwall-replace-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        let (new, target) = (dir.join("fresh"), dir.join("pitwall"));
        std::fs::write(&new, "new").unwrap();
        std::fs::write(&target, "old").unwrap();
        replace_binary(&new, &target).unwrap();
        assert_eq!(std::fs::read_to_string(&target).unwrap(), "new");
        assert!(!dir.join(".pitwall.new").exists());
        let _ = std::fs::remove_dir_all(&dir);
    }
}
