//! Who is behind a run: a person, a bot or an AI coding agent. A port of src/authors.js;
//! keep the two lists in step.

use serde::Serialize;

#[derive(Serialize, Clone, Copy, Debug, Default, PartialEq, Eq, Hash)]
#[serde(rename_all = "lowercase")]
pub enum AuthorKind {
    #[default]
    Human,
    Bot,
    Agent,
}

impl AuthorKind {
    pub fn label(self) -> &'static str {
        match self {
            AuthorKind::Human => "person",
            AuthorKind::Bot => "bot",
            AuthorKind::Agent => "AI agent",
        }
    }
    /// "human", "bot" or "agent", as the page and the CLI's --author flag spell it.
    pub fn parse(s: &str) -> Option<Self> {
        match s {
            "human" | "people" | "person" => Some(AuthorKind::Human),
            "bot" | "bots" => Some(AuthorKind::Bot),
            "agent" | "agents" => Some(AuthorKind::Agent),
            _ => None,
        }
    }
}

#[derive(Serialize, Clone, Debug, Default, PartialEq, Eq)]
pub struct Author {
    pub kind: AuthorKind,
    /// "Claude", "Dependabot", or the person's login.
    pub name: String,
    /// The GitHub account the run ran as.
    pub login: String,
}

/// GitHub App accounts of coding agents, by lowercase login without "[bot]".
const AGENT_ACCOUNTS: &[(&str, &str)] = &[
    ("claude", "Claude"),
    ("anthropic-claude", "Claude"),
    ("copilot-swe-agent", "Copilot"),
    ("copilot", "Copilot"),
    ("chatgpt-codex-connector", "Codex"),
    ("openai-codex", "Codex"),
    ("devin-ai-integration", "Devin"),
    ("cursor", "Cursor"),
    ("cursor-agent", "Cursor"),
    ("google-labs-jules", "Jules"),
    ("openhands-agent", "OpenHands"),
    ("openhands", "OpenHands"),
    ("amazon-q-developer", "Amazon Q"),
    ("sweep-ai", "Sweep"),
    ("codegen-sh", "Codegen"),
    ("factory-droid", "Factory"),
];

/// Branch prefixes agents push from, even under a person's account.
const AGENT_BRANCHES: &[(&str, &str)] = &[
    ("claude/", "Claude"),
    ("copilot/", "Copilot"),
    ("codex/", "Codex"),
    ("cursor/", "Cursor"),
    ("devin/", "Devin"),
    ("jules/", "Jules"),
    ("openhands/", "OpenHands"),
];

/// "Co-authored-by: <name>" trailers agents leave, by lowercase name.
const AGENT_COAUTHORS: &[(&str, &str)] = &[
    ("claude", "Claude"),
    ("copilot", "Copilot"),
    ("codex", "Codex"),
    ("openai codex", "Codex"),
    ("cursor", "Cursor"),
    ("devin", "Devin"),
    ("openhands", "OpenHands"),
    ("jules", "Jules"),
];

const BOT_NAMES: &[(&str, &str)] = &[
    ("dependabot", "Dependabot"),
    ("dependabot-preview", "Dependabot"),
    ("renovate", "Renovate"),
    ("github-actions", "GitHub Actions"),
    ("pre-commit-ci", "pre-commit.ci"),
    ("release-please", "release-please"),
    ("mergify", "Mergify"),
    ("snyk", "Snyk"),
];

fn lookup(table: &[(&str, &'static str)], key: &str) -> Option<&'static str> {
    table.iter().find(|(k, _)| *k == key).map(|(_, v)| *v)
}

/// `word` at the start of `s`, not followed by more of a word ("claude" but not "claudette").
fn starts_with_word(s: &str, word: &str) -> bool {
    s.starts_with(word)
        && !s[word.len()..]
            .chars()
            .next()
            .is_some_and(|c| c.is_alphanumeric() || c == '_')
}

fn agent_in_message(message: &str) -> Option<&'static str> {
    if message.is_empty() {
        return None;
    }
    let lower = message.to_lowercase();
    if lower.contains("generated with [claude code") || lower.contains("generated with claude code")
    {
        return Some("Claude");
    }
    for (i, _) in lower.match_indices("co-authored-by:") {
        let rest = lower[i + "co-authored-by:".len()..].trim_start();
        // Longest names first would matter only for "openai codex" vs "codex": both say Codex.
        if let Some((_, name)) = AGENT_COAUTHORS
            .iter()
            .find(|(k, _)| starts_with_word(rest, k))
        {
            return Some(name);
        }
    }
    lower.starts_with("aider: ").then_some("Aider")
}

/// Who started a run: its actor's login and type ("User", "Bot"), its head branch, and its
/// head commit's message, which give away an agent pushing as a person.
pub fn author_of(
    login: Option<&str>,
    kind: Option<&str>,
    branch: &str,
    message: Option<&str>,
) -> Author {
    let login = login.unwrap_or_default();
    let lower_login = login.to_lowercase();
    let has_bot_suffix = lower_login.ends_with("[bot]");
    let (who, key) = if has_bot_suffix {
        (
            &login[..login.len() - "[bot]".len()],
            &lower_login[..lower_login.len() - "[bot]".len()],
        )
    } else {
        (login, lower_login.as_str())
    };
    let bot = kind == Some("Bot") || has_bot_suffix;
    let make = |kind, name: &str| Author {
        kind,
        name: name.to_string(),
        login: who.to_string(),
    };
    if bot {
        if let Some(name) = lookup(AGENT_ACCOUNTS, key) {
            return make(AuthorKind::Agent, name);
        }
    }
    if let Some((_, name)) = AGENT_BRANCHES.iter().find(|(p, _)| branch.starts_with(p)) {
        return make(AuthorKind::Agent, name);
    }
    // On the main line a trailer means a person merged what an agent helped write: theirs.
    // Prefixes, like src/authors.js: a branch off "main" is still the main line.
    let main_line = ["main", "master", "trunk"]
        .iter()
        .any(|p| branch.starts_with(p))
        || branch.starts_with("gh-readonly-queue/");
    if let Some(name) = message.filter(|_| !main_line).and_then(agent_in_message) {
        return make(AuthorKind::Agent, name);
    }
    if bot {
        return make(AuthorKind::Bot, lookup(BOT_NAMES, key).unwrap_or(who));
    }
    make(
        AuthorKind::Human,
        if who.is_empty() { "someone" } else { who },
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    fn a(login: &str, kind: &str, branch: &str, msg: &str) -> (AuthorKind, String) {
        let x = author_of(Some(login), Some(kind), branch, Some(msg));
        (x.kind, x.name)
    }

    #[test]
    fn people_bots_and_agents() {
        use AuthorKind::*;
        assert_eq!(a("dev", "User", "main", "Fix"), (Human, "dev".into()));
        assert_eq!(
            a("dependabot[bot]", "Bot", "dependabot/x", ""),
            (Bot, "Dependabot".into())
        );
        assert_eq!(
            a("acme-release", "Bot", "main", ""),
            (Bot, "acme-release".into())
        );
        assert_eq!(
            a("claude[bot]", "Bot", "main", ""),
            (Agent, "Claude".into())
        );
        assert_eq!(
            a("copilot-swe-agent[bot]", "Bot", "copilot/x", ""),
            (Agent, "Copilot".into())
        );
        assert_eq!(a("claude", "User", "main", ""), (Human, "claude".into()));
        assert_eq!(
            a("nir", "User", "claude/fix-x", ""),
            (Agent, "Claude".into())
        );
        assert_eq!(a("nir", "User", "claudette/x", ""), (Human, "nir".into()));
        assert_eq!(
            a(
                "nir",
                "User",
                "fix",
                "Fix\n\nCo-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
            ),
            (Agent, "Claude".into())
        );
        assert_eq!(
            a("nir", "User", "fix", "Co-authored-by: Jane <j@x>"),
            (Human, "nir".into())
        );
        assert_eq!(
            a("nir", "User", "fix", "aider: tidy"),
            (Agent, "Aider".into())
        );
        let merged = "Fix (#12)\n\nCo-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>";
        assert_eq!(a("nir", "User", "main", merged), (Human, "nir".into()));
        assert_eq!(
            a("nir", "User", "gh-readonly-queue/main/pr-12", merged),
            (Human, "nir".into())
        );
        let login_kept = author_of(Some("nir"), Some("User"), "codex/x", None);
        assert_eq!(login_kept.login, "nir");
        assert_eq!(author_of(None, None, "", None).kind, Human);
    }
}
