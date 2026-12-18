//! `pitwall host-runner`: this machine as a GitHub Actions runner, like Settings › This machine
//! as a runner in the app. The work is in the shared core (pitwall_core::hostrunner); this file
//! asks first, prints progress, and adds or removes the "This machine" target in config.json so
//! the runners show up in `pitwall runners` and in the app.

use crate::audit;
use pitwall_core::{config, hostrunner};
use serde_json::{json, Value};
use std::path::PathBuf;

pub struct Options {
    pub org: Option<String>,
    pub group: Option<String>,
    pub watch: Option<String>,
    pub labels: Option<String>,
    pub name: Option<String>,
    pub accept_public: bool,
    pub yes: bool,
    pub json: bool,
    pub config: Option<PathBuf>,
}

/// The request the core checks, from the command line.
pub fn input(repos: &[String], o: &Options) -> Value {
    let mut v = json!({
        "scope": if o.org.is_some() { "org" } else { "repos" },
        "repos": repos.join(","),
        "org": o.org.clone().unwrap_or_default(),
        "group": o.group.clone().unwrap_or_default(),
        "watch": o.watch.clone().unwrap_or_default(),
        "labels": o.labels.clone().unwrap_or_default(),
        "name": o.name.clone().unwrap_or_default(),
    });
    if o.accept_public {
        v["acceptPublic"] = true.into();
    }
    v
}

pub fn run(cmd: &[&str], o: &Options) -> Result<(), String> {
    match cmd.get(1).copied() {
        None | Some("status") => {
            let v = hostrunner::status();
            if o.json {
                crate::say(&format!(
                    "{}\n",
                    serde_json::to_string_pretty(&v).expect("JSON serializes")
                ))?;
            } else {
                crate::say(&status_text(&v))?;
            }
            Ok(())
        }
        Some("add") => add(
            &cmd[2..].iter().map(|s| s.to_string()).collect::<Vec<_>>(),
            o,
        ),
        Some("remove") => remove(
            cmd.get(2)
                .ok_or("give the runner's name (see pitwall host-runner)")?,
            o,
        ),
        Some(other) => Err(format!(
            "unknown host-runner command {other:?}: status, add or remove"
        )),
    }
}

pub fn status_text(v: &Value) -> String {
    let mut out = String::new();
    if v["available"] != true {
        out.push_str(&format!(
            "This machine can't be a runner from here: {}\n",
            v["reason"].as_str().unwrap_or("unknown reason")
        ));
    }
    let runners = v["runners"].as_array().cloned().unwrap_or_default();
    if runners.is_empty() {
        if v["available"] == true {
            out.push_str("No runners registered on this machine. Add one with: pitwall host-runner add <owner/name>\n");
        }
        return out;
    }
    for r in runners {
        let where_ = r["repo"].as_str().or(r["org"].as_str()).unwrap_or("");
        out.push_str(&format!(
            "{}  {}  runs-on: [self-hosted, {}]  {}  runner {}{}\n",
            r["name"].as_str().unwrap_or(""),
            where_,
            r["label"].as_str().unwrap_or(""),
            r["service"].as_str().unwrap_or(""),
            r["version"].as_str().unwrap_or(""),
            if r["running"] == false {
                "  (stopped)"
            } else {
                ""
            }
        ));
    }
    out
}

fn add(repos: &[String], o: &Options) -> Result<(), String> {
    let input = input(repos, o);
    let checked = hostrunner::check(&input)?;
    if let Some(errors) = checked["errors"].as_object().filter(|e| !e.is_empty()) {
        let list: Vec<String> = errors
            .iter()
            .map(|(k, v)| format!("{k}: {}", v.as_str().unwrap_or("")))
            .collect();
        return Err(list.join("\n"));
    }
    let reasons: Vec<&str> = checked["reasons"]
        .as_array()
        .map(|a| a.iter().filter_map(Value::as_str).collect())
        .unwrap_or_default();
    if !reasons.is_empty() && !o.accept_public {
        return Err(format!(
            "{}\nNothing registered. If you accept that, run it again with --accept-public.",
            reasons.join("\n")
        ));
    }
    let r = &checked["request"];
    let names: Vec<String> = r["repos"]
        .as_array()
        .filter(|a| !a.is_empty())
        .map(|a| {
            a.iter()
                .filter_map(Value::as_str)
                .map(String::from)
                .collect()
        })
        .unwrap_or_else(|| vec![r["org"].as_str().unwrap_or("").to_string()]);
    let subject = names.join(", ");
    crate::ask(
        &format!(
            "Register this machine as a runner for {subject} (downloads GitHub's runner; its jobs run here as you)"
        ),
        o.yes,
    )?;
    let quiet = o.json;
    let (message, made) = match hostrunner::add(&input, move |line| {
        if !quiet {
            eprintln!("  {line}");
        }
    }) {
        Ok(done) => done,
        Err(e) => {
            record(o, "add", Some(&subject), json!({}), false, Some(&e));
            return Err(e);
        }
    };
    let registered: Vec<String> = made.iter().map(|r| r.name.clone()).collect();
    let target = match made.first() {
        Some(first) => update_targets(o, |t| {
            hostrunner::add_host_target(t, &first.label, &first.watch, &hostrunner::new_target_id())
        }),
        None => Ok(false),
    };
    let done = report(o, "registered", &message, &registered, target);
    let (ok, message) = match &done {
        Ok(()) => (true, message.clone()),
        Err(e) => (false, format!("{message} ({e})")),
    };
    record(
        o,
        "add",
        Some(&subject),
        json!({ "runners": registered }),
        ok,
        Some(&message),
    );
    done
}

fn remove(name: &str, o: &Options) -> Result<(), String> {
    if !hostrunner::records().iter().any(|r| r.name == name) {
        return Err(format!(
            "Pitwall didn't register a runner called {name} here."
        ));
    }
    crate::ask(
        &format!("Unregister the runner {name} and delete its files from this machine"),
        o.yes,
    )?;
    let quiet = o.json;
    let (message, gone) = match hostrunner::remove(name, move |line| {
        if !quiet {
            eprintln!("  {line}");
        }
    }) {
        Ok(done) => done,
        Err(e) => {
            record(o, "remove", Some(name), json!({}), false, Some(&e));
            return Err(e);
        }
    };
    let left = hostrunner::records();
    let target = update_targets(o, |t| hostrunner::drop_host_target(t, &gone.label, &left));
    let done = report(o, "removed", &message, &[gone.name], target);
    let (ok, message) = match &done {
        Ok(()) => (true, message.clone()),
        Err(e) => (false, format!("{message} ({e})")),
    };
    record(o, "remove", Some(name), json!({}), ok, Some(&message));
    done
}

/// Record a host-runner change in the audit log. Never fails the change.
fn record(
    o: &Options,
    op: &str,
    target: Option<&str>,
    detail: Value,
    ok: bool,
    message: Option<&str>,
) {
    let path = audit::path(o.config.clone());
    let mut detail = detail;
    detail["op"] = op.into();
    audit::record(
        &path,
        &audit::entry("cli", "host-runner", target, detail, ok, message),
    );
}

/// Changes config.json's targets; Ok(true) when they changed.
fn update_targets(
    o: &Options,
    change: impl FnOnce(&[config::Target]) -> Option<Vec<config::Target>>,
) -> Result<bool, String> {
    let path = config::resolve(o.config.clone());
    let mut cfg = config::load(&path)?;
    match change(&cfg.targets) {
        Some(targets) => {
            cfg.targets = targets;
            config::save(&path, &cfg).map_err(|e| format!("{}: {e}", path.display()))?;
            Ok(true)
        }
        None => Ok(false),
    }
}

fn report(
    o: &Options,
    what: &str,
    message: &str,
    names: &[String],
    target: Result<bool, String>,
) -> Result<(), String> {
    if o.json {
        let v = json!({
            what: names,
            "message": message,
            "targetsChanged": target.as_ref().ok(),
            "targetsError": target.as_ref().err(),
        });
        crate::say(&format!(
            "{}\n",
            serde_json::to_string_pretty(&v).expect("JSON serializes")
        ))?;
    } else {
        let mut text = format!("{message}\n");
        match &target {
            Ok(true) if what == "registered" => text.push_str(&format!(
                "Added it to your targets as \"{}\".\n",
                hostrunner::TARGET_NAME
            )),
            Ok(true) => text.push_str(&format!(
                "Removed the \"{}\" target.\n",
                hostrunner::TARGET_NAME
            )),
            _ => {}
        }
        crate::say(&text)?;
    }
    // The runner itself is registered or gone, but the page won't show it without its target:
    // that is a failed command, not a successful one.
    match target {
        Err(e) => Err(format!("couldn't update your targets: {e}")),
        Ok(_) => Ok(()),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn opts() -> Options {
        Options {
            org: None,
            group: None,
            watch: None,
            labels: None,
            name: None,
            accept_public: false,
            yes: false,
            json: false,
            config: None,
        }
    }

    #[test]
    fn the_command_line_makes_the_same_request_as_the_page() {
        let v = input(&["acme/app".into(), "acme/api".into()], &opts());
        let (r, e) = hostrunner::check_request(&v, "mini.local");
        assert!(e.is_empty());
        assert_eq!(r.repos, vec!["acme/app", "acme/api"]);
        assert!(!r.accept_public);
        let o = Options {
            org: Some("acme".into()),
            watch: Some("acme/app".into()),
            accept_public: true,
            ..opts()
        };
        let (r, e) = hostrunner::check_request(&input(&[], &o), "h");
        assert!(e.is_empty());
        assert_eq!(r.scope, "org");
        assert!(r.accept_public);
    }

    #[test]
    fn a_failed_target_update_is_not_success() {
        let target: Result<bool, String> = Err("config.json: permission denied".into());
        let e = report(
            &opts(),
            "registered",
            "Registered box.",
            &["box".into()],
            target,
        )
        .unwrap_err();
        assert!(e.contains("permission denied"), "{e}");
        assert!(report(
            &opts(),
            "registered",
            "Registered box.",
            &["box".into()],
            Ok(true)
        )
        .is_ok());
    }

    #[test]
    fn status_says_why_not() {
        let t = status_text(
            &json!({ "available": false, "reason": "Turned off here.", "runners": [] }),
        );
        assert!(t.contains("Turned off here."));
        let t = status_text(&json!({ "available": true, "runners": [
            { "name": "box", "repo": "acme/app", "label": "pitwall-local", "service": "systemd", "version": "2.330.0", "running": null }
        ]}));
        assert!(t.starts_with("box  acme/app  runs-on: [self-hosted, pitwall-local]  systemd"));
    }
}
