//! `pitwall mcp`: Pitwall as an MCP server on stdio, for Claude and other agents. The tools
//! are the CLI's commands. The ones that change something (rerun, cancel, add or remove a
//! repo's runners) are only offered when the server was started with --allow-write, and are
//! marked destructive so clients ask before each call. The propose_* tools are agent mode:
//! they draft a change (a fleet plan, right-sizing values, a runner setup, an import) and are
//! always offered, because they change nothing - a human approves the command they return.
//!
//! JSON-RPC 2.0, one message per line (the MCP stdio transport). Nothing but protocol
//! messages goes to stdout; anything else goes to stderr.

use crate::ops::{self, Change, Pitwall, JOB_FILTERS};
use pitwall_core::{hostrunner, now_ms};
use serde_json::{json, Value};
use std::io::{BufRead, Write};
use std::path::Path;
use std::sync::{Arc, Mutex};

/// Protocol versions this server speaks, newest first.
const VERSIONS: [&str; 4] = ["2025-11-25", "2025-06-18", "2025-03-26", "2024-11-05"];

const INSTRUCTIONS: &str = "Pitwall watches self-hosted GitHub Actions runners on Kubernetes \
(Actions Runner Controller): each target's nodes and runner bays, the job queue with start \
estimates, recent jobs, pull requests' runs and the hosts' health. Start with `status`. \
`push_eta` predicts how long a push would wait and run; `predict` replays each target's \
queue with more bays. The `propose_*` tools only draft a change (a fleet plan, right-sizing \
values, a runner setup, an import) for a human to approve: they change nothing. Job ids \
and run ids come from `jobs`, `queue` and `pull_requests`. Times are UTC; durations are seconds.";

struct Tool {
    name: &'static str,
    title: &'static str,
    description: &'static str,
    schema: fn() -> Value,
    write: bool,
}

fn no_args() -> Value {
    json!({ "type": "object", "properties": {}, "additionalProperties": false })
}
fn jobs_args() -> Value {
    json!({ "type": "object", "properties": {
        "status": { "type": "string", "enum": JOB_FILTERS, "default": "all",
                    "description": "Which jobs: active = running or queued." },
        "repo": { "type": "string", "description": "Only this repo: owner/name or just name." },
        "author": { "type": "string", "enum": ops::AUTHOR_FILTERS, "default": "all",
                    "description": "Whose jobs: human, bot, or agent (AI coding agents such as Claude, Copilot or Codex, by their app account, branch or commit trailer)." },
        "limit": { "type": "integer", "minimum": 1, "maximum": 500, "default": 25 },
    }, "additionalProperties": false })
}
fn eta_args() -> Value {
    json!({ "type": "object", "properties": {
        "repo": { "type": "string", "description": "owner/name or just name, e.g. acme/webshop (see `repos`)." },
        "event": { "type": "string", "default": "push",
                   "description": "Which runs show the jobs a push starts: push, or pull_request for a PR update." },
    }, "required": ["repo"], "additionalProperties": false })
}
fn graph_args() -> Value {
    json!({ "type": "object", "properties": {
        "target": { "type": "string", "description": "Only this target: its id or name (from `status`)." },
    }, "additionalProperties": false })
}
fn predict_args() -> Value {
    json!({ "type": "object", "properties": {
        "add_bays": { "type": "integer", "minimum": 0, "maximum": ops::MAX_ADD_BAYS, "default": 0,
                      "description": "Imagine this many more free bays on each target." },
        "target": { "type": "string", "description": "Only this target: its id or name (from `status`)." },
    }, "additionalProperties": false })
}
fn fleet_args() -> Value {
    json!({ "type": "object", "properties": {
        "file": { "type": "string", "description": "Path to a fleet file: {\"targets\":[{\"id\":\"pi\",\"repos\":[\"acme/web\"]}]}." },
    }, "required": ["file"], "additionalProperties": false })
}
fn rightsize_args() -> Value {
    json!({ "type": "object", "properties": {
        "target": { "type": "string", "description": "The target to size: its id or name (from `status`)." },
    }, "required": ["target"], "additionalProperties": false })
}
fn runner_setup_args() -> Value {
    json!({ "type": "object", "properties": {
        "repos": { "type": "string", "description": "owner/name, comma-separated (up to 5): one runner per repo." },
        "org": { "type": "string", "description": "Instead, one runner for an organization." },
    }, "additionalProperties": false })
}
fn import_args() -> Value {
    json!({ "type": "object", "properties": {
        "file": { "type": "string", "description": "Path to a Pitwall export bundle (plain JSON, or age-encrypted with $PITWALL_BUNDLE_PASSPHRASE)." },
    }, "required": ["file"], "additionalProperties": false })
}
fn log_args() -> Value {
    json!({ "type": "object", "properties": {
        "job_id": { "type": "integer", "description": "From `jobs`, `queue` or `pull_requests`." },
        "lines": { "type": "integer", "minimum": 0, "maximum": 5000, "default": 200,
                   "description": "Lines from the end of the log; 0 for all of it (can be long)." },
    }, "required": ["job_id"], "additionalProperties": false })
}
fn job_id_args() -> Value {
    json!({ "type": "object", "properties": {
        "job_id": { "type": "integer", "description": "A finished job, from `jobs`." },
    }, "required": ["job_id"], "additionalProperties": false })
}
fn run_id_args() -> Value {
    json!({ "type": "object", "properties": {
        "run_id": { "type": "integer", "description": "A workflow run id (runId in `jobs`)." },
    }, "required": ["run_id"], "additionalProperties": false })
}
fn repo_args() -> Value {
    json!({ "type": "object", "properties": {
        "repo": { "type": "string", "description": "owner/name, e.g. acme/webshop." },
        "target": { "type": "string", "description": "Target id or name; needed only when there is more than one." },
    }, "required": ["repo"], "additionalProperties": false })
}
fn cost_args() -> Value {
    json!({ "type": "object", "properties": {
        "days": { "type": "integer", "minimum": 1, "maximum": ops::MAX_COST_DAYS,
                  "default": ops::COST_DAYS,
                  "description": "The last n days of stored history." },
        "hourly": { "type": "number", "minimum": 0,
                    "description": "Also estimate the cost, at this price per bay-hour." },
    }, "additionalProperties": false })
}
fn audit_args() -> Value {
    json!({ "type": "object", "properties": {
        "limit": { "type": "integer", "minimum": 0, "default": 20,
                   "description": "At most n entries, newest first; 0 for all." },
    }, "additionalProperties": false })
}

const TOOLS: &[Tool] = &[
    Tool { name: "status", title: "Runner status", write: false, schema: no_args,
        description: "Everything at a glance: each target (reachable or not, nodes, bays busy/total, queue), GitHub's state, repos whose latest job failed, and the last six hours' pass rate, wait and run times." },
    Tool { name: "queue", title: "Job queue", write: false, schema: no_args,
        description: "Jobs waiting for a runner, oldest first, with how long each has waited and when it should start (typical, and a quick-to-slow range)." },
    Tool { name: "jobs", title: "Recent jobs", write: false, schema: jobs_args,
        description: "Recent jobs on the runners, running and queued first, then newest first. Filter by status, repo or author (human, bot, AI agent). Each has its job id, run id, author, step, timings and URL." },
    Tool { name: "runners", title: "Nodes and runners", write: false, schema: no_args,
        description: "Each target's nodes with CPU and memory use, and their runner bays: which are busy, with which repo and job, for how long, and how long that job usually takes." },
    Tool { name: "runner_graph", title: "Runner graph", write: false, schema: graph_args,
        description: "One graph of every runner Pitwall knows about: each target (up or down, with its error), its nodes and bays, and on each bay the job it runs (id, repo, name, branch, status, start) or the runner pod starting, or nothing (free). A stable document (v, at, targets) for agents; `target` limits it to one target." },
    Tool { name: "predict", title: "Predict the queue", write: false, schema: predict_args,
        description: "Each target's waiting jobs now, and replayed with more free bays (add_bays): per target the wait p50/p90, when the last job starts and the queue is done, and each job's start range with a quick-to-slow spread. Answers \"if I add 2 runners, what happens to the wait?\"." },
    Tool { name: "fleet_plan", title: "Plan a fleet file", write: false, schema: fleet_args,
        description: "Compare a desired-state fleet file (each target's repos) with what the targets serve now: per target the repos to add and to remove, and the ones already there. Read-only; nothing is applied." },
    Tool { name: "propose_fleet_change", title: "Propose a fleet change", write: false, schema: fleet_args,
        description: "Only proposes: it changes nothing. Runs a fleet file's plan and returns it as a proposal a human approves, with the command to apply it. Never applies it." },
    Tool { name: "propose_rightsize", title: "Propose a runner size", write: false, schema: rightsize_args,
        description: "Only proposes: it changes nothing. For one target, compares each repo's runner request with what its jobs really used in stored history, suggests a request with headroom, gives the exact gha-runner-scale-set values, and the helm command a human would run. Never changes a scale set." },
    Tool { name: "propose_runner_setup", title: "Propose a host runner", write: false, schema: runner_setup_args,
        description: "Only proposes: it registers nothing. Checks a request to make this machine a self-hosted runner (repos, or an org) and returns the check's errors and exposure reasons plus the config.sh arguments it would use, with the pitwall host-runner command a human runs to do it." },
    Tool { name: "propose_import", title: "Propose an import", write: false, schema: import_args,
        description: "Only proposes: it writes nothing. Reads a Pitwall export bundle (plain, or age-encrypted with $PITWALL_BUNDLE_PASSPHRASE), validates and merges it exactly as `pitwall import FILE --dry-run` would (history by id, health by target and time, and a bundle's config after validation), and returns the dry-run summary as a proposal with the command a human runs. It writes no file and never asks a question." },
    Tool { name: "repos", title: "Repos with runners", write: false, schema: no_args,
        description: "The repos the targets serve: recent job counts, pass rate, typical wait and run time, and their latest job." },
    Tool { name: "pull_requests", title: "Pull request runs", write: false, schema: no_args,
        description: "Pull requests with jobs on the runners, newest activity first: passing, failing or running, counting each job's latest attempt, with the failing jobs and their failed step." },
    Tool { name: "machine_health", title: "Machine health", write: false, schema: no_args,
        description: "The hosts' vitals from the latest snapshot (load per CPU, temperature, memory, uptime, Raspberry Pi throttling) and each node's CPU and memory use." },
    Tool { name: "audit", title: "Applied changes", write: false, schema: audit_args,
        description: "The local audit log of applied changes (fleet, repo, host runner, rerun, cancel), newest first, at most limit entries (default 20, 0 for all). Read-only: it only reads audit.jsonl, it changes nothing." },
    Tool { name: "cost", title: "Cost ledger", write: false, schema: cost_args,
        description: "Bay-hours and jobs per target and per repo from stored history over the last days days (default 30, 1 to 365), and with hourly the estimated cost at that price per bay-hour. Read-only: it reads history only, it changes nothing." },
    Tool { name: "push_eta", title: "Predict a push", write: false, schema: eta_args,
        description: "If you pushed to this repo now: how long until its jobs get runners, how long they run, and when it's done (typical, and a quick-to-slow range), job by job, plus the busy bay that frees up first. Use it to answer \"should I push now?\". verdict is clear (starts within a minute), busy (under ten minutes) or backed_up." },
    Tool { name: "job_log", title: "Job log", write: false, schema: log_args,
        description: "The end of a job's log as plain text: live from the runner pod while it runs, from GitHub once it finished." },
    Tool { name: "rerun_job", title: "Rerun a job", write: true, schema: job_id_args,
        description: "Rerun one finished job on GitHub." },
    Tool { name: "rerun_failed_jobs", title: "Rerun failed jobs", write: true, schema: run_id_args,
        description: "Rerun the failed jobs of a finished workflow run on GitHub." },
    Tool { name: "cancel_run", title: "Cancel a run", write: true, schema: run_id_args,
        description: "Cancel a workflow run that is still queued or running." },
    Tool { name: "add_repo", title: "Give a repo runners", write: true, schema: repo_args,
        description: "Give a GitHub repo its own runner scale set on a target (copies an existing one with helm on the host). Takes up to a few minutes." },
    Tool { name: "remove_repo", title: "Take a repo's runners away", write: true, schema: repo_args,
        description: "Remove a repo's runner scale set from a target. Its queued jobs will wait until it has runners again." },
];

pub struct Server {
    pitwall: Pitwall,
    allow_write: bool,
    out: Arc<Mutex<Box<dyn Write + Send>>>,
}

impl Server {
    pub fn new(pitwall: Pitwall, allow_write: bool, out: Box<dyn Write + Send>) -> Self {
        Server {
            pitwall,
            allow_write,
            out: Arc::new(Mutex::new(out)),
        }
    }

    pub fn run(&mut self, input: impl BufRead) {
        for line in input.lines() {
            let Ok(line) = line else { break };
            if line.trim().is_empty() {
                continue;
            }
            let reply = match serde_json::from_str::<Value>(&line) {
                Ok(Value::Array(batch)) => {
                    let replies: Vec<Value> =
                        batch.into_iter().filter_map(|m| self.handle(m)).collect();
                    (!replies.is_empty()).then_some(Value::Array(replies))
                }
                Ok(msg) => self.handle(msg),
                Err(e) => Some(error(Value::Null, -32700, &format!("Parse error: {e}"))),
            };
            if let Some(r) = reply {
                send(&self.out, &r);
            }
        }
    }

    /// One message in, at most one reply out (notifications get none).
    pub fn handle(&mut self, msg: Value) -> Option<Value> {
        let id = msg.get("id").cloned();
        let method = msg.get("method").and_then(Value::as_str).unwrap_or("");
        let params = msg.get("params").cloned().unwrap_or(json!({}));
        let Some(id) = id else {
            return None; // notifications/initialized, notifications/cancelled, …
        };
        if method.is_empty() {
            // A response to something we never asked, or garbage.
            return msg
                .get("result")
                .or(msg.get("error"))
                .is_none()
                .then(|| error(id, -32600, "Invalid request"));
        }
        let result = match method {
            "initialize" => Ok(self.initialize(&params)),
            "ping" => Ok(json!({})),
            "tools/list" => Ok(self.list()),
            "tools/call" => self.call(&params),
            "resources/list" => Ok(json!({ "resources": [] })),
            "resources/templates/list" => Ok(json!({ "resourceTemplates": [] })),
            "prompts/list" => Ok(json!({ "prompts": [] })),
            _ => Err((-32601, format!("Method not found: {method}"))),
        };
        Some(match result {
            Ok(r) => json!({ "jsonrpc": "2.0", "id": id, "result": r }),
            Err((code, m)) => error(id, code, &m),
        })
    }

    fn initialize(&self, params: &Value) -> Value {
        let asked = params["protocolVersion"].as_str().unwrap_or("");
        let version = VERSIONS
            .iter()
            .find(|v| **v == asked)
            .unwrap_or(&VERSIONS[0]);
        let mut instructions = INSTRUCTIONS.to_string();
        if self.pitwall.is_demo() {
            instructions.push_str(" This server shows fictional demo data and changes nothing.");
        } else if !self.allow_write {
            instructions.push_str(" This server is read-only (start it with --allow-write to rerun, cancel or change repos' runners).");
        }
        json!({
            "protocolVersion": version,
            "capabilities": { "tools": { "listChanged": false } },
            "serverInfo": { "name": "pitwall", "title": "Pitwall", "version": env!("CARGO_PKG_VERSION") },
            "instructions": instructions,
        })
    }

    fn offered(&self) -> impl Iterator<Item = &'static Tool> + '_ {
        TOOLS.iter().filter(|t| !t.write || self.allow_write)
    }

    fn list(&self) -> Value {
        let tools: Vec<Value> = self
            .offered()
            .map(|t| {
                json!({
                    "name": t.name,
                    "title": t.title,
                    "description": t.description,
                    "inputSchema": (t.schema)(),
                    "annotations": {
                        "title": t.title,
                        "readOnlyHint": !t.write,
                        "destructiveHint": t.write,
                        "idempotentHint": !t.write,
                        "openWorldHint": true,
                    },
                })
            })
            .collect();
        json!({ "tools": tools })
    }

    fn call(&mut self, params: &Value) -> Result<Value, (i64, String)> {
        let name = params["name"].as_str().unwrap_or("");
        let args = params.get("arguments").cloned().unwrap_or(json!({}));
        if !self.offered().any(|t| t.name == name) {
            let hint = if TOOLS.iter().any(|t| t.name == name) {
                " (it changes things, so this server must be started with --allow-write)"
            } else {
                ""
            };
            return Err((-32602, format!("Unknown tool: {name}{hint}")));
        }
        let progress = params["_meta"]["progressToken"].clone();
        Ok(match self.tool(name, &args, progress) {
            Ok(v) => json!({
                "content": [{ "type": "text", "text": serde_json::to_string_pretty(&v).unwrap_or_default() }],
                "structuredContent": v,
                "isError": false,
            }),
            // Tool failures go back as results, so the model can read them and adjust.
            Err(e) => json!({ "content": [{ "type": "text", "text": e }], "isError": true }),
        })
    }

    fn tool(&mut self, name: &str, args: &Value, progress: Value) -> Result<Value, String> {
        let id = |key: &str| {
            args[key]
                .as_u64()
                .filter(|n| *n > 0)
                .ok_or(format!("{key} must be a positive whole number."))
        };
        let p = &mut self.pitwall;
        let change = match name {
            "status" => return Ok(ops::status(&p.snapshot(), p.is_demo())),
            "queue" => return Ok(ops::queue(&p.snapshot())),
            "jobs" => {
                let limit = args["limit"].as_u64().unwrap_or(25).clamp(1, 500) as usize;
                return ops::jobs(
                    &p.snapshot(),
                    args["status"].as_str().unwrap_or("all"),
                    args["repo"].as_str(),
                    args["author"].as_str(),
                    limit,
                );
            }
            "runners" => return Ok(ops::runners(&p.snapshot())),
            "runner_graph" => return ops::graph(&p.snapshot(), args["target"].as_str()),
            "predict" => {
                return ops::predict(
                    &p.snapshot(),
                    args["add_bays"].as_u64().unwrap_or(0) as usize,
                    args["target"].as_str(),
                )
            }
            "fleet_plan" => {
                let file = args["file"].as_str().ok_or("file is required.")?;
                return p.fleet_plan(Path::new(file));
            }
            "propose_fleet_change" => {
                let file = args["file"].as_str().ok_or("file is required.")?;
                // The plan reads the targets; it never applies anything.
                let plan = p.fleet_plan(Path::new(file))?;
                let n = |key: &str| plan[key].as_u64().unwrap_or(0);
                let targets = plan["targets"].as_array().map_or(0, Vec::len);
                return Ok(proposal(
                    "fleet_change",
                    format!(
                        "Fleet plan for {file}: {} repo(s) to add, {} to remove across {targets} target(s).",
                        n("add"),
                        n("remove")
                    ),
                    plan,
                    format!("pitwall fleet apply {file} --yes"),
                ));
            }
            "propose_rightsize" => {
                let target = args["target"].as_str().ok_or("target is required.")?;
                let sizing = p.rightsize(target)?;
                let t = &sizing["targets"][0];
                let changing = t["repos"]
                    .as_array()
                    .map(|rs| {
                        rs.iter()
                            .filter(|r| r["verdict"] != "fits" && r["suggest"].is_object())
                            .count()
                    })
                    .unwrap_or(0);
                let after = if t["baysAfter"].is_null() {
                    "no bay change".to_string()
                } else {
                    format!("{} bays after", t["baysAfter"])
                };
                return Ok(proposal(
                    "rightsize",
                    format!(
                        "Right-size {} ({}): {changing} repo(s) would change; {} bays now, {after}.",
                        t["name"].as_str().unwrap_or(""),
                        t["id"].as_str().unwrap_or(""),
                        t["baysNow"]
                    ),
                    sizing,
                    "merge the values into your gha-runner-scale-set, then: helm upgrade <release> oci://ghcr.io/actions/actions-runner-controller-charts/gha-runner-scale-set -n <namespace> -f values.yaml".to_string(),
                ));
            }
            "propose_runner_setup" => {
                let repos = args["repos"].as_str().unwrap_or("").trim();
                let org = args["org"].as_str().unwrap_or("").trim();
                if repos.is_empty() && org.is_empty() {
                    return Err("Give repos (owner/name) or org.".into());
                }
                let input = json!({
                    "scope": if org.is_empty() { "repos" } else { "org" },
                    "repos": repos,
                    "org": org,
                    "group": "", "watch": "", "labels": "", "name": "",
                });
                // check() reads GitHub and this machine's records; it registers nothing.
                let checked = hostrunner::check(&input)?;
                return runner_setup_proposal(checked);
            }
            "propose_import" => {
                let file = args["file"].as_str().ok_or("file is required.")?;
                return import_proposal(p, file);
            }
            "repos" => return Ok(ops::repos(&p.snapshot())),
            "pull_requests" => return Ok(ops::prs(&p.snapshot())),
            "machine_health" => return Ok(ops::health(&p.snapshot())),
            "audit" => {
                let limit = match args.get("limit") {
                    None | Some(Value::Null) => 20,
                    Some(v) => v
                        .as_u64()
                        .map(|n| n as usize)
                        .ok_or("--limit takes a whole number")?,
                };
                return Ok(ops::audit(&p.audit_path(), limit));
            }
            "cost" => {
                let days = match args.get("days") {
                    None | Some(Value::Null) => ops::COST_DAYS,
                    Some(v) => v
                        .as_u64()
                        .map(|n| n as usize)
                        .ok_or("--days takes a whole number")?,
                };
                let hourly =
                    match args.get("hourly") {
                        None | Some(Value::Null) => None,
                        Some(v) => Some(v.as_f64().ok_or_else(|| {
                            format!("--hourly takes a number, like 0.08, not {v}")
                        })?),
                    };
                return p.cost(days, hourly);
            }
            "push_eta" => {
                let repo = args["repo"].as_str().ok_or("repo is required.")?;
                return ops::eta(&p.snapshot(), repo, args["event"].as_str());
            }
            "job_log" => {
                let lines = args["lines"].as_u64().unwrap_or(200).min(5000) as usize;
                return p.log(id("job_id")?, lines);
            }
            "rerun_job" => p.check_rerun_job(id("job_id")?)?,
            "rerun_failed_jobs" => p.check_rerun_failed(id("run_id")?)?,
            "cancel_run" => p.check_cancel_run(id("run_id")?)?,
            "add_repo" | "remove_repo" => {
                let repo = args["repo"].as_str().ok_or("repo is required.")?;
                let op = if name == "add_repo" { "add" } else { "remove" };
                p.check_repo(op, repo, args["target"].as_str())?
            }
            _ => return Err(format!("Unknown tool: {name}")),
        };
        self.apply(&change, progress)
    }

    /// Repo changes take minutes: each step goes out as a progress notification when the
    /// client asked for them.
    fn apply(&mut self, change: &Change, token: Value) -> Result<Value, String> {
        let out = self.out.clone();
        let mut n = 0;
        let mut result = self.pitwall.apply(change, move |line| {
            n += 1;
            if !token.is_null() {
                send(
                    &out,
                    &json!({ "jsonrpc": "2.0", "method": "notifications/progress",
                    "params": { "progressToken": token, "progress": n, "message": line } }),
                );
            }
        })?;
        result["change"] = change.describe().into();
        Ok(result)
    }
}

/// A proposal, as agent mode returns it: a drafted change with the command a human runs to
/// approve it. It carries `applies: false` because nothing was, or will be, applied here.
fn proposal(kind: &str, summary: String, detail: Value, approve_with: String) -> Value {
    json!({
        "at": now_ms(),
        "kind": kind,
        "summary": summary,
        "detail": detail,
        "applies": false,
        "approve_with": approve_with,
    })
}

/// The runner-setup proposal from a `hostrunner::check` answer: what it would register, the
/// config.sh arguments (with a placeholder token: no token is fetched unless a human approves),
/// and the command that does it for real.
fn runner_setup_proposal(checked: Value) -> Result<Value, String> {
    let request: hostrunner::Request = serde_json::from_value(checked["request"].clone())
        .map_err(|e| format!("The check returned no runner request: {e}"))?;
    let runners: Vec<Value> = hostrunner::instances(&request)
        .iter()
        .map(|i| {
            json!({
                "name": i.name,
                "url": i.url,
                "configArgs": hostrunner::config_args(i, &request, "<registration-token>"),
            })
        })
        .collect();
    let errors = checked["errors"].clone();
    let reasons = checked["reasons"].clone();
    let subject = if request.scope == "org" {
        request.org.clone()
    } else {
        request.repos.join(", ")
    };
    let summary = match errors.as_object().filter(|e| !e.is_empty()) {
        Some(e) => format!(
            "Register this machine for {subject}: the check found {} problem(s) to fix first.",
            e.len()
        ),
        None if reasons.as_array().is_some_and(|r| !r.is_empty()) => format!(
            "Register this machine for {subject}: {} runner(s); a human must accept what it exposes.",
            runners.len()
        ),
        None => format!(
            "Register this machine for {subject}: {} runner(s), checked and ready for a human to approve.",
            runners.len()
        ),
    };
    let approve_with = if request.scope == "org" {
        format!("pitwall host-runner add --org {}", request.org)
    } else {
        format!("pitwall host-runner add {}", request.repos.join(" "))
    };
    Ok(proposal(
        "runner_setup",
        summary,
        json!({
            "request": checked["request"],
            "errors": errors,
            "reasons": reasons,
            "runners": runners,
        }),
        approve_with,
    ))
}

/// The import proposal: what `pitwall import FILE --dry-run` would do, merged in memory only.
/// A bundle's config is proposed too (a dry run validates it and asks nothing); without one
/// only history and health are merged. It writes no file and never asks, so it is always
/// offered, like the other propose_* tools.
fn import_proposal(p: &Pitwall, file: &str) -> Result<Value, String> {
    if p.is_demo() {
        return Err(ops::DEMO_REFUSAL.into());
    }
    let bytes = std::fs::read(file).map_err(|e| format!("{file}: {e}"))?;
    let text = if ops::is_encrypted(&bytes) {
        let passphrase = std::env::var("PITWALL_BUNDLE_PASSPHRASE")
            .ok()
            .filter(|p| !p.is_empty())
            .ok_or_else(|| {
                format!(
                    "{file}: a passphrase is needed for it: set PITWALL_BUNDLE_PASSPHRASE \
                     (the MCP server can't ask)"
                )
            })?;
        ops::decrypt_bundle(&bytes, &passphrase).map_err(|e| format!("{file}: {e}"))?
    } else {
        String::from_utf8(bytes)
            .map_err(|_| format!("{file}: isn't a Pitwall export (not JSON text)"))?
    };
    let bundle = ops::parse_bundle(&text)?;
    let with_config = bundle.get("config").is_some_and(|c| !c.is_null());
    let summary = ops::import_bundle(
        &bundle,
        p.sync(),
        with_config,
        true,
        true,
        // A dry run never asks; if that ever changes, say so instead of hanging the server.
        |_, _| Err("An import proposal never asks a question.".into()),
        now_ms(),
    )?;
    let added = |what: &str| summary[what]["added"].as_u64().unwrap_or(0);
    let count = |n: u64, one: &str, many: &str| format!("{n} {}", if n == 1 { one } else { many });
    let mut sentence = format!(
        "{} and {} would be added",
        count(added("history"), "history record", "history records"),
        count(added("health"), "health sample", "health samples"),
    );
    if summary["config"]["wouldWrite"] == true {
        sentence.push_str("; the config would be written");
    }
    Ok(proposal(
        "import",
        sentence,
        summary,
        format!("pitwall import {} --yes", shell_quote(file)),
    ))
}

/// A word as a shell would read it back, for a command shown to a human (nothing runs it).
fn shell_quote(s: &str) -> String {
    let safe = |c: char| c.is_ascii_alphanumeric() || "-_./:@%+=,".contains(c);
    if !s.is_empty() && s.chars().all(safe) {
        return s.to_string();
    }
    format!("'{}'", s.replace('\'', "'\\''"))
}

fn send(out: &Arc<Mutex<Box<dyn Write + Send>>>, msg: &Value) {
    let mut o = out.lock().unwrap();
    let _ = writeln!(o, "{msg}");
    let _ = o.flush();
}

fn error(id: Value, code: i64, message: &str) -> Value {
    json!({ "jsonrpc": "2.0", "id": id, "error": { "code": code, "message": message } })
}

#[cfg(test)]
mod tests {
    use super::*;
    use pitwall_core::config::Config;

    fn server(write: bool) -> Server {
        Server::new(Pitwall::demo(), write, Box::new(std::io::sink()))
    }
    fn call(s: &mut Server, name: &str, args: Value) -> Value {
        s.handle(json!({ "jsonrpc": "2.0", "id": 7, "method": "tools/call",
                         "params": { "name": name, "arguments": args } }))
            .unwrap()
    }

    #[test]
    fn initializes_with_the_clients_version() {
        let mut s = server(false);
        let r = s
            .handle(json!({ "jsonrpc": "2.0", "id": 1, "method": "initialize",
                "params": { "protocolVersion": "2025-06-18", "capabilities": {},
                            "clientInfo": { "name": "t", "version": "1" } } }))
            .unwrap();
        assert_eq!(r["id"], 1);
        assert_eq!(r["result"]["protocolVersion"], "2025-06-18");
        assert_eq!(r["result"]["serverInfo"]["name"], "pitwall");
        assert!(r["result"]["capabilities"]["tools"].is_object());
        let r = s
            .handle(json!({ "jsonrpc": "2.0", "id": 2, "method": "initialize",
                            "params": { "protocolVersion": "1999-01-01" } }))
            .unwrap();
        assert_eq!(r["result"]["protocolVersion"], VERSIONS[0]);
        assert!(s
            .handle(json!({ "jsonrpc": "2.0", "method": "notifications/initialized" }))
            .is_none());
    }

    #[test]
    fn write_tools_only_when_allowed() {
        let names = |s: &Server| -> Vec<String> {
            s.list()["tools"]
                .as_array()
                .unwrap()
                .iter()
                .map(|t| t["name"].as_str().unwrap().to_string())
                .collect()
        };
        let ro = server(false);
        assert!(names(&ro).contains(&"status".into()));
        assert!(!names(&ro).contains(&"rerun_job".into()));
        let rw = server(true);
        assert_eq!(names(&rw).len(), TOOLS.len());
        for t in rw.list()["tools"].as_array().unwrap() {
            let write = TOOLS.iter().find(|x| x.name == t["name"]).unwrap().write;
            assert_eq!(t["annotations"]["destructiveHint"], write);
            assert_eq!(t["annotations"]["readOnlyHint"], !write);
            assert_eq!(t["inputSchema"]["type"], "object");
        }
        let mut ro = server(false);
        let r = call(&mut ro, "cancel_run", json!({ "run_id": 1 }));
        assert_eq!(r["error"]["code"], -32602);
        assert!(r["error"]["message"]
            .as_str()
            .unwrap()
            .contains("--allow-write"));
    }

    #[test]
    fn every_read_tool_answers_on_the_demo() {
        let mut s = server(true);
        // fleet_plan and the file-based proposals need a file on disk,
        // propose_runner_setup asks GitHub, and audit answers a list: they have their own
        // tests below.
        for t in TOOLS.iter().filter(|t| {
            !t.write
                && !matches!(
                    t.name,
                    "job_log"
                        | "fleet_plan"
                        | "propose_fleet_change"
                        | "propose_runner_setup"
                        | "propose_import"
                        | "audit"
                )
        }) {
            let args = match t.name {
                "push_eta" => json!({ "repo": "webshop" }),
                "propose_rightsize" => json!({ "target": "garage" }),
                _ => json!({}),
            };
            let r = call(&mut s, t.name, args);
            assert_eq!(r["result"]["isError"], false, "{}: {r}", t.name);
            assert!(r["result"]["structuredContent"].is_object(), "{}", t.name);
            let text = r["result"]["content"][0]["text"].as_str().unwrap();
            assert!(serde_json::from_str::<Value>(text).is_ok(), "{}", t.name);
        }
        let jobs = call(&mut s, "jobs", json!({ "status": "running", "limit": 1 }));
        let id = jobs["result"]["structuredContent"]["jobs"][0]["id"].clone();
        let log = call(&mut s, "job_log", json!({ "job_id": id, "lines": 5 }));
        assert_eq!(log["result"]["structuredContent"]["lines"], 5);
    }

    #[test]
    fn the_graph_tool_takes_a_target() {
        let mut s = server(false);
        let r = call(&mut s, "runner_graph", json!({}));
        assert_eq!(r["result"]["isError"], false);
        assert_eq!(r["result"]["structuredContent"]["v"], 1);
        assert!(!r["result"]["structuredContent"]["targets"]
            .as_array()
            .unwrap()
            .is_empty());
        let r = call(&mut s, "runner_graph", json!({ "target": "garage" }));
        assert_eq!(
            r["result"]["structuredContent"]["targets"]
                .as_array()
                .unwrap()
                .len(),
            1
        );
        let r = call(&mut s, "runner_graph", json!({ "target": "nope" }));
        assert_eq!(r["result"]["isError"], true);
        assert!(r["result"]["content"][0]["text"]
            .as_str()
            .unwrap()
            .contains("nope"));
    }

    #[test]
    fn the_predict_tool_plans_more_bays() {
        let mut s = server(false);
        let r = call(
            &mut s,
            "predict",
            json!({ "add_bays": 2, "target": "garage" }),
        );
        assert_eq!(r["result"]["isError"], false, "{r}");
        let d = &r["result"]["structuredContent"];
        assert_eq!(d["v"], 1);
        assert_eq!(d["addBays"], 2);
        assert_eq!(d["targets"].as_array().unwrap().len(), 1);
        assert_eq!(d["targets"][0]["id"], "demo");
        assert!(d["targets"][0]["current"]["waitP50Seconds"].is_number());
        let r = call(&mut s, "predict", json!({ "target": "nope" }));
        assert_eq!(r["result"]["isError"], true);
        let r = call(&mut s, "predict", json!({ "add_bays": 65 }));
        assert_eq!(r["result"]["isError"], true);
    }

    #[test]
    fn the_cost_tool_is_the_cli_ledger() {
        let mut s = server(false);
        let r = call(&mut s, "cost", json!({}));
        assert_eq!(r["result"]["isError"], false, "{r}");
        let d = &r["result"]["structuredContent"];
        assert_eq!(d["v"], 1);
        assert_eq!(d["days"], 30);
        assert!(d["hourly"].is_null());
        assert!(d["totalBayHours"].as_f64().unwrap() > 0.0);
        assert!(d["totalCost"].is_null());
        assert!(!d["targets"].as_array().unwrap().is_empty());
        // The same flags, with the same meaning: a shorter window and a price.
        let r = call(&mut s, "cost", json!({ "days": 7, "hourly": 0.08 }));
        assert_eq!(r["result"]["isError"], false, "{r}");
        let d = &r["result"]["structuredContent"];
        assert_eq!(d["days"], 7);
        assert_eq!(d["hourly"], 0.08);
        assert_eq!(
            d["totalCost"].as_f64().unwrap(),
            0.08 * d["totalBayHours"].as_f64().unwrap()
        );
        // Out of range is the CLI's error, as a tool error the model can read.
        for (args, why) in [
            (json!({ "days": 0 }), "--days takes 1 to 365 days, not 0."),
            (
                json!({ "days": 366 }),
                "--days takes 1 to 365 days, not 366.",
            ),
            (
                json!({ "hourly": -1 }),
                "--hourly takes a non-negative number",
            ),
            (json!({ "days": "x" }), "--days takes a whole number"),
            (json!({ "hourly": "x" }), "--hourly takes a number"),
        ] {
            let r = call(&mut s, "cost", args);
            assert_eq!(r["result"]["isError"], true);
            assert!(
                r["result"]["content"][0]["text"]
                    .as_str()
                    .unwrap()
                    .contains(why),
                "{r}"
            );
        }
    }

    #[test]
    fn the_audit_tool_reads_the_log_newest_first() {
        use crate::audit;
        let dir = std::env::temp_dir().join(format!("pitwall-mcp-audit-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        let path = dir.join("audit.jsonl");
        for (i, action) in ["config", "repo", "fleet"].iter().enumerate() {
            audit::append(
                &path,
                &audit::entry("cli", action, None, json!({ "i": i }), true, None),
            )
            .unwrap();
        }
        let mut s = Server::new(
            Pitwall::live(Config::default(), vec![]).with_audit(path),
            false,
            Box::new(std::io::sink()),
        );
        // The default limit, newest first.
        let r = call(&mut s, "audit", json!({}));
        assert_eq!(r["result"]["isError"], false, "{r}");
        let entries = r["result"]["structuredContent"].as_array().unwrap();
        assert_eq!(entries.len(), 3);
        assert_eq!(entries[0]["action"], "fleet");
        assert_eq!(entries[2]["action"], "config");
        // A limit keeps the newest; 0 is all of them.
        let r = call(&mut s, "audit", json!({ "limit": 1 }));
        let entries = r["result"]["structuredContent"].as_array().unwrap();
        assert_eq!(entries.len(), 1);
        assert_eq!(entries[0]["action"], "fleet");
        let r = call(&mut s, "audit", json!({ "limit": 0 }));
        assert_eq!(
            r["result"]["structuredContent"].as_array().unwrap().len(),
            3
        );
        // A bad limit is a tool error in the CLI's words.
        let r = call(&mut s, "audit", json!({ "limit": -1 }));
        assert_eq!(r["result"]["isError"], true);
        assert!(r["result"]["content"][0]["text"]
            .as_str()
            .unwrap()
            .contains("--limit takes a whole number"));
        std::fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn the_fleet_plan_tool_reads_a_file() {
        let mut s = server(false);
        let dir = std::env::temp_dir().join(format!("pitwall-mcp-fleet-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let file = dir.join("fleet.json");
        std::fs::write(
            &file,
            r#"{"targets":[{"id":"garage","repos":["acme/api","acme/new"]}]}"#,
        )
        .unwrap();
        let r = call(
            &mut s,
            "fleet_plan",
            json!({ "file": file.display().to_string() }),
        );
        assert_eq!(r["result"]["isError"], false, "{r}");
        let plan = &r["result"]["structuredContent"];
        assert_eq!(plan["v"], 1);
        assert_eq!(plan["targets"][0]["id"], "demo");
        assert_eq!(plan["targets"][0]["name"], "garage");
        assert_eq!(plan["targets"][0]["add"], json!(["acme/new"]));
        assert_eq!(plan["add"], 1);
        let r = call(
            &mut s,
            "fleet_plan",
            json!({ "file": dir.join("nope.json").display().to_string() }),
        );
        assert_eq!(r["result"]["isError"], true);
        std::fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn the_propose_tools_need_no_allow_write_and_say_they_only_propose() {
        let s = server(false);
        let tools = s.list()["tools"].as_array().unwrap().clone();
        for name in [
            "propose_fleet_change",
            "propose_rightsize",
            "propose_runner_setup",
            "propose_import",
        ] {
            let t = tools
                .iter()
                .find(|t| t["name"] == name)
                .unwrap_or_else(|| panic!("{name} is not offered read-only"));
            assert_eq!(t["annotations"]["readOnlyHint"], true, "{name}");
            assert_eq!(t["annotations"]["destructiveHint"], false, "{name}");
            assert!(
                t["description"].as_str().unwrap().contains("Only proposes"),
                "{name}: {}",
                t["description"]
            );
        }
    }

    #[test]
    fn the_fleet_proposal_carries_the_plan_and_an_approval_command() {
        let mut s = server(false);
        let dir =
            std::env::temp_dir().join(format!("pitwall-mcp-propose-fleet-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let file = dir.join("fleet.json");
        let body = r#"{"targets":[{"id":"garage","repos":["acme/api","acme/new"]}]}"#;
        std::fs::write(&file, body).unwrap();
        let r = call(
            &mut s,
            "propose_fleet_change",
            json!({ "file": file.display().to_string() }),
        );
        assert_eq!(r["result"]["isError"], false, "{r}");
        let d = &r["result"]["structuredContent"];
        assert_eq!(d["applies"], false);
        assert_eq!(d["kind"], "fleet_change");
        assert!(d["at"].as_i64().unwrap() > 0);
        assert!(d["summary"].as_str().unwrap().contains("Fleet plan"));
        assert_eq!(
            d["approve_with"],
            format!("pitwall fleet apply {} --yes", file.display())
        );
        // The plan document itself, and nothing applied on top of it.
        assert_eq!(d["detail"]["v"], 1);
        assert_eq!(d["detail"]["add"], 1);
        assert!(d["detail"]["applied"].is_null());
        // The fleet file is untouched: a proposal reads it and writes nothing.
        assert_eq!(std::fs::read_to_string(&file).unwrap(), body);
        std::fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn the_rightsize_proposal_sizes_one_target_and_names_what_a_human_does() {
        let mut s = server(false);
        let r = call(&mut s, "propose_rightsize", json!({ "target": "garage" }));
        assert_eq!(r["result"]["isError"], false, "{r}");
        let d = &r["result"]["structuredContent"];
        assert_eq!(d["applies"], false);
        assert_eq!(d["kind"], "rightsize");
        assert!(d["approve_with"].as_str().unwrap().contains("helm upgrade"));
        let t = &d["detail"]["targets"][0];
        assert_eq!(t["id"], "demo");
        assert_eq!(t["repos"].as_array().unwrap().len(), 3);
        assert!(t["repos"]
            .as_array()
            .unwrap()
            .iter()
            .any(|r| r["yaml"].as_str().unwrap_or("").starts_with("template:")));
        let r = call(&mut s, "propose_rightsize", json!({ "target": "nope" }));
        assert_eq!(r["result"]["isError"], true);
        assert!(r["result"]["content"][0]["text"]
            .as_str()
            .unwrap()
            .contains("No target"));
    }

    #[test]
    fn the_runner_setup_proposal_uses_the_checked_request_and_never_registers() {
        // What hostrunner::check answers; the builder only reads it, so it can't spawn anything.
        let checked = json!({
            "request": { "scope": "repos", "repos": ["acme/app", "acme/api"], "org": "",
                         "group": "", "labels": ["pitwall-local"], "name": "box",
                         "watch": ["acme/app", "acme/api"], "acceptPublic": false },
            "errors": {},
            "reasons": ["acme/app is public: anyone can open a pull request whose workflow runs on this machine."],
        });
        let d = runner_setup_proposal(checked).unwrap();
        assert_eq!(d["applies"], false);
        assert_eq!(d["kind"], "runner_setup");
        assert_eq!(
            d["approve_with"],
            "pitwall host-runner add acme/app acme/api"
        );
        assert!(d["summary"].as_str().unwrap().contains("2 runner(s)"));
        assert_eq!(d["detail"]["reasons"].as_array().unwrap().len(), 1);
        let runners = d["detail"]["runners"].as_array().unwrap();
        assert_eq!(runners.len(), 2);
        let args = runners[0]["configArgs"].as_array().unwrap();
        assert!(args.iter().any(|a| a == "--unattended"));
        assert!(args.iter().any(|a| a == "https://github.com/acme/app"));
        // No token is fetched for a proposal: a human's approval does that.
        assert!(args.iter().any(|a| a == "<registration-token>"));
        // The org form names the org in the command.
        let org = json!({
            "request": { "scope": "org", "repos": [], "org": "acme", "group": "",
                         "labels": ["pitwall-local"], "name": "box", "watch": ["acme/app"],
                         "acceptPublic": false },
            "errors": {}, "reasons": [],
        });
        let d = runner_setup_proposal(org).unwrap();
        assert_eq!(d["approve_with"], "pitwall host-runner add --org acme");
    }

    #[test]
    fn the_import_proposal_merges_a_bundle_and_writes_nothing() {
        let dir =
            std::env::temp_dir().join(format!("pitwall-mcp-propose-import-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let files = ops::SyncFiles {
            config: dir.join("config.json"),
            history: dir.join("history.jsonl"),
            health: dir.join("health.jsonl"),
        };
        let config = json!({ "targets": [{ "id": "pi", "name": "Pi", "hosts": ["tuttnpi"],
            "label": "pi-k3s", "slotsPerNode": null, "enabled": true }] })
        .to_string();
        let history = format!("{}\n", json!({ "id": 1, "repo": "acme/app", "started": 5 }));
        std::fs::write(&files.config, &config).unwrap();
        std::fs::write(&files.history, &history).unwrap();
        let at = now_ms();
        // A path with a space: the approval command has to quote it.
        let bundle = dir.join("team bundle.json");
        std::fs::write(
            &bundle,
            json!({
                "v": 1, "at": at,
                "config": serde_json::from_str::<Value>(&config).unwrap(),
                "history": [{ "id": 2, "repo": "acme/app", "completed": at }],
                "health": [{ "t": at, "target": "pi", "load": 1 }],
            })
            .to_string(),
        )
        .unwrap();
        let mut s = Server::new(
            Pitwall::live(Config::default(), vec![]).with_sync(files.clone()),
            false,
            Box::new(std::io::sink()),
        );
        let r = call(
            &mut s,
            "propose_import",
            json!({ "file": bundle.display().to_string() }),
        );
        assert_eq!(r["result"]["isError"], false, "{r}");
        let d = &r["result"]["structuredContent"];
        assert_eq!(d["kind"], "import");
        assert_eq!(d["applies"], false);
        assert!(d["at"].as_i64().unwrap() > 0);
        // The detail is the dry-run summary: merged and validated, never written.
        assert_eq!(d["detail"]["dryRun"], true);
        assert_eq!(d["detail"]["history"], json!({ "added": 1, "present": 0 }));
        assert_eq!(d["detail"]["health"], json!({ "added": 1, "present": 0 }));
        assert_eq!(
            d["detail"]["config"],
            json!({ "written": false, "wouldWrite": true })
        );
        assert_eq!(
            d["summary"],
            "1 history record and 1 health sample would be added; the config would be written"
        );
        assert_eq!(
            d["approve_with"],
            format!("pitwall import '{}' --yes", bundle.display())
        );
        // Nothing changed: config and history are as they were, and no health file appeared.
        assert_eq!(std::fs::read_to_string(&files.config).unwrap(), config);
        assert_eq!(std::fs::read_to_string(&files.history).unwrap(), history);
        assert!(!files.health.exists());
        // A malformed bundle is the CLI's readable error.
        std::fs::write(&bundle, r#"{"v":1}"#).unwrap();
        let r = call(
            &mut s,
            "propose_import",
            json!({ "file": bundle.display().to_string() }),
        );
        assert_eq!(r["result"]["isError"], true);
        assert!(r["result"]["content"][0]["text"]
            .as_str()
            .unwrap()
            .contains("\"history\" should be a list"));
        std::fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn the_approval_command_quotes_the_bundle_path() {
        assert_eq!(shell_quote("plain/bundle.json"), "plain/bundle.json");
        assert_eq!(shell_quote("a bundle.json"), "'a bundle.json'");
        assert_eq!(shell_quote("it's.json"), "'it'\\''s.json'");
    }

    #[test]
    fn the_import_proposal_refuses_the_demo() {
        let mut s = server(false);
        let r = call(&mut s, "propose_import", json!({ "file": "bundle.json" }));
        assert_eq!(r["result"]["isError"], true);
        assert_eq!(r["result"]["content"][0]["text"], ops::DEMO_REFUSAL);
    }

    #[test]
    fn failures_are_results_the_model_can_read() {
        let mut s = server(true);
        let r = call(&mut s, "rerun_job", json!({ "job_id": 5026 }));
        assert_eq!(r["result"]["isError"], true);
        assert_eq!(r["result"]["content"][0]["text"], ops::DEMO_REFUSAL);
        let r = call(&mut s, "job_log", json!({ "job_id": "x" }));
        assert_eq!(r["result"]["isError"], true);
        let r = call(&mut s, "jobs", json!({ "status": "on fire" }));
        assert_eq!(r["result"]["isError"], true);
    }

    #[test]
    fn protocol_errors() {
        let mut s = server(false);
        let r = s
            .handle(json!({ "jsonrpc": "2.0", "id": 3, "method": "sampling/createMessage" }))
            .unwrap();
        assert_eq!(r["error"]["code"], -32601);
        let r = s
            .handle(json!({ "jsonrpc": "2.0", "id": 4, "method": "ping" }))
            .unwrap();
        assert_eq!(r["result"], json!({}));
    }

    #[test]
    fn speaks_line_delimited_json_on_stdio() {
        #[derive(Clone, Default)]
        struct Buf(Arc<Mutex<Vec<u8>>>);
        impl Write for Buf {
            fn write(&mut self, b: &[u8]) -> std::io::Result<usize> {
                self.0.lock().unwrap().extend_from_slice(b);
                Ok(b.len())
            }
            fn flush(&mut self) -> std::io::Result<()> {
                Ok(())
            }
        }
        let buf = Buf::default();
        let mut s = Server::new(Pitwall::demo(), false, Box::new(buf.clone()));
        let input = concat!(
            r#"{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-11-25"}}"#,
            "\n",
            r#"{"jsonrpc":"2.0","method":"notifications/initialized"}"#,
            "\n",
            "not json\n",
            r#"{"jsonrpc":"2.0","id":2,"method":"tools/list"}"#,
            "\n",
        );
        s.run(input.as_bytes());
        let out = String::from_utf8(buf.0.lock().unwrap().clone()).unwrap();
        let replies: Vec<Value> = out
            .lines()
            .map(|l| serde_json::from_str(l).unwrap())
            .collect();
        assert_eq!(replies.len(), 3);
        assert_eq!(replies[0]["id"], 1);
        assert_eq!(replies[1]["error"]["code"], -32700);
        assert_eq!(replies[2]["id"], 2);
    }
}
