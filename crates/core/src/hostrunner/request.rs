//! What a request to register runners means: its shape, checks and names.

use super::*;

/// What to register: a runner for each repo, or one for an organization.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Request {
    pub scope: String,
    pub repos: Vec<String>,
    pub org: String,
    pub group: String,
    pub labels: Vec<String>,
    pub name: String,
    /// The repos whose jobs the dashboard shows for it.
    pub watch: Vec<String>,
    pub accept_public: bool,
}

/// Checks a request from the page or the CLI. Errors map a field to a message.
pub fn check_request(input: &Value, hostname: &str) -> (Request, BTreeMap<String, String>) {
    let mut errors = BTreeMap::new();
    let mut err = |k: &str, m: String| {
        errors.entry(k.to_string()).or_insert(m);
    };
    let scope = if input["scope"] == "org" {
        "org"
    } else {
        "repos"
    };
    let repos = if scope == "repos" {
        list(&input["repos"])
    } else {
        vec![]
    };
    let org = if scope == "org" {
        text(&input["org"])
    } else {
        String::new()
    };
    let group = if scope == "org" {
        text(&input["group"])
    } else {
        String::new()
    };
    let mut labels = list(&input["labels"]);
    if labels.is_empty() {
        labels = vec![DEFAULT_LABEL.into()];
    }
    let name = match text(&input["name"]) {
        n if n.is_empty() => default_name(hostname),
        n => n,
    };
    let watch = if scope == "repos" {
        repos.clone()
    } else {
        list(&input["watch"])
    };
    let use_repo = "Use owner/name, like octo-org/app, separated by commas.";
    if scope == "repos" {
        if repos.is_empty() {
            err("repos", "Add at least one repo, like octo-org/app.".into());
        } else if repos.len() > MAX_REPOS {
            err(
                "repos",
                format!("Up to {MAX_REPOS} repos: each one gets its own runner."),
            );
        } else if !repos.iter().all(|r| valid_repo(r)) {
            err("repos", use_repo.into());
        }
    } else {
        if !valid_org(&org) {
            err(
                "org",
                "The organization's name on GitHub, like octo-org.".into(),
            );
        }
        if !group.is_empty() && !valid_group(&group) {
            err(
                "group",
                "A runner group's name, or leave empty for the default group.".into(),
            );
        }
        if watch.is_empty() {
            err(
                "watch",
                "Name the repos whose jobs to show, like octo-org/app.".into(),
            );
        } else if watch.len() > 50 {
            err("watch", "Up to 50 repos.".into());
        } else if !watch.iter().all(|r| valid_repo(r)) {
            err("watch", use_repo.into());
        }
    }
    if labels.len() > MAX_LABELS || !labels.iter().all(|l| valid_label(l)) {
        err(
            "labels",
            format!("Up to {MAX_LABELS} labels of letters, digits, '.', '_' and '-', like {DEFAULT_LABEL}."),
        );
    } else if labels.iter().any(|l| l.eq_ignore_ascii_case("self-hosted")) {
        err(
            "labels",
            "Every runner has the self-hosted label already: add one only this machine has.".into(),
        );
    }
    let several = repos.len() > 1;
    let names: Vec<String> = if several {
        repos
            .iter()
            .map(|r| instance_name(&name, r, true))
            .collect()
    } else {
        vec![name.clone()]
    };
    let mut unique = names.clone();
    unique.sort();
    unique.dedup();
    if !valid_name(&name)
        || (several
            && !repos
                .iter()
                .all(|r| valid_name(&instance_name(&name, r, true))))
    {
        err(
            "name",
            "Letters, digits, '.', '_' and '-', up to 64 characters.".into(),
        );
    } else if unique.len() != names.len() {
        err(
            "name",
            "Two repos would make runners with the same name: shorten the name, or register them one at a time."
                .into(),
        );
    }
    let request = Request {
        scope: scope.into(),
        repos,
        org,
        group,
        labels,
        name,
        watch,
        accept_public: input["acceptPublic"] == true,
    };
    (request, errors)
}

fn instance_name(base: &str, repo: &str, several: bool) -> String {
    if !several {
        return base.into();
    }
    let short = repo.rsplit('/').next().unwrap_or(repo);
    format!("{base}-{short}").chars().take(64).collect()
}

/// One runner a request makes.
#[derive(Clone, Debug, PartialEq)]
pub struct Instance {
    pub name: String,
    /// What config.sh registers with.
    pub url: String,
    /// The API path its tokens come from.
    pub api: String,
    pub repo: Option<String>,
    pub org: Option<String>,
}

/// The runners a request makes: one per repo, or one for the organization.
pub fn instances(r: &Request) -> Vec<Instance> {
    if r.scope == "org" {
        return vec![Instance {
            name: r.name.clone(),
            url: format!("https://github.com/{}", r.org),
            api: format!("orgs/{}", r.org),
            repo: None,
            org: Some(r.org.clone()),
        }];
    }
    let several = r.repos.len() > 1;
    r.repos
        .iter()
        .map(|repo| Instance {
            name: instance_name(&r.name, repo, several),
            url: format!("https://github.com/{repo}"),
            api: format!("repos/{repo}"),
            repo: Some(repo.clone()),
            org: None,
        })
        .collect()
}

/// What GitHub said about a repo: public or not, or that it couldn't be read.
pub struct RepoSeen {
    pub full: String,
    pub private: Option<bool>,
}

/// An organization's runner group: its name and whether public repos may use it, or why not known.
pub type GroupSeen = Result<(String, bool), String>;

/// Why this runner could end up running code from strangers, in words; empty when nothing does.
pub fn exposure(repos: &[RepoSeen], group: Option<&GroupSeen>) -> Vec<String> {
    let mut reasons = vec![];
    let is_are = |n: usize| if n > 1 { "are" } else { "is" };
    let open: Vec<&str> = repos
        .iter()
        .filter(|r| r.private == Some(false))
        .map(|r| r.full.as_str())
        .collect();
    let unknown: Vec<&str> = repos
        .iter()
        .filter(|r| r.private.is_none())
        .map(|r| r.full.as_str())
        .collect();
    if !open.is_empty() {
        reasons.push(format!(
            "{} {} public: anyone can open a pull request whose workflow runs on this machine.",
            open.join(", "),
            is_are(open.len())
        ));
    }
    if !unknown.is_empty() {
        reasons.push(format!(
            "Couldn't tell whether {} {} public.",
            unknown.join(", "),
            is_are(unknown.len())
        ));
    }
    match group {
        Some(Err(_)) => reasons.push(
            "Couldn't read the organization's runner groups, so public repos may use this runner."
                .into(),
        ),
        Some(Ok((name, true))) => reasons.push(format!(
            "The {name} runner group lets public repos use its runners, so a pull request from anyone can run on this machine."
        )),
        _ => {}
    }
    reasons
}

/// The runner group to check: the one named, else the organization's default.
pub fn pick_group(groups: &Value, name: &str) -> GroupSeen {
    let empty = vec![];
    let all = groups["runner_groups"].as_array().unwrap_or(&empty);
    let g = if name.is_empty() {
        all.iter().find(|g| g["default"] == true)
    } else {
        all.iter().find(|g| {
            g["name"]
                .as_str()
                .is_some_and(|n| n.eq_ignore_ascii_case(name))
        })
    };
    match g {
        Some(g) => Ok((
            g["name"].as_str().unwrap_or("").to_string(),
            g["allows_public_repositories"] == true,
        )),
        None if name.is_empty() => Err("No default runner group.".into()),
        None => Err(format!("No runner group called {name}.")),
    }
}

/// A runner download, with the SHA-256 GitHub publishes for it.
#[derive(Clone, Debug, PartialEq)]
pub struct Asset {
    pub version: String,
    pub name: String,
    pub url: String,
    pub sha256: String,
}

fn is_hex64(s: &str) -> bool {
    s.len() == 64 && s.chars().all(|c| c.is_ascii_hexdigit())
}

/// The download for this machine from an actions/runner release. GitHub states each asset's
/// digest, and the release notes list them too; where both are there they must agree, and a
/// download with neither is refused.
pub fn pick_asset(release: &Value, platform: &str) -> Result<Asset, String> {
    let tag = release["tag_name"].as_str().unwrap_or("");
    let version = tag.strip_prefix('v').unwrap_or(tag).to_string();
    let parts: Vec<&str> = version.split('.').collect();
    if parts.len() != 3
        || !parts
            .iter()
            .all(|p| !p.is_empty() && p.chars().all(|c| c.is_ascii_digit()))
    {
        return Err("GitHub didn't say which runner version is current.".into());
    }
    let ext = if platform.starts_with("win-") {
        "zip"
    } else {
        "tar.gz"
    };
    let name = format!("actions-runner-{platform}-{version}.{ext}");
    let empty = vec![];
    let asset = release["assets"]
        .as_array()
        .unwrap_or(&empty)
        .iter()
        .find(|a| a["name"] == name.as_str())
        .ok_or(format!(
            "The runner {version} has no download for {platform}."
        ))?;
    let url = asset["browser_download_url"]
        .as_str()
        .unwrap_or("")
        .to_string();
    if !url.starts_with(&format!(
        "https://github.com/{RUNNER_REPO}/releases/download/"
    )) {
        return Err("The runner's download isn't on GitHub's own release page.".into());
    }
    let digest = asset["digest"]
        .as_str()
        .and_then(|d| {
            d.strip_prefix("sha256:")
                .or_else(|| d.strip_prefix("SHA256:"))
        })
        .filter(|d| is_hex64(d))
        .map(|d| d.to_ascii_lowercase());
    let body = release["body"].as_str().unwrap_or("");
    let begin = format!("<!-- BEGIN SHA {platform} -->");
    let end = format!("<!-- END SHA {platform} -->");
    let noted = body
        .find(&begin)
        .map(|i| &body[i + begin.len()..])
        .and_then(|rest| rest.find(&end).map(|j| rest[..j].trim()))
        .filter(|d| is_hex64(d))
        .map(|d| d.to_ascii_lowercase());
    if let (Some(a), Some(b)) = (&digest, &noted) {
        if a != b {
            return Err("The runner's two published checksums disagree.".into());
        }
    }
    let sha256 = digest
        .or(noted)
        .ok_or("The runner's download has no published checksum.")?;
    Ok(Asset {
        version,
        name,
        url,
        sha256,
    })
}

/// config.sh's arguments. The token is one of them: never print these.
pub fn config_args(inst: &Instance, r: &Request, token: &str) -> Vec<String> {
    let mut a: Vec<String> = [
        "--unattended",
        "--url",
        &inst.url,
        "--token",
        token,
        "--name",
        &inst.name,
        "--labels",
        &r.labels.join(","),
        "--work",
        "_work",
        "--replace",
    ]
    .iter()
    .map(|s| s.to_string())
    .collect();
    if inst.org.is_some() && !r.group.is_empty() {
        a.push("--runnergroup".into());
        a.push(r.group.clone());
    }
    a
}
