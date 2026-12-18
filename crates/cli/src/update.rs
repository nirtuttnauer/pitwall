//! `pitwall update`: say whether a newer release is out, and install it in place of this
//! binary (and of pitwall-tui, when it sits beside it), after checking its checksum.

use pitwall_core::release::{self, Release};
use serde_json::{json, Value};
use std::path::{Path, PathBuf};

pub fn run(check_only: bool, yes: bool, as_json: bool) -> Result<(), String> {
    let latest = release::latest()?;
    let newer = latest.is_newer();
    if check_only || !newer {
        let v = summary(&latest, newer);
        if as_json {
            crate::say(&format!(
                "{}\n",
                serde_json::to_string_pretty(&v).expect("JSON serializes")
            ))?;
        } else if newer {
            crate::say(&format!(
                "pitwall {} is out (you have {}). Run `pitwall update` to install it.\n  {}\n",
                latest.version,
                release::CURRENT,
                latest.url
            ))?;
        } else {
            crate::say(&format!(
                "pitwall {} is the latest release.\n",
                release::CURRENT
            ))?;
        }
        return Ok(());
    }

    let me = std::env::current_exe()
        .and_then(|p| p.canonicalize())
        .map_err(|e| format!("can't tell where pitwall is installed: {e}"))?;
    if from_homebrew(&me) {
        return Err(format!(
            "pitwall {} is out, and this copy came from Homebrew: run `brew upgrade pitwall` to update it.",
            latest.version
        ));
    }
    let mut targets = vec![("pitwall", me.clone())];
    if let Some(tui) = beside(&me, "pitwall-tui") {
        targets.push(("pitwall-tui", tui));
    }
    let list = targets
        .iter()
        .map(|(_, p)| p.display().to_string())
        .collect::<Vec<_>>()
        .join(" and ");
    crate::ask(
        &format!(
            "Update {list} from {} to {}",
            release::CURRENT,
            latest.version
        ),
        yes,
    )?;

    let dir = std::env::temp_dir().join(format!("pitwall-update-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&dir);
    std::fs::create_dir_all(&dir).map_err(|e| format!("{}: {e}", dir.display()))?;
    let result: Result<(), String> = (|| {
        // Fetch and check everything before replacing anything.
        let fetched = targets
            .iter()
            .map(|(bin, path)| Ok((release::fetch_binary(&latest, bin, &dir)?, path)))
            .collect::<Result<Vec<_>, String>>()?;
        for (new, path) in fetched {
            release::replace_binary(&new, path)?;
        }
        Ok(())
    })();
    let _ = std::fs::remove_dir_all(&dir);
    result?;

    let mut v = summary(&latest, true);
    v["installed"] = json!(targets
        .iter()
        .map(|(_, p)| p.display().to_string())
        .collect::<Vec<_>>());
    if as_json {
        crate::say(&format!(
            "{}\n",
            serde_json::to_string_pretty(&v).expect("JSON serializes")
        ))?;
    } else {
        crate::say(&format!(
            "Updated {list} to {}.\nWhat changed: {}\n",
            latest.version, latest.url
        ))?;
    }
    Ok(())
}

fn summary(latest: &Release, newer: bool) -> Value {
    json!({
        "current": release::CURRENT,
        "latest": latest.version,
        "update_available": newer,
        "url": latest.url,
    })
}

/// Another of our binaries in the same folder as this one.
/// Installed by Homebrew (its files live in a Cellar), which keeps track of what it put there.
fn from_homebrew(me: &Path) -> bool {
    me.components().any(|c| c.as_os_str() == "Cellar")
}

fn beside(me: &Path, bin: &str) -> Option<PathBuf> {
    let name = format!("{bin}{}", std::env::consts::EXE_SUFFIX);
    let p = me.parent()?.join(name);
    p.is_file().then_some(p)
}

#[cfg(test)]
mod homebrew_tests {
    use super::from_homebrew;
    use std::path::Path;

    #[test]
    fn spots_a_homebrew_install() {
        assert!(from_homebrew(Path::new(
            "/opt/homebrew/Cellar/pitwall/0.2.3/bin/pitwall"
        )));
        assert!(from_homebrew(Path::new(
            "/home/linuxbrew/.linuxbrew/Cellar/pitwall/0.2.3/bin/pitwall"
        )));
        assert!(!from_homebrew(Path::new("/Users/me/.cargo/bin/pitwall")));
        assert!(!from_homebrew(Path::new("/usr/local/bin/pitwall")));
    }
}
