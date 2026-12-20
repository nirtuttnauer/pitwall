//! `pitwall` end to end, with nothing real behind it: the pretend cluster host from
//! test/fake-cluster (ssh, kubectl and helm, in Node), a pretend GitHub API served here, and a
//! fake `gh` that writes down the POSTs it is asked to make.

use serde_json::{json, Value};
use std::io::{Read, Write};
use std::path::{Path, PathBuf};
use std::process::{Command, Output, Stdio};
use std::sync::OnceLock;

mod common;

use common::BIN;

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
    pitwall_core::format::iso(t)
}

/// The GitHub API objects shared with the page's tests: test/fixtures/github.json.
fn github_api() -> &'static Value {
    static FIXTURE: OnceLock<Value> = OnceLock::new();
    FIXTURE.get_or_init(|| {
        serde_json::from_str(include_str!("../../../test/fixtures/github.json")).unwrap()
    })
}

/// One GitHub API object from the shared fixture, with `fields` merged over it.
fn fixture(base: &Value, fields: Value) -> Value {
    let mut object = base.clone();
    for (key, value) in fields.as_object().unwrap() {
        object[key] = value.clone();
    }
    object
}

/// GitHub for one repo, acme/app: a finished PR run with a failure, and a run still queued.
fn github() -> String {
    let api = github_api();
    let job = |id: u64, run: u64, name: &str, status: &str, conclusion: Value, mins: i64| {
        fixture(
            &api["job"],
            json!({ "id": id, "run_id": run, "name": name, "status": status, "conclusion": conclusion,
                    "created_at": iso(mins), "started_at": if status == "queued" { Value::Null } else { iso(mins - 1).into() },
                    "completed_at": if status == "completed" { iso(mins - 6).into() } else { Value::Null },
                    "html_url": format!("https://github.com/acme/app/actions/runs/{run}/job/{id}"),
                    "steps": [{ "name": "Run tests", "status": "completed", "conclusion": conclusion, "number": 1 }] }),
        )
    };
    let runs = json!({ "workflow_runs": [
        fixture(&api["run"], json!({ "id": 100, "display_title": "Fix the cart", "head_branch": "fix-cart",
                "event": "pull_request", "conclusion": "failure", "run_attempt": 1, "pull_requests": [], "head_sha": "abc123" })),
        fixture(&api["run"], json!({ "id": 101, "display_title": "Bump deps", "status": "queued", "conclusion": null,
                "run_attempt": 1, "pull_requests": [], "head_sha": "def456" })),
    ]});
    let pulls = json!([{ "number": 7, "head": { "ref": "fix-cart", "repo": { "full_name": "acme/app" } } }]);
    let jobs100 = json!({ "jobs": [
        job(1001, 100, "Unit tests", "completed", "failure".into(), 30),
        job(1002, 100, "Lint", "completed", "success".into(), 30),
    ]});
    let jobs101 = json!({ "jobs": [job(1003, 101, "Unit tests", "queued", Value::Null, 4)] });

    common::serve(move |path| {
        let p = path.split('?').next().unwrap_or("");
        let body = match p {
            "/repos/acme/app/actions/runs" => runs.to_string(),
            "/repos/acme/app/pulls" => pulls.to_string(),
            "/repos/acme/app/actions/runs/100/jobs" => jobs100.to_string(),
            "/repos/acme/app/actions/runs/101/jobs" => jobs101.to_string(),
            _ if p.ends_with("/actions/runs") => json!({ "workflow_runs": [] }).to_string(),
            _ if p.ends_with("/pulls") => "[]".into(),
            _ => return common::Reply::json_not_found(),
        };
        common::Reply::json(body)
    })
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
            // This machine's registered runners stay out of the test: proposals read them.
            (
                "PITWALL_RUNNERS".into(),
                dir.join("runners").display().to_string(),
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

    /// The audit log's entries, oldest first: audit.jsonl sits beside config.json.
    fn audit(&self) -> Vec<Value> {
        std::fs::read_to_string(self.dir.join("audit.jsonl"))
            .unwrap_or_default()
            .lines()
            .filter_map(|l| serde_json::from_str(l).ok())
            .collect()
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

    let g = f.json(&["graph"]);
    assert_eq!(g["v"], 1);
    assert_eq!(g["targets"][0]["id"], "pi");
    assert_eq!(g["targets"][0]["ok"], true);
    assert!(!g["targets"][0]["nodes"].as_array().unwrap().is_empty());
    assert_eq!(
        f.json(&["graph", "--target", "pi"])["targets"]
            .as_array()
            .unwrap()
            .len(),
        1
    );
    let unknown = f.run(&["graph", "--target", "nope"]);
    assert!(!unknown.status.success());
    assert!(String::from_utf8_lossy(&unknown.stderr).contains("No target"));

    let predict = f.json(&["predict", "--add-bays", "2"]);
    assert_eq!(predict["v"], 1);
    assert_eq!(predict["addBays"], 2);
    assert_eq!(predict["targets"][0]["id"], "pi");
    assert_eq!(predict["targets"][0]["queued"], 1);
    assert!(predict["targets"][0]["current"]["waitP50Seconds"].is_number());
    assert!(predict["targets"][0]["whatIf"]["lastFinishSeconds"].is_number());
    assert!(predict["targets"][0]["jobs"][0]["startsInSeconds"]["typical"].is_number());
    assert_eq!(
        f.json(&["predict", "--target", "Pi"])["targets"]
            .as_array()
            .unwrap()
            .len(),
        1
    );
    let unknown = f.run(&["predict", "--target", "nope"]);
    assert!(!unknown.status.success());
    assert!(String::from_utf8_lossy(&unknown.stderr).contains("No target"));
    let too_many = f.run(&["predict", "--add-bays", "65"]);
    assert!(!too_many.status.success());
    assert!(String::from_utf8_lossy(&too_many.stderr).contains("0 to 64"));
    let predict_text = String::from_utf8(f.run(&["predict"]).stdout).unwrap();
    assert!(predict_text.contains("Pi ·"), "{predict_text}");

    // A fleet file: what the target should serve, against what it does.
    let fleet = f.dir.join("fleet.json");
    std::fs::write(
        &fleet,
        json!({ "targets": [{ "id": "Pi", "repos": ["acme/app", "acme/web"] }] }).to_string(),
    )
    .unwrap();
    let fleet = fleet.to_str().unwrap();
    let plan = f.json(&["fleet", "plan", fleet]);
    assert_eq!(plan["v"], 1);
    assert_eq!(plan["targets"][0]["id"], "pi");
    assert_eq!(plan["targets"][0]["name"], "Pi");
    assert_eq!(plan["targets"][0]["add"], json!(["acme/web"]));
    assert_eq!(plan["targets"][0]["remove"], json!([]));
    assert_eq!(plan["targets"][0]["same"], json!(["acme/app"]));
    assert_eq!(plan["add"], 1);
    assert_eq!(plan["remove"], 0);
    let plan_text = String::from_utf8(f.run(&["fleet", "plan", fleet]).stdout).unwrap();
    assert!(
        plan_text.contains("pi (Pi)")
            && plan_text.contains("+ acme/web")
            && plan_text.contains("= 1 unchanged")
            && plan_text.contains("1 target, 1 to add, 0 to remove"),
        "{plan_text}"
    );
    let bad_fleet = f.dir.join("bad-fleet.json");
    std::fs::write(
        &bad_fleet,
        r#"{"targets":[{"id":"nope","repos":["acme/app"]}]}"#,
    )
    .unwrap();
    let bad = f.run(&["fleet", "plan", bad_fleet.to_str().unwrap()]);
    assert!(!bad.status.success());
    assert!(String::from_utf8_lossy(&bad.stderr).contains("No target"));
    let bad = f.run(&["fleet", "plan", "no-such-file.json"]);
    assert!(!bad.status.success());
    assert!(String::from_utf8_lossy(&bad.stderr).contains("Couldn't read the fleet file"));

    let text = String::from_utf8(f.run(&["status"]).stdout).unwrap();
    assert!(text.contains("Pi") && text.contains("1 queued"), "{text}");
    let tree = String::from_utf8(f.run(&["graph"]).stdout).unwrap();
    assert!(tree.contains("Pi · up") && tree.contains("free"), "{tree}");
}

#[test]
fn cost_ledgers_the_stored_history() {
    let f = Fixture::new("cost");
    let now = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap()
        .as_millis() as i64;
    let hour = 3_600_000i64;
    let records = [
        json!({"id": 1, "repo": "acme/app", "started": now - 2*hour, "completed": now - hour, "target": "pi"}),
        json!({"id": 2, "repo": "acme/app", "started": now - 3*hour, "completed": now - hour, "target": "pi"}),
        json!({"id": 3, "repo": "acme/web", "started": now - 4*hour, "completed": now - 3*hour}),
        // No completed time: it never took a measured bay-hour.
        json!({"id": 4, "repo": "acme/web", "started": now - hour}),
        // Older than the default window.
        json!({"id": 5, "repo": "acme/web", "started": now - 40*24*hour, "completed": now - 40*24*hour + hour}),
    ];
    let history: String = records.iter().map(|r| format!("{r}\n")).collect();
    std::fs::write(f.dir.join("history.jsonl"), history).unwrap();

    let doc = f.json(&["cost"]);
    assert_eq!(doc["v"], 1);
    assert_eq!(doc["days"], 30);
    assert!(doc["hourly"].is_null() && doc["totalCost"].is_null());
    assert_eq!(doc["totalBayHours"].as_f64().unwrap(), 4.0);
    assert_eq!(doc["targets"][0]["id"], "pi");
    assert_eq!(doc["targets"][0]["name"], "Pi");
    assert_eq!(doc["targets"][0]["jobs"], 2);
    assert_eq!(doc["targets"][1]["id"], "unknown");
    assert_eq!(doc["targets"][1]["name"], "unknown");
    assert_eq!(doc["repos"][0]["repo"], "acme/app");
    assert_eq!(doc["repos"][0]["bayHours"].as_f64().unwrap(), 3.0);

    let priced = f.json(&["cost", "--hourly", "0.1"]);
    assert_eq!(priced["hourly"], 0.1);
    assert!((priced["totalCost"].as_f64().unwrap() - 0.4).abs() < 1e-9);
    let wide = f.json(&["cost", "--days", "365"]);
    assert_eq!(wide["totalBayHours"].as_f64().unwrap(), 5.0);

    let text = String::from_utf8(f.run(&["cost", "--hourly", "0.1"]).stdout).unwrap();
    assert!(
        text.starts_with("Last 30 days · 3 jobs · 4.0 bay-hours\n"),
        "{text}"
    );
    assert!(text.contains("Pi"), "{text}");
    assert!(text.contains("Repos\n"), "{text}");
    assert!(text.contains("Estimated cost at 0.1/hour: 0.40"), "{text}");
    assert!(!String::from_utf8(f.run(&["cost"]).stdout)
        .unwrap()
        .contains("Estimated cost"));

    // The demo costs its fictional history, and a bad flag is a readable error.
    let demo = f.json(&["--demo", "cost", "--hourly", "0.08"]);
    assert!(demo["totalBayHours"].as_f64().unwrap() > 0.0);
    assert!(!demo["targets"].as_array().unwrap().is_empty());
    for (args, why) in [
        (vec!["cost", "--days", "0"], "1 to 365"),
        (vec!["cost", "--days", "366"], "1 to 365"),
        (vec!["cost", "--hourly", "-1"], "non-negative"),
        (vec!["cost", "--hourly", "nan"], "non-negative"),
        (vec!["cost", "--hourly", "lots"], "takes a number"),
    ] {
        let o = f.run(&args);
        assert!(!o.status.success(), "{args:?}");
        assert!(
            String::from_utf8_lossy(&o.stderr).contains(why),
            "{args:?}: {}",
            String::from_utf8_lossy(&o.stderr)
        );
    }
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

    // Each applied repo change is in the local audit log, and `pitwall audit` reads it.
    let audit = f.audit();
    for op in ["add", "remove"] {
        assert!(
            audit.iter().any(|e| e["source"] == "cli"
                && e["action"] == "repo"
                && e["target"] == "Pi"
                && e["detail"]["op"] == op
                && e["detail"]["repo"] == "acme/web"
                && e["ok"] == true),
            "{op}: {audit:?}"
        );
    }
    let seen = f.json(&["audit"]);
    assert!(
        seen.as_array()
            .unwrap()
            .iter()
            .any(|e| e["detail"]["repo"] == "acme/web"),
        "{seen}"
    );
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
            call(5, "predict", json!({ "add_bays": 1 })),
        ],
    );
    assert_eq!(r[0]["result"]["serverInfo"]["name"], "pitwall");
    assert_eq!(r[1]["result"]["tools"].as_array().unwrap().len(), 18);
    assert_eq!(
        r[2]["result"]["structuredContent"]["targets"][0]["ok"],
        true
    );
    assert_eq!(r[3]["result"]["structuredContent"]["jobs"][0]["id"], 1001);
    assert_eq!(r[4]["error"]["code"], -32602, "read-only by default");
    assert_eq!(r[5]["result"]["structuredContent"]["addBays"], 1);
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
    assert_eq!(by_id(1)["result"]["tools"].as_array().unwrap().len(), 23);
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
fn mcp_proposes_without_changing_anything() {
    if !can_run() {
        eprintln!("skipped: needs node and python3");
        return;
    }
    let f = Fixture::new("propose");
    let fleet = f.dir.join("fleet.json");
    std::fs::write(&fleet, r#"{"targets":[{"id":"pi","repos":["acme/web"]}]}"#).unwrap();
    // Sampled peaks for the repo the fake scale set serves, so right-sizing has something to measure.
    let now = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap()
        .as_millis() as i64;
    let history: String = (0..8)
        .map(|i| {
            json!({ "id": i, "repo": "acme/app", "name": "Unit tests", "result": "success",
                    "started": now - 600_000, "completed": now - 60_000,
                    "cpuPeak": 700, "memPeak": 600 << 20, "target": "pi" })
            .to_string()
                + "\n"
        })
        .collect();
    std::fs::write(f.dir.join("history.jsonl"), history).unwrap();
    let config = std::fs::read_to_string(f.dir.join("config.json")).unwrap();
    let cluster = std::fs::read_to_string(f.dir.join("cluster.json")).unwrap();
    // A bundle to propose importing: one new history record, one health sample and a config.
    let bundle = f.dir.join("bundle.json");
    std::fs::write(
        &bundle,
        json!({
            "v": 1, "at": now,
            "config": serde_json::from_str::<Value>(&config).unwrap(),
            "history": [{ "id": 999, "repo": "acme/app", "name": "Imported", "completed": now }],
            "health": [{ "t": now, "target": "pi", "load": 1 }],
        })
        .to_string(),
    )
    .unwrap();
    let history_file = std::fs::read_to_string(f.dir.join("history.jsonl")).unwrap();

    let r = mcp(
        &f,
        &["mcp"],
        &[
            call(
                2,
                "propose_fleet_change",
                json!({ "file": fleet.display().to_string() }),
            ),
            call(3, "propose_rightsize", json!({ "target": "Pi" })),
            call(4, "propose_runner_setup", json!({ "repos": "acme/app" })),
            call(
                5,
                "propose_import",
                json!({ "file": bundle.display().to_string() }),
            ),
            call(6, "rerun_job", json!({ "job_id": 1001 })),
        ],
    );
    let by_id = |id: u64| r.iter().find(|m| m["id"] == id).unwrap().clone();

    // Every proposal has the same shape, and says it applies nothing.
    for id in [2, 3, 4, 5] {
        let m = by_id(id);
        assert_eq!(m["result"]["isError"], false, "{m}");
        let d = &m["result"]["structuredContent"];
        assert_eq!(d["applies"], false, "{d}");
        assert!(d["at"].as_i64().unwrap() > 0);
        assert!(d["kind"].is_string() && d["summary"].is_string());
        assert!(d["detail"].is_object());
        assert!(!d["approve_with"].as_str().unwrap().is_empty());
    }
    // The fleet proposal is the plan, with the command that would apply it.
    let d = &by_id(2)["result"]["structuredContent"];
    assert_eq!(d["detail"]["add"], 1);
    assert_eq!(d["detail"]["remove"], 1);
    assert_eq!(
        d["approve_with"],
        format!("pitwall fleet apply {} --yes", fleet.display())
    );
    // Right-sizing measures this repo against the fake scale set's 1600m request.
    let d = &by_id(3)["result"]["structuredContent"];
    let repo = &d["detail"]["targets"][0]["repos"][0];
    assert_eq!(repo["repo"], "acme/app");
    assert_eq!(repo["runs"], 8);
    assert_eq!(repo["verdict"], "over");
    let yaml = repo["yaml"].as_str().unwrap();
    assert!(yaml.contains("cpu: 900m"), "{yaml}");
    // The runner setup has the config.sh arguments, with no token fetched.
    let d = &by_id(4)["result"]["structuredContent"];
    assert_eq!(d["approve_with"], "pitwall host-runner add acme/app");
    let args = d["detail"]["runners"][0]["configArgs"].as_array().unwrap();
    assert!(args.iter().any(|a| a == "--unattended"));
    assert!(args.iter().any(|a| a == "<registration-token>"));
    // The import proposal is the dry-run summary, with the command that would do it.
    let d = &by_id(5)["result"]["structuredContent"];
    assert_eq!(d["kind"], "import");
    assert_eq!(d["detail"]["dryRun"], true);
    assert_eq!(d["detail"]["history"]["added"], 1);
    assert_eq!(d["detail"]["health"]["added"], 1);
    assert_eq!(d["detail"]["config"]["wouldWrite"], true);
    assert!(d["summary"].as_str().unwrap().contains("1 history record"));
    assert_eq!(
        d["approve_with"],
        format!("pitwall import {} --yes", bundle.display())
    );
    // The write tool is still refused: proposing doesn't open the door.
    assert_eq!(by_id(6)["error"]["code"], -32602);

    // Nothing changed: no POST to GitHub, the same config and cluster, no runner registered.
    assert!(
        !f.posts().lines().any(|l| l.starts_with("POST")),
        "{}",
        f.posts()
    );
    assert_eq!(
        std::fs::read_to_string(f.dir.join("config.json")).unwrap(),
        config
    );
    assert_eq!(
        std::fs::read_to_string(f.dir.join("cluster.json")).unwrap(),
        cluster
    );
    // The import wrote nothing either: same history, and no health file was created.
    assert_eq!(
        std::fs::read_to_string(f.dir.join("history.jsonl")).unwrap(),
        history_file
    );
    assert!(!f.dir.join("health.jsonl").exists());
    assert!(!f.dir.join("runners").join("runners.json").exists());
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

/// The target's scale sets, by GitHub URL.
fn scale_set_urls(f: &Fixture) -> Vec<String> {
    f.cluster()["ars"]
        .as_array()
        .unwrap()
        .iter()
        .map(|a| a["url"].as_str().unwrap().to_string())
        .collect()
}

#[test]
fn a_fleet_file_is_applied_for_real() {
    if !can_run() {
        eprintln!("skipped: needs node and python3");
        return;
    }
    let f = Fixture::new("fleet-apply");
    // Two scale sets on the target, so removing one still leaves one to copy settings from.
    let mut c = f.cluster();
    c["namespaces"]
        .as_array_mut()
        .unwrap()
        .push("arc-old".into());
    c["ars"].as_array_mut().unwrap().push(json!({
        "ns": "arc-old", "release": "pi-k3s-old",
        "url": "https://github.com/acme/old", "label": "pi-k3s"
    }));
    std::fs::write(f.dir.join("cluster.json"), c.to_string()).unwrap();
    let fleet = f.dir.join("fleet.json");
    std::fs::write(
        &fleet,
        json!({ "targets": [{ "id": "Pi", "repos": ["acme/app", "acme/new"] }] }).to_string(),
    )
    .unwrap();
    let fleet = fleet.to_str().unwrap();

    // Without --yes it is a dry run: the plan, then a line saying nothing was applied.
    let dry = f.run(&["fleet", "apply", fleet]);
    assert!(
        dry.status.success(),
        "{}",
        String::from_utf8_lossy(&dry.stderr)
    );
    let out = String::from_utf8(dry.stdout).unwrap();
    assert!(
        out.contains("+ acme/new") && out.contains("- acme/old"),
        "{out}"
    );
    assert!(
        out.ends_with("Nothing applied. Pass --yes to apply it.\n"),
        "{out}"
    );
    assert!(scale_set_urls(&f).contains(&"https://github.com/acme/old".to_string()));

    // --yes applies it: the removal first, then the addition, each streamed.
    let o = f.run(&["fleet", "apply", fleet, "--yes"]);
    assert!(o.status.success(), "{}", String::from_utf8_lossy(&o.stderr));
    let err = String::from_utf8_lossy(&o.stderr);
    let removed = err.find("pi: removing acme/old").expect(&err);
    let added = err.find("pi: adding acme/new").expect(&err);
    assert!(removed < added, "{err}");
    let now = scale_set_urls(&f);
    assert!(
        now.contains(&"https://github.com/acme/app".to_string()),
        "{now:?}"
    );
    assert!(
        now.contains(&"https://github.com/acme/new".to_string()),
        "{now:?}"
    );
    assert!(
        !now.contains(&"https://github.com/acme/old".to_string()),
        "{now:?}"
    );

    // Every applied change is in the audit log, one JSON line each, with the documented fields.
    let audit = f.audit();
    for (op, repo) in [("remove", "acme/old"), ("add", "acme/new")] {
        assert!(
            audit.iter().any(|e| e["source"] == "cli"
                && e["action"] == "fleet"
                && e["target"] == "pi"
                && e["detail"]["op"] == op
                && e["detail"]["repo"] == repo
                && e["ok"] == true
                && e["message"].is_string()),
            "{op} {repo}: {audit:?}"
        );
    }
    let mut keys: Vec<&str> = audit[0]
        .as_object()
        .unwrap()
        .keys()
        .map(String::as_str)
        .collect();
    keys.sort_unstable();
    assert_eq!(
        keys,
        ["action", "at", "detail", "message", "ok", "source", "target"]
    );
    // `pitwall audit` reads it back, newest first: the addition came after the removal.
    let seen = f.json(&["audit"]);
    let seen = seen.as_array().unwrap();
    assert_eq!(seen[0]["detail"]["repo"], "acme/new", "{seen:?}");
    assert!(seen.len() >= 2, "{seen:?}");

    // And the same file now plans nothing.
    let plan = f.json(&["fleet", "apply", fleet]);
    assert_eq!(plan["applied"], json!([]));
    assert_eq!(plan["add"], 0);
    assert_eq!(plan["remove"], 0);

    // A JSON apply: each change's result, with the host's last line as its message.
    let back = f.dir.join("back.json");
    std::fs::write(
        &back,
        json!({ "targets": [{ "id": "pi", "repos": ["acme/app"] }] }).to_string(),
    )
    .unwrap();
    let out = f.json(&["fleet", "apply", back.to_str().unwrap(), "--yes"]);
    assert_eq!(out["remove"], 1);
    let done = &out["applied"][0];
    assert_eq!(done["target"], "pi");
    assert_eq!(done["op"], "remove");
    assert_eq!(done["repo"], "acme/new");
    assert_eq!(done["ok"], true);
    assert!(done["message"].is_string(), "{done}");
    assert!(!scale_set_urls(&f).contains(&"https://github.com/acme/new".to_string()));
}

#[test]
fn a_down_target_changes_nothing() {
    if !can_run() {
        eprintln!("skipped: needs node and python3");
        return;
    }
    let f = Fixture::new("fleet-down");
    let mut c = f.cluster();
    c["unreachable"] = true.into();
    std::fs::write(f.dir.join("cluster.json"), c.to_string()).unwrap();
    let fleet = f.dir.join("fleet.json");
    std::fs::write(
        &fleet,
        json!({ "targets": [{ "id": "pi", "repos": ["acme/web"] }] }).to_string(),
    )
    .unwrap();
    let o = f.run(&["fleet", "apply", fleet.to_str().unwrap(), "--yes"]);
    assert!(!o.status.success());
    let err = String::from_utf8_lossy(&o.stderr);
    assert!(err.contains("isn't answering"), "{err}");
    assert!(err.contains("acme/web"), "{err}");
    assert_eq!(scale_set_urls(&f), ["https://github.com/acme/app"]);
    // A change that never applied isn't in the audit log.
    assert!(f.audit().is_empty(), "{:?}", f.audit());
}
