//! `pitwall` end to end, with nothing real behind it: the pretend cluster host from
//! test/fake-cluster (ssh, kubectl and helm, in Node), a pretend GitHub API served here, and a
//! fake `gh` that writes down the POSTs it is asked to make.

use serde_json::{json, Value};
use std::io::{BufRead, BufReader, Read, Write};
use std::net::TcpListener;
use std::path::{Path, PathBuf};
use std::process::{Command, Output, Stdio};

const BIN: &str = env!("CARGO_BIN_EXE_pitwall");

fn root() -> PathBuf {
    Path::new(env!("CARGO_MANIFEST_DIR")).join("../..")
}

/// The cluster fake runs on Node and pi-repo.sh needs python3, like the real host.
fn can_run() -> bool {
    cfg!(unix)
        && ["node", "python3"].iter().all(|t| {
            Command::new(t)
                .arg("--version")
                .output()
                .is_ok_and(|o| o.status.success())
        })
}

fn iso(mins_ago: i64) -> String {
    let t = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap()
        .as_secs() as i64
        - mins_ago * 60;
    let (days, rem) = (t.div_euclid(86_400), t.rem_euclid(86_400));
    // civil_from_days, as in src/ops.rs (which has its own test against known dates).
    let z = days + 719_468;
    let (era, doe) = (z.div_euclid(146_097), z.rem_euclid(146_097));
    let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = doy - (153 * mp + 2) / 5 + 1;
    let m = if mp < 10 { mp + 3 } else { mp - 9 };
    let y = yoe + era * 400 + i64::from(m <= 2);
    format!(
        "{y:04}-{m:02}-{d:02}T{:02}:{:02}:{:02}Z",
        rem / 3600,
        rem % 3600 / 60,
        rem % 60
    )
}

/// GitHub for one repo, acme/app: a finished PR run with a failure, and a run still queued.
fn github() -> String {
    let job = |id: u64, run: u64, name: &str, status: &str, conclusion: Value, mins: i64| {
        json!({ "id": id, "run_id": run, "name": name, "status": status, "conclusion": conclusion,
                "created_at": iso(mins), "started_at": if status == "queued" { Value::Null } else { iso(mins - 1).into() },
                "completed_at": if status == "completed" { iso(mins - 6).into() } else { Value::Null },
                "labels": ["pi-k3s"], "runner_name": null, "html_url": format!("https://github.com/acme/app/actions/runs/{run}/job/{id}"),
                "steps": [{ "name": "Run tests", "status": "completed", "conclusion": conclusion, "number": 1 }] })
    };
    let runs = json!({ "workflow_runs": [
        { "id": 100, "name": "CI", "display_title": "Fix the cart", "head_branch": "fix-cart", "event": "pull_request",
          "status": "completed", "conclusion": "failure", "run_attempt": 1, "pull_requests": [], "actor": { "login": "dev" },
          "head_sha": "abc123" },
        { "id": 101, "name": "CI", "display_title": "Bump deps", "head_branch": "main", "event": "push",
          "status": "queued", "conclusion": null, "run_attempt": 1, "pull_requests": [], "actor": { "login": "dev" },
          "head_sha": "def456" },
    ]});
    let pulls = json!([{ "number": 7, "head": { "ref": "fix-cart", "repo": { "full_name": "acme/app" } } }]);
    let jobs100 = json!({ "jobs": [
        job(1001, 100, "Unit tests", "completed", "failure".into(), 30),
        job(1002, 100, "Lint", "completed", "success".into(), 30),
    ]});
    let jobs101 = json!({ "jobs": [job(1003, 101, "Unit tests", "queued", Value::Null, 4)] });

    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    let base = format!("http://{}", listener.local_addr().unwrap());
    std::thread::spawn(move || {
        for stream in listener.incoming().flatten() {
            let mut reader = BufReader::new(stream.try_clone().unwrap());
            let mut line = String::new();
            if reader.read_line(&mut line).is_err() {
                continue;
            }
            loop {
                let mut h = String::new();
                if reader.read_line(&mut h).unwrap_or(0) == 0 || h == "\r\n" {
                    break;
                }
            }
            let path = line.split_whitespace().nth(1).unwrap_or("").to_string();
            let p = path.split('?').next().unwrap_or("");
            let body = match p {
                "/repos/acme/app/actions/runs" => runs.to_string(),
                "/repos/acme/app/pulls" => pulls.to_string(),
                "/repos/acme/app/actions/runs/100/jobs" => jobs100.to_string(),
                "/repos/acme/app/actions/runs/101/jobs" => jobs101.to_string(),
                _ if p.ends_with("/actions/runs") => json!({ "workflow_runs": [] }).to_string(),
                _ if p.ends_with("/pulls") => "[]".into(),
                _ => String::new(),
            };
            let status = if body.is_empty() {
                "404 Not Found"
            } else {
                "200 OK"
            };
            let mut s = stream;
            let _ = write!(
                s,
                "HTTP/1.1 {status}\r\nContent-Type: application/json\r\nX-RateLimit-Remaining: 4999\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
                body.len()
            );
        }
    });
    base
}

struct Fixture {
    dir: PathBuf,
    env: Vec<(String, String)>,
}

impl Fixture {
    fn new(name: &str) -> Fixture {
        let dir = std::env::temp_dir().join(format!("pitwall-cli-{name}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        std::fs::write(
            dir.join("config.json"),
            json!({ "targets": [{ "id": "pi", "name": "Pi", "hosts": ["tuttnpi"], "label": "pi-k3s",
                                  "slotsPerNode": null, "enabled": true }] })
            .to_string(),
        )
        .unwrap();
        std::fs::write(
            dir.join("cluster.json"),
            json!({
                "ars": [{ "ns": "arc-app", "release": "pi-k3s", "url": "https://github.com/acme/app", "label": "pi-k3s" }],
                "namespaces": ["arc-systems", "arc-runners", "arc-app"],
                "netpols": { "arc-app": ["block-lan"] },
                "secrets": { "arc-runners": ["gh-pat"], "arc-app": ["gh-pat"] },
                "busy": {},
            })
            .to_string(),
        )
        .unwrap();
        std::fs::write(dir.join("kubeconfig"), "").unwrap();
        let gh = dir.join("gh");
        std::fs::write(
            &gh,
            format!(
                "#!/bin/sh\n[ \"$1 $2\" = \"auth token\" ] && echo fake-token && exit 0\n\
                 [ \"$2\" = \"--method\" ] && echo \"$3 $4\" >> '{}' && exit 0\n\
                 case \"$*\" in *logs) printf '2026-12-08T10:00:00.0000000Z one\\n2026-12-08T10:00:01.0000000Z \\033[31mtwo\\033[0m\\n'; exit 0;; esac\n\
                 echo \"fake gh: $*\" >&2; exit 1\n",
                dir.join("posts.log").display()
            ),
        )
        .unwrap();
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            std::fs::set_permissions(&gh, std::fs::Permissions::from_mode(0o755)).unwrap();
        }
        let fake = root().join("test/fake-cluster");
        let env = vec![
            (
                "PATH".into(),
                format!(
                    "{}:{}",
                    fake.display(),
                    std::env::var("PATH").unwrap_or_default()
                ),
            ),
            (
                "FAKE_CLUSTER".into(),
                dir.join("cluster.json").display().to_string(),
            ),
            (
                "KUBECONFIG".into(),
                dir.join("kubeconfig").display().to_string(),
            ),
            ("PITWALL_SSH".into(), fake.join("ssh").display().to_string()),
            ("PITWALL_GH".into(), gh.display().to_string()),
            ("PITWALL_GITHUB_API".into(), github()),
            (
                "PITWALL_CONFIG".into(),
                dir.join("config.json").display().to_string(),
            ),
            ("PITWALL_DEMO".into(), "0".into()),
        ];
        Fixture { dir, env }
    }

    fn cmd(&self, args: &[&str]) -> Command {
        let mut c = Command::new(BIN);
        c.args(args)
            .envs(self.env.iter().cloned())
            .stdin(Stdio::null());
        c
    }

    fn run(&self, args: &[&str]) -> Output {
        self.cmd(args).output().unwrap()
    }

    fn json(&self, args: &[&str]) -> Value {
        let mut a = args.to_vec();
        a.push("--json");
        let o = self.run(&a);
        assert!(
            o.status.success(),
            "{args:?}: {}",
            String::from_utf8_lossy(&o.stderr)
        );
        serde_json::from_slice(&o.stdout).unwrap()
    }

    fn posts(&self) -> String {
        std::fs::read_to_string(self.dir.join("posts.log")).unwrap_or_default()
    }

    fn cluster(&self) -> Value {
        serde_json::from_str(&std::fs::read_to_string(self.dir.join("cluster.json")).unwrap())
            .unwrap()
    }
}

impl Drop for Fixture {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.dir);
    }
}

#[test]
fn reads_the_cluster_and_github() {
    if !can_run() {
        eprintln!("skipped: needs node and python3");
        return;
    }
    let f = Fixture::new("read");
    let st = f.json(&["status"]);
    assert_eq!(st["demo"], false);
    assert_eq!(st["targets"][0]["ok"], true, "{st}");
    assert_eq!(st["targets"][0]["nodesReady"], 1);
    assert_eq!(st["github"]["ok"], true, "{st}");
    assert_eq!(st["queued"], 1);
    assert_eq!(st["failingRepos"][0]["repo"], "acme/app");

    let failed = f.json(&["jobs", "--status", "failed"]);
    assert_eq!(failed["total"], 1);
    assert_eq!(failed["jobs"][0]["id"], 1001);
    assert_eq!(failed["jobs"][0]["pr"], 7);
    assert_eq!(failed["jobs"][0]["failedStep"], "Run tests");

    let q = f.json(&["queue"]);
    assert_eq!(q["jobs"][0]["id"], 1003);

    let prs = f.json(&["prs"]);
    assert_eq!(prs["pullRequests"][0]["pr"], 7);
    assert_eq!(prs["pullRequests"][0]["state"], "failing");

    let h = f.json(&["health"]);
    assert_eq!(h["targets"][0]["vitals"]["hostname"], "tuttnpi");
    assert_eq!(h["targets"][0]["vitals"]["tempC"], 48.0);

    let log = f.json(&["log", "1001"]);
    assert_eq!(log["log"], "one\ntwo");

    let text = String::from_utf8(f.run(&["status"]).stdout).unwrap();
    assert!(text.contains("Pi") && text.contains("1 queued"), "{text}");
}

#[test]
fn changes_ask_first_then_act() {
    if !can_run() {
        eprintln!("skipped: needs node and python3");
        return;
    }
    let f = Fixture::new("write");
    // No terminal to ask at and no --yes: nothing happens.
    let o = f.run(&["rerun", "1001"]);
    assert_eq!(o.status.code(), Some(1));
    assert!(String::from_utf8_lossy(&o.stderr).contains("--yes"));
    assert_eq!(f.posts(), "");

    // Checked against what's there before anything is sent.
    for (args, why) in [
        (vec!["rerun", "1003", "-y"], "still queued"),
        (vec!["cancel", "100", "-y"], "already finished"),
        (vec!["rerun", "424242", "-y"], "No job 424242"),
        (vec!["repo", "add", "acme/app", "-y"], "already has runners"),
        (vec!["repo", "remove", "acme/web", "-y"], "has no runners"),
        (vec!["repo", "add", "acme/x;id", "-y"], "owner/name"),
    ] {
        let o = f.run(&args);
        assert!(!o.status.success(), "{args:?}");
        assert!(
            String::from_utf8_lossy(&o.stderr).contains(why),
            "{args:?}: {}",
            String::from_utf8_lossy(&o.stderr)
        );
    }
    assert_eq!(f.posts(), "");

    assert_eq!(f.json(&["rerun", "1001", "--yes"])["ok"], true);
    assert_eq!(f.json(&["rerun-failed", "100", "--yes"])["ok"], true);
    assert_eq!(f.json(&["cancel", "101", "--yes"])["ok"], true);
    assert_eq!(
        f.posts(),
        "POST repos/acme/app/actions/jobs/1001/rerun\n\
         POST repos/acme/app/actions/runs/100/rerun-failed-jobs\n\
         POST repos/acme/app/actions/runs/101/cancel\n"
    );

    let added = f.json(&["repo", "add", "acme/web", "--yes"]);
    assert_eq!(added["ok"], true, "{added}");
    assert!(f.cluster()["ars"]
        .as_array()
        .unwrap()
        .iter()
        .any(|a| a["url"] == "https://github.com/acme/web"));
    let repos = f.json(&["repos"]);
    assert!(repos["repos"]
        .as_array()
        .unwrap()
        .iter()
        .any(|r| r["repo"] == "acme/web"));
    assert_eq!(f.json(&["repo", "remove", "acme/web", "--yes"])["ok"], true);
    assert!(!f.cluster()["ars"]
        .as_array()
        .unwrap()
        .iter()
        .any(|a| a["url"] == "https://github.com/acme/web"));
}

/// An MCP session over stdio, as Claude Code or Claude Desktop would hold it.
fn mcp(f: &Fixture, args: &[&str], calls: &[Value]) -> Vec<Value> {
    let mut child = f
        .cmd(args)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::inherit())
        .spawn()
        .unwrap();
    let mut stdin = child.stdin.take().unwrap();
    let mut msgs = vec![
        json!({ "jsonrpc": "2.0", "id": 0, "method": "initialize",
                "params": { "protocolVersion": "2025-06-18", "capabilities": {}, "clientInfo": { "name": "test", "version": "1" } } }),
        json!({ "jsonrpc": "2.0", "method": "notifications/initialized" }),
    ];
    msgs.extend(calls.iter().cloned());
    for m in &msgs {
        writeln!(stdin, "{m}").unwrap();
    }
    drop(stdin);
    let mut out = String::new();
    child
        .stdout
        .take()
        .unwrap()
        .read_to_string(&mut out)
        .unwrap();
    child.wait().unwrap();
    out.lines()
        .map(|l| serde_json::from_str(l).unwrap())
        .collect()
}

fn call(id: u64, name: &str, args: Value) -> Value {
    json!({ "jsonrpc": "2.0", "id": id, "method": "tools/call",
            "params": { "name": name, "arguments": args, "_meta": { "progressToken": id } } })
}

#[test]
fn mcp_server_reads_and_with_permission_writes() {
    if !can_run() {
        eprintln!("skipped: needs node and python3");
        return;
    }
    let f = Fixture::new("mcp");
    let r = mcp(
        &f,
        &["mcp"],
        &[
            json!({ "jsonrpc": "2.0", "id": 1, "method": "tools/list" }),
            call(2, "status", json!({})),
            call(3, "jobs", json!({ "status": "failed" })),
            call(4, "rerun_job", json!({ "job_id": 1001 })),
        ],
    );
    assert_eq!(r[0]["result"]["serverInfo"]["name"], "pitwall");
    assert_eq!(r[1]["result"]["tools"].as_array().unwrap().len(), 9);
    assert_eq!(
        r[2]["result"]["structuredContent"]["targets"][0]["ok"],
        true
    );
    assert_eq!(r[3]["result"]["structuredContent"]["jobs"][0]["id"], 1001);
    assert_eq!(r[4]["error"]["code"], -32602, "read-only by default");
    assert_eq!(f.posts(), "");

    let r = mcp(
        &f,
        &["mcp", "--allow-write"],
        &[
            json!({ "jsonrpc": "2.0", "id": 1, "method": "tools/list" }),
            call(2, "rerun_job", json!({ "job_id": 1001 })),
            call(3, "add_repo", json!({ "repo": "acme/web" })),
            call(4, "repos", json!({})),
        ],
    );
    let by_id = |id: u64| r.iter().find(|m| m["id"] == id).unwrap().clone();
    assert_eq!(by_id(1)["result"]["tools"].as_array().unwrap().len(), 14);
    assert_eq!(by_id(2)["result"]["isError"], false, "{}", by_id(2));
    assert_eq!(f.posts(), "POST repos/acme/app/actions/jobs/1001/rerun\n");
    assert_eq!(by_id(3)["result"]["isError"], false, "{}", by_id(3));
    // The repo change streamed its steps as progress notifications.
    let progress = r
        .iter()
        .filter(|m| m["method"] == "notifications/progress" && m["params"]["progressToken"] == 3)
        .count();
    assert!(progress > 0);
    // And the next answer already shows it: the server polled again after the change.
    let repos = by_id(4)["result"]["structuredContent"]["repos"].clone();
    assert!(
        repos
            .as_array()
            .unwrap()
            .iter()
            .any(|x| x["repo"] == "acme/web"),
        "{repos}"
    );
}

#[test]
fn eta_predicts_a_push_from_the_repo_in_this_folder() {
    if !can_run() {
        eprintln!("skipped: needs node and python3");
        return;
    }
    let f = Fixture::new("eta");
    // A clone of acme/app: the repo comes from its origin remote.
    let clone = f.dir.join("clone");
    std::fs::create_dir_all(&clone).unwrap();
    let git = |args: &[&str]| {
        let o = Command::new("git")
            .args(args)
            .current_dir(&clone)
            .output()
            .unwrap();
        assert!(o.status.success(), "git {args:?}");
    };
    git(&["init", "-q"]);
    git(&["remote", "add", "origin", "git@github.com:acme/app.git"]);

    let o = f
        .cmd(&["eta", "--json"])
        .current_dir(&clone)
        .output()
        .unwrap();
    assert!(o.status.success(), "{}", String::from_utf8_lossy(&o.stderr));
    let e: Value = serde_json::from_slice(&o.stdout).unwrap();
    assert_eq!(e["repo"], "acme/app");
    assert_eq!(e["event"], "push");
    // The newest push run (101) had one job, and its queued copy is ahead of the push.
    assert_eq!(e["jobs"].as_array().unwrap().len(), 1, "{e}");
    assert_eq!(e["jobs"][0]["name"], "Unit tests");
    assert_eq!(e["jobsAhead"], 1);
    assert!(
        e["summary"]
            .as_str()
            .unwrap()
            .starts_with("A push to acme/app "),
        "{e}"
    );

    // The PR's runs give a different job list.
    let pr = f.json(&["eta", "app", "--event", "pull_request"]);
    assert_eq!(pr["jobs"].as_array().unwrap().len(), 2, "{pr}");

    // --brief is one line, and says nothing when there's nothing to say.
    let brief = f.run(&["eta", "acme/app", "--brief"]);
    let line = String::from_utf8_lossy(&brief.stdout);
    assert!(
        line.starts_with("pitwall: A push to acme/app") && line.lines().count() == 1,
        "{line}"
    );
    let quiet = f.run(&["eta", "nope", "--brief"]);
    assert!(quiet.status.success() && quiet.stdout.is_empty());
    assert!(!f.run(&["eta", "nope"]).status.success());

    // The hook: added once, kept on a second run, and never replaces someone else's.
    let hook = clone.join(".git/hooks/pre-push");
    for _ in 0..2 {
        let o = f
            .cmd(&["eta", "--install-hook"])
            .current_dir(&clone)
            .output()
            .unwrap();
        assert!(o.status.success(), "{}", String::from_utf8_lossy(&o.stderr));
    }
    assert!(std::fs::read_to_string(&hook)
        .unwrap()
        .contains("pitwall eta --brief"));
    std::fs::write(&hook, "#!/bin/sh\necho mine\n").unwrap();
    let o = f
        .cmd(&["eta", "--install-hook"])
        .current_dir(&clone)
        .output()
        .unwrap();
    assert!(!o.status.success());
    assert_eq!(
        std::fs::read_to_string(&hook).unwrap(),
        "#!/bin/sh\necho mine\n"
    );

    // And over MCP.
    let out = mcp(
        &f,
        &["mcp"],
        &[call(2, "push_eta", json!({ "repo": "app" }))],
    );
    let r = out.iter().find(|m| m["id"] == 2).unwrap();
    assert_eq!(r["result"]["structuredContent"]["repo"], "acme/app", "{r}");
}
