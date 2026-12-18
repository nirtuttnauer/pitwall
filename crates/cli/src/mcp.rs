//! `pitwall mcp`: Pitwall as an MCP server on stdio, for Claude and other agents. The tools
//! are the CLI's commands. The ones that change something (rerun, cancel, add or remove a
//! repo's runners) are only offered when the server was started with --allow-write, and are
//! marked destructive so clients ask before each call.
//!
//! JSON-RPC 2.0, one message per line (the MCP stdio transport). Nothing but protocol
//! messages goes to stdout; anything else goes to stderr.

use crate::ops::{self, Change, Pitwall, JOB_FILTERS};
use serde_json::{json, Value};
use std::io::{BufRead, Write};
use std::sync::{Arc, Mutex};

/// Protocol versions this server speaks, newest first.
const VERSIONS: [&str; 4] = ["2025-11-25", "2025-06-18", "2025-03-26", "2024-11-05"];

const INSTRUCTIONS: &str = "Pitwall watches self-hosted GitHub Actions runners on Kubernetes \
(Actions Runner Controller): each target's nodes and runner bays, the job queue with start \
estimates, recent jobs, pull requests' runs and the hosts' health. Start with `status`. \
`push_eta` predicts how long a push would wait and run; `predict` replays each target's \
queue with more bays. Job ids \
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
    Tool { name: "repos", title: "Repos with runners", write: false, schema: no_args,
        description: "The repos the targets serve: recent job counts, pass rate, typical wait and run time, and their latest job." },
    Tool { name: "pull_requests", title: "Pull request runs", write: false, schema: no_args,
        description: "Pull requests with jobs on the runners, newest activity first: passing, failing or running, counting each job's latest attempt, with the failing jobs and their failed step." },
    Tool { name: "machine_health", title: "Machine health", write: false, schema: no_args,
        description: "The hosts' vitals from the latest snapshot (load per CPU, temperature, memory, uptime, Raspberry Pi throttling) and each node's CPU and memory use." },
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
                return p.fleet_plan(std::path::Path::new(file));
            }
            "repos" => return Ok(ops::repos(&p.snapshot())),
            "pull_requests" => return Ok(ops::prs(&p.snapshot())),
            "machine_health" => return Ok(ops::health(&p.snapshot())),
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
        // fleet_plan needs a file on disk; it has its own test below.
        for t in TOOLS
            .iter()
            .filter(|t| !t.write && !matches!(t.name, "job_log" | "fleet_plan"))
        {
            let args = if t.name == "push_eta" {
                json!({ "repo": "webshop" })
            } else {
                json!({})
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
