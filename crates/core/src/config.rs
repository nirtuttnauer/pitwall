//! The targets Pitwall watches, kept as JSON (config.json) in the app's config folder.

use crate::gh::valid_slug;
use crate::ssh::valid_hosts;
use serde::{Deserialize, Serialize};
use std::path::{Path, PathBuf};

#[derive(Serialize, Deserialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct Target {
    pub id: String,
    pub name: String,
    /// "ssh": a Kubernetes cluster reached over SSH. "github": plain self-hosted runners, read
    /// from GitHub for the repos listed (no SSH). "gitlab": GitLab runners, read from GitLab
    /// for the repos (group/project), group and instance listed. Configs from before them are
    /// "ssh".
    #[serde(default = "ssh")]
    pub source: String,
    #[serde(default)]
    pub hosts: Vec<String>,
    /// owner/name of each repo a "github" target watches, or a GitLab project path
    /// (group/subgroup/project, up to 5 parts) for a "gitlab" one.
    #[serde(default)]
    pub repos: Vec<String>,
    /// A "gitlab" target's group path (subgroups too), whose runners are read as well. Empty
    /// means no group; at least one of repos, group and instance is needed.
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub group: String,
    /// A "gitlab" target's instance-wide runners (GET /api/v4/runners), beside its projects'
    /// and group's. Off unless set.
    #[serde(default, skip_serializing_if = "is_false")]
    pub instance: bool,
    /// A "gitlab" target's instance, like https://gitlab.com. Empty means gitlab.com.
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub host: String,
    pub label: String,
    pub slots_per_node: Option<u32>,
    pub enabled: bool,
}

fn ssh() -> String {
    "ssh".into()
}

/// For serde: leave a false flag out of the saved file, like an empty string.
fn is_false(b: &bool) -> bool {
    !*b
}

impl Target {
    /// Plain runners read from GitHub, with no cluster to reach.
    pub fn is_github(&self) -> bool {
        self.source == "github"
    }

    /// GitLab runners, read from GitLab, with no cluster to reach.
    pub fn is_gitlab(&self) -> bool {
        self.source == "gitlab"
    }

    /// The GitLab instance to ask: the configured host, or gitlab.com.
    pub fn gitlab_host(&self) -> &str {
        if self.host.is_empty() {
            "https://gitlab.com"
        } else {
            &self.host
        }
    }
}

/// owner/name.
pub fn valid_repo(r: &str) -> bool {
    r.split_once('/')
        .is_some_and(|(o, n)| valid_slug(o) && valid_slug(n))
}

/// One segment of a GitLab group or project path: 1–100 characters, starting with a letter,
/// digit or '_', then letters, digits, '.', '_' or '-'. GitLab's path rule allows a trailing
/// ".git" here, unlike a GitHub slug.
fn gitlab_segment(p: &str) -> bool {
    !p.is_empty()
        && p.len() <= 100
        && p.chars()
            .next()
            .is_some_and(|c| c.is_ascii_alphanumeric() || c == '_')
        && p.chars()
            .all(|c| c.is_ascii_alphanumeric() || "._-".contains(c))
}

/// A GitLab group path: 1–5 segments, each a slug, joined by "/" (a subgroup is just a longer
/// path). The same rule as src/config.js, checked before the path reaches a URL or a shell.
pub fn valid_gitlab_group(g: &str) -> bool {
    let parts: Vec<&str> = g.split('/').collect();
    (1..=5).contains(&parts.len()) && parts.iter().all(|p| gitlab_segment(p))
}

/// A GitLab project path, like a group path: 1–5 segments (group/subgroup/project), each a
/// slug, joined by "/". A GitHub repo stays owner/name (valid_repo).
pub fn valid_gitlab_project(r: &str) -> bool {
    let parts: Vec<&str> = r.split('/').collect();
    (1..=5).contains(&parts.len()) && parts.iter().all(|p| gitlab_segment(p))
}

/// A GitLab host: https, a host name (and maybe a port), and no path beyond "/".
/// Empty is not a host; a target with no host uses gitlab.com.
pub fn valid_gitlab_host(h: &str) -> bool {
    let Some(rest) = h.strip_prefix("https://") else {
        return false;
    };
    let rest = rest.strip_suffix('/').unwrap_or(rest);
    if rest.is_empty()
        || rest.contains(['/', '?', '#', '@'])
        || rest.chars().any(char::is_whitespace)
    {
        return false;
    }
    let (host, port) = match rest.rsplit_once(':') {
        Some((h, p)) => (h, Some(p)),
        None => (rest, None),
    };
    !host.is_empty()
        && host
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || c == '.' || c == '-')
        && port.is_none_or(|p| {
            !p.is_empty() && p.chars().all(|c| c.is_ascii_digit()) && p.parse::<u16>().is_ok()
        })
}

#[derive(Serialize, Deserialize, Default, Clone, Debug)]
pub struct Config {
    pub targets: Vec<Target>,
}

/// A runner label: letters, digits, '.', '_' and '-', starting with a letter or digit.
pub fn valid_label(l: &str) -> bool {
    !l.is_empty()
        && l.len() <= 64
        && l.chars().next().is_some_and(|c| c.is_ascii_alphanumeric())
        && l.chars()
            .all(|c| c.is_ascii_alphanumeric() || "._-".contains(c))
}

/// Every target well formed, or the first problem in words. Also used by the CLI's
/// `import --config`, which checks a bundle's config before writing it.
pub fn validate(config: &Config) -> Result<(), String> {
    for t in &config.targets {
        if t.name.trim().is_empty() || t.name.chars().count() > 40 {
            return Err("Each target needs a name of up to 40 characters.".into());
        }
        if t.is_github() || t.is_gitlab() {
            let kind = if t.is_gitlab() { "GitLab" } else { "GitHub" };
            if !t.hosts.is_empty() {
                return Err(format!("{}: a {kind} target has no SSH hosts.", t.name));
            }
            if t.is_github()
                && (t.repos.is_empty()
                    || t.repos.len() > 50
                    || !t.repos.iter().all(|r| valid_repo(r)))
            {
                return Err(format!("{}: repos must be 1–50 owner/name pairs.", t.name));
            }
            if t.is_gitlab() {
                let group = t.group.trim();
                if t.repos.len() > 50 || !t.repos.iter().all(|r| valid_gitlab_project(r)) {
                    return Err(format!(
                        "{}: repos must be up to 50 GitLab project paths (group/project).",
                        t.name
                    ));
                }
                if t.repos.is_empty() && group.is_empty() && !t.instance {
                    return Err(format!(
                        "{}: add at least one repo, a group or instance runners.",
                        t.name
                    ));
                }
                if !group.is_empty() && !valid_gitlab_group(group) {
                    return Err(format!(
                        "{}: the GitLab group must be a path like platform or platform/team, up to 5 parts.",
                        t.name
                    ));
                }
                if !t.host.is_empty() && !valid_gitlab_host(&t.host) {
                    return Err(format!(
                        "{}: the GitLab host must be an https URL with no path.",
                        t.name
                    ));
                }
            }
        } else if t.source != "ssh" {
            return Err(format!("{}: unknown source {:?}.", t.name, t.source));
        } else if !valid_hosts(&t.hosts) {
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

/// The targets in a config file; none when it doesn't exist yet. A damaged file is copied
/// aside first, so the next save can't overwrite the only copy of the targets.
pub fn load(path: &Path) -> Result<Config, String> {
    match std::fs::read_to_string(path) {
        Ok(text) => serde_json::from_str(&text).map_err(|e| {
            let aside = path.with_extension(format!("json.damaged-{}", crate::now_ms() / 1000));
            let _ = std::fs::copy(path, &aside);
            format!(
                "Couldn't read your targets ({e}). A copy of the file is at {}.",
                aside.display()
            )
        }),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(Config::default()),
        Err(e) => Err(e.to_string()),
    }
}

/// Check the targets, then write them through a temporary file so a crash can't leave half a file.
pub fn save(path: &Path, config: &Config) -> Result<(), String> {
    validate(config)?;
    let tmp = path.with_extension("json.tmp");
    let text = serde_json::to_string_pretty(config).map_err(|e| e.to_string())?;
    std::fs::write(&tmp, text).map_err(|e| e.to_string())?;
    std::fs::rename(&tmp, path).map_err(|e| e.to_string())
}

/// Which config.json to read: `flag` (a --config option), else $PITWALL_CONFIG, else
/// $PITWALL_DATA/config.json, else the desktop app's when it exists, else ./config.json.
/// The terminal UI and the `pitwall` CLI look in the same places.
pub fn resolve(flag: Option<PathBuf>) -> PathBuf {
    let env = |k: &str| {
        std::env::var_os(k)
            .filter(|v| !v.is_empty())
            .map(PathBuf::from)
    };
    flag.or_else(|| env("PITWALL_CONFIG"))
        .or_else(|| env("PITWALL_DATA").map(|d| d.join("config.json")))
        .or_else(|| desktop_config_path().filter(|p| p.exists()))
        .unwrap_or_else(|| PathBuf::from("config.json"))
}

/// The desktop app's identifier (src-tauri/tauri.conf.json), which names its config folder.
const APP_ID: &str = "dev.pitwall.desktop";

/// Where the desktop app keeps its config.json, so the terminal UI can read the same targets:
/// ~/Library/Application Support/<id> on macOS, %APPDATA%\<id> on Windows,
/// $XDG_CONFIG_HOME (or ~/.config)/<id> elsewhere.
fn desktop_config_path() -> Option<PathBuf> {
    let home = std::env::var_os("HOME").map(PathBuf::from);
    let base = if cfg!(windows) {
        PathBuf::from(std::env::var_os("APPDATA")?)
    } else if cfg!(target_os = "macos") {
        home?.join("Library/Application Support")
    } else {
        std::env::var_os("XDG_CONFIG_HOME")
            .map(PathBuf::from)
            .filter(|p| p.is_absolute())
            .or_else(|| home.map(|h| h.join(".config")))?
    };
    Some(base.join(APP_ID).join("config.json"))
}

/// Load and validate the live config and its history.jsonl for the CLI and TUI.
#[cfg(feature = "poll")]
pub fn load_live(
    config_flag: Option<PathBuf>,
    history_flag: Option<PathBuf>,
) -> Result<(Config, Vec<crate::poller::HistoryRecord>), String> {
    let path = resolve(config_flag);
    let cfg = load(&path)?;
    validate(&cfg).map_err(|e| format!("{}: {e}", path.display()))?;
    if !cfg.targets.iter().any(|t| t.enabled) {
        return Err(format!(
            "no targets in {}. Add one in the desktop app or the browser version's settings, \
             point --config at a config.json, or try --demo.",
            path.display()
        ));
    }
    let history_path = history_flag.unwrap_or_else(|| path.with_file_name("history.jsonl"));
    let history = std::fs::read_to_string(&history_path)
        .map(|t| crate::poller::parse_history(&t))
        .unwrap_or_default();
    Ok((cfg, history))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn repos() {
        assert!(valid_repo("octo-org/app.js") && valid_repo("me/_x"));
        assert!(
            !valid_repo("octo")
                && !valid_repo("a/b/c")
                && !valid_repo("-a/b")
                && !valid_repo("a/b.git")
        );
    }

    #[test]
    fn labels() {
        assert!(valid_label("pi-k3s"));
        assert!(!valid_label("-x") && !valid_label("a b") && !valid_label(""));
    }

    #[test]
    fn gitlab_targets() {
        assert!(valid_gitlab_host("https://gitlab.com"));
        assert!(valid_gitlab_host("https://gitlab.example.com:8443/"));
        for bad in [
            "",
            "http://gitlab.com",
            "https://gitlab.com/group",
            "https://user@gitlab.com",
            "https://gitlab.com?x=1",
            "gitlab.com",
            "https://gitlab.com//",
            "https://gitlab.com:99999",
        ] {
            assert!(!valid_gitlab_host(bad), "{bad:?}");
        }
        // A group path: 1–5 slug segments; a subgroup is just a longer path.
        for ok in [
            "platform",
            "platform/team",
            "a/b/c/d/e",
            "_x",
            "Group.Name-1",
            &"a".repeat(100),
        ] {
            assert!(valid_gitlab_group(ok), "{ok:?}");
        }
        for bad in [
            "",
            "a/b/c/d/e/f",
            "a//b",
            "/a",
            "a/",
            "-a",
            ".a",
            "a b",
            "a;b",
            "$(id)",
            "a/../b",
            "a\nb",
            "a\n",
            "a\r",
            &"a".repeat(101),
            "a/é",
        ] {
            assert!(!valid_gitlab_group(bad), "{bad:?}");
        }
        let base = r#"{"id":"gl","name":"GitLab","source":"gitlab","repos":["group/app"],"label":"gl","slotsPerNode":null,"enabled":true"#;
        let no_repos = r#"{"id":"gl","name":"GitLab","source":"gitlab","label":"gl","slotsPerNode":null,"enabled":true"#;
        let parse_from = |base: &str, extra: &str| {
            let text = format!("{{\"targets\":[{base}{extra}}}]}}");
            serde_json::from_str::<Config>(&text).unwrap()
        };
        let parse = |extra: &str| parse_from(base, extra);
        let c = parse(r#","host":"https://gitlab.example.com""#);
        assert!(validate(&c).is_ok());
        assert_eq!(c.targets[0].gitlab_host(), "https://gitlab.example.com");
        let c = parse("");
        assert_eq!(c.targets[0].gitlab_host(), "https://gitlab.com");
        assert!(validate(&parse(r#","host":"http://gitlab.com""#)).is_err());
        assert!(validate(&parse(r#","host":"https://gitlab.com/group""#)).is_err());
        assert!(validate(&parse(r#","hosts":["pi"]"#)).is_err());
        assert!(validate(&parse_from(no_repos, r#","repos":[]"#)).is_err());
        // Instance runners alone are enough; false with nothing else is not.
        assert!(validate(&parse_from(no_repos, r#","instance":true"#)).is_ok());
        assert!(validate(&parse_from(no_repos, r#","instance":false"#)).is_err());
        let c = parse_from(no_repos, r#","instance":true"#);
        assert!(c.targets[0].instance);
        assert!(serde_json::to_string(&c)
            .unwrap()
            .contains(r#""instance":true"#));
        let c = parse_from(no_repos, "");
        assert!(!c.targets[0].instance, "a missing field is false");
        assert!(
            !serde_json::to_string(&c).unwrap().contains(r#""instance""#),
            "false is left out"
        );
        // A group alone is enough; its path is checked like a repo name.
        assert!(validate(&parse_from(no_repos, r#","group":"platform/team""#)).is_ok());
        assert!(validate(&parse_from(no_repos, ",\"group\":\" platform \"")).is_ok());
        assert!(validate(&parse(r#","group":"platform/team""#)).is_ok());
        for bad in [
            r#","group":"-a""#,
            r#","group":"a/b/c/d/e/f""#,
            r#","group":"a//b""#,
            r#","group":"a;rm -rf""#,
            r#","group":"a b""#,
            r#","group":"a\nb""#,
        ] {
            assert!(
                validate(&parse_from(no_repos, bad)).is_err(),
                "group {bad:?}"
            );
        }
        // The host rules are the same with a group.
        assert!(validate(&parse_from(
            no_repos,
            r#","group":"platform","host":"http://gitlab.com""#
        ))
        .is_err());
        // A GitLab project may be a subgroup path (up to 5 parts); each part follows the
        // group segment rule.
        assert!(validate(&parse_from(no_repos, r#","repos":["group/sub/project"]"#)).is_ok());
        assert!(validate(&parse_from(
            no_repos,
            r#","repos":["a/b/c/d/e","group/app"]"#
        ))
        .is_ok());
        for bad in [
            r#","repos":["a/b/c/d/e/f"]"#,
            r#","repos":["-a/project"]"#,
            r#","repos":["group/"]"#,
            r#","repos":["group//project"]"#,
            r#","repos":["/group/project"]"#,
            r#","repos":["group/project; rm -rf /"]"#,
        ] {
            assert!(
                validate(&parse_from(no_repos, bad)).is_err(),
                "repo {bad:?}"
            );
        }
        // A GitHub target keeps the two-part owner/name rule.
        let gh = r#"{"id":"gh","name":"GitHub","source":"github","repos":["group/sub/project"],"label":"gl","slotsPerNode":null,"enabled":true"#;
        assert!(validate(&parse_from(gh, "")).is_err());
        let many = format!(
            r#","repos":{:?}"#,
            (0..51).map(|i| format!("g/p{i}")).collect::<Vec<_>>()
        );
        assert!(validate(&parse_from(no_repos, &many)).is_err());
    }

    #[test]
    fn round_trip_and_checks() {
        let dir = std::env::temp_dir().join(format!("pitwall-core-test-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let path = dir.join("config.json");
        assert!(load(&path).unwrap().targets.is_empty());
        let mut c: Config = serde_json::from_str(
            r#"{"targets":[{"id":"a","name":"garage","hosts":["pi.local"],"label":"pi-k3s","slotsPerNode":null,"enabled":true}]}"#,
        )
        .unwrap();
        save(&path, &c).unwrap();
        assert_eq!(load(&path).unwrap().targets[0].name, "garage");
        assert_eq!(c.targets[0].source, "ssh"); // written before plain runners
        c.targets[0].hosts = vec!["-oProxyCommand=x".into()];
        assert!(save(&path, &c).is_err());
        // Plain runners from GitHub: repos instead of hosts, and the fields survive a save.
        c.targets[0].source = "github".into();
        c.targets[0].hosts = vec![];
        c.targets[0].repos = vec!["octo-org/app".into()];
        save(&path, &c).unwrap();
        assert_eq!(load(&path).unwrap().targets[0].repos, ["octo-org/app"]);
        c.targets[0].repos = vec!["octo-org/app; rm".into()];
        assert!(save(&path, &c).is_err());
        c.targets[0].repos = vec![];
        assert!(save(&path, &c).is_err());
        c.targets[0].source = "ssh".into();
        c.targets[0].hosts = vec!["pi.local".into()];
        // A name is up to 40 characters, not 40 bytes: the page saves Hebrew names that long.
        c.targets[0].name = "א".repeat(40);
        save(&path, &c).unwrap();
        c.targets[0].name = "א".repeat(41);
        assert!(save(&path, &c).is_err());
        std::fs::write(&path, "{nope").unwrap();
        assert!(load(&path).is_err());
        std::fs::remove_dir_all(&dir).unwrap();
    }
}
