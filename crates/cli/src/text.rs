//! The CLI's plain-text answers, drawn from the same JSON the `--json` flag and the MCP
//! tools return. No colour, so it pipes and greps cleanly.

use pitwall_core::format::{dur, iso, pct};
use serde_json::Value;
use std::fmt::Write;

fn s(v: &Value) -> &str {
    v.as_str().unwrap_or("")
}
fn n(v: &Value) -> u64 {
    v.as_f64().map_or(0, |x| x.max(0.0).round() as u64)
}
/// Seconds as 1m 05s, or — when unknown.
fn d(v: &Value) -> String {
    dur(v.as_f64().map(|x| x * 1000.0))
}
fn p(v: &Value) -> String {
    pct(v.as_f64())
}

/// Columns padded to their widest cell; the last one is left ragged.
fn table(rows: &[Vec<String>]) -> String {
    let cols = rows.iter().map(Vec::len).max().unwrap_or(0);
    let widths: Vec<usize> = (0..cols)
        .map(|c| {
            rows.iter()
                .filter_map(|r| r.get(c))
                .map(|x| x.chars().count())
                .max()
                .unwrap_or(0)
        })
        .collect();
    let mut out = String::new();
    for r in rows {
        let mut line = String::new();
        for (c, cell) in r.iter().enumerate() {
            if c + 1 == r.len() {
                line.push_str(cell);
            } else {
                let _ = write!(line, "{cell:<w$}  ", w = widths[c]);
            }
        }
        out.push_str(line.trim_end());
        out.push('\n');
    }
    out
}

fn job_state(j: &Value) -> String {
    let st = s(&j["status"]);
    match st {
        "running" => match j["currentStep"].as_str() {
            Some(step) => format!("running {} · {step}", d(&j["ranSeconds"])),
            None => format!("running {}", d(&j["ranSeconds"])),
        },
        "queued" => format!("queued {}", d(&j["waitedSeconds"])),
        "failed" => match j["failedStep"].as_str() {
            Some(step) => format!("failed at {step}"),
            None => "failed".into(),
        },
        other => format!("{other} in {}", d(&j["ranSeconds"])),
    }
}

pub fn status(v: &Value) -> String {
    let mut out = String::new();
    if v["demo"] == true {
        out.push_str("Demo data: fictional runners, nothing is real.\n\n");
    }
    let _ = writeln!(
        out,
        "{} running · {} queued · {} bays",
        n(&v["running"]),
        n(&v["queued"]),
        n(&v["bays"])
    );
    let mut rows = vec![];
    for t in v["targets"].as_array().into_iter().flatten() {
        let state = if t["ok"] == true {
            format!(
                "up · {}/{} nodes ready · {}/{} bays busy · {} queued",
                n(&t["nodesReady"]),
                n(&t["nodes"]),
                n(&t["busy"]),
                n(&t["bays"]),
                n(&t["queued"])
            )
        } else {
            format!(
                "DOWN · {}",
                t["error"].as_str().unwrap_or("not checked yet")
            )
        };
        rows.push(vec![
            format!("  {}", s(&t["name"])),
            s(&t["label"]).into(),
            state,
        ]);
    }
    out.push_str(&table(&rows));
    let g = &v["github"];
    if g["ok"] != true {
        let _ = writeln!(
            out,
            "GitHub: {}",
            g["error"].as_str().unwrap_or("not checked yet")
        );
    } else if let Some(w) = g["warning"].as_str() {
        let _ = writeln!(out, "GitHub: {w}");
    }
    let m = &v["last6h"];
    let _ = writeln!(
        out,
        "\nLast 6 hours: {} jobs, {} failed, {} passed · wait p50 {} (p90 {}) · run p50 {} · bays busy {}",
        n(&m["jobs"]),
        n(&m["failed"]),
        p(&m["passRate"]),
        d(&m["waitP50Seconds"]),
        d(&m["waitP90Seconds"]),
        d(&m["runP50Seconds"]),
        p(&m["busy"])
    );
    if n(&v["staleJobs"]) > 0 {
        let _ = writeln!(
            out,
            "{} job(s) still waiting or running after a newer run replaced them.",
            n(&v["staleJobs"])
        );
    }
    let failing = v["failingRepos"].as_array().cloned().unwrap_or_default();
    if !failing.is_empty() {
        out.push_str("\nLatest job failed:\n");
        let rows: Vec<Vec<String>> = failing
            .iter()
            .map(|f| {
                vec![
                    format!("  {}", s(&f["repo"])),
                    s(&f["job"]).into(),
                    format!("job {}", n(&f["jobId"])),
                ]
            })
            .collect();
        out.push_str(&table(&rows));
    }
    out
}

pub fn queue(v: &Value) -> String {
    let jobs = v["jobs"].as_array().cloned().unwrap_or_default();
    if jobs.is_empty() {
        return "Nothing is waiting for a runner.\n".into();
    }
    let mut rows = vec![vec![
        "JOB".into(),
        "REPO".into(),
        "NAME".into(),
        "WAITED".into(),
        "STARTS IN".into(),
    ]];
    for j in &jobs {
        let range = &j["startsInRangeSeconds"];
        rows.push(vec![
            n(&j["id"]).to_string(),
            s(&j["repo"]).into(),
            s(&j["name"]).into(),
            d(&j["waitedSeconds"]),
            starts(&j["startsInSeconds"], &range[0], &range[1]),
        ]);
    }
    table(&rows)
}

/// "now", "in ~4m", or "in ~4m (2m–9m)".
fn starts(at: &Value, low: &Value, high: &Value) -> String {
    let ms = |v: &Value| v.as_f64().unwrap_or(0.0) * 1000.0;
    let r = pitwall_core::format::approx_range(ms(at), ms(low), ms(high));
    if r == "now" {
        r
    } else {
        format!("in {r}")
    }
}

/// "~6m (4m–9m)", or "now".
fn approx_range(r: &Value) -> String {
    let ms = |v: &Value| v.as_f64().unwrap_or(0.0) * 1000.0;
    pitwall_core::format::approx_range(ms(&r["typical"]), ms(&r["low"]), ms(&r["high"]))
}

pub fn eta(v: &Value) -> String {
    let mut out = String::new();
    let _ = writeln!(out, "{}\n", s(&v["summary"]));
    let mut rows = vec![vec![
        "JOB".into(),
        "STARTS".into(),
        "RUNS".into(),
        "DONE".into(),
        "BASED ON".into(),
    ]];
    for j in v["jobs"].as_array().into_iter().flatten() {
        let runs = n(&j["runsOnRecord"]);
        rows.push(vec![
            s(&j["name"]).into(),
            approx_range(&j["startsInSeconds"]),
            approx_range(&j["runSeconds"]),
            approx_range(&j["doneInSeconds"]),
            if runs > 0 {
                format!("{} ({runs} runs)", s(&j["basedOn"]))
            } else {
                s(&j["basedOn"]).into()
            },
        ]);
    }
    out.push_str(&table(&rows));
    let runs: Vec<String> = v["jobsFrom"]
        .as_array()
        .into_iter()
        .flatten()
        .map(|r| {
            format!(
                "{} #{} on {}",
                s(&r["workflow"]),
                n(&r["runId"]),
                s(&r["branch"])
            )
        })
        .collect();
    let _ = writeln!(
        out,
        "\n{} of {} bays busy · {} jobs waiting ahead · job list from the {} run {}",
        n(&v["busy"]),
        n(&v["bays"]),
        n(&v["jobsAhead"]),
        s(&v["event"]),
        runs.join(", ")
    );
    out
}

/// One line for a git pre-push hook.
pub fn eta_brief(v: &Value) -> String {
    format!("pitwall: {}\n", s(&v["summary"]))
}

/// The queue now and with more bays: per target the waits, when the last job starts and the
/// queue is done, and each waiting job's start range.
pub fn predict(v: &Value) -> String {
    let add = n(&v["addBays"]);
    let mut out = String::new();
    for t in v["targets"].as_array().into_iter().flatten() {
        let state = if t["ok"] == true {
            format!("{} bays · {} queued", n(&t["slots"]), n(&t["queued"]))
        } else {
            format!("DOWN · {} · {} queued", s(&t["error"]), n(&t["queued"]))
        };
        let _ = writeln!(out, "{} · {state}", s(&t["name"]));
        let _ = writeln!(out, "  {:<9} {}", "now", predict_summary(&t["current"]));
        let _ = writeln!(
            out,
            "  {:<9} {}",
            bay_label(add),
            predict_summary(&t["whatIf"])
        );
        let jobs = t["jobs"].as_array().cloned().unwrap_or_default();
        if jobs.is_empty() {
            let _ = writeln!(out, "  Nothing waiting for a runner.");
            continue;
        }
        let mut rows = vec![vec![
            "  JOB".into(),
            "REPO".into(),
            "NAME".into(),
            "STARTS".into(),
            bay_label(add).to_uppercase(),
        ]];
        for j in &jobs {
            rows.push(vec![
                n(&j["id"]).to_string(),
                s(&j["repo"]).into(),
                s(&j["name"]).into(),
                range_text(&j["startsInSeconds"]),
                range_text(&j["whatIfStartsInSeconds"]),
            ]);
        }
        out.push_str(&table(&rows));
    }
    out
}

/// "+2 bays" or "+1 bay".
fn bay_label(bays: u64) -> String {
    format!("+{bays} bay{}", if bays == 1 { "" } else { "s" })
}

/// One line of queue numbers: the waits and when the queue ends.
fn predict_summary(w: &Value) -> String {
    if w["waitP50Seconds"].is_null() && w["lastStartSeconds"].is_null() {
        return "nothing queued".into();
    }
    format!(
        "wait p50 {} · p90 {} · last start {} · last finish {}",
        d(&w["waitP50Seconds"]),
        d(&w["waitP90Seconds"]),
        at_text(&w["lastStartSeconds"]),
        at_text(&w["lastFinishSeconds"]),
    )
}

/// "now", "in 4m 05s", or — when there is nothing.
fn at_text(v: &Value) -> String {
    match v.as_f64() {
        Some(x) if x < 1.0 => "now".into(),
        Some(_) => format!("in {}", d(v)),
        None => "—".into(),
    }
}

/// "now", "in ~4m", or "in ~4m (2m–9m)" for a { typical, low, high } range.
fn range_text(r: &Value) -> String {
    let x = approx_range(r);
    if x == "now" {
        x
    } else {
        format!("in {x}")
    }
}

pub fn jobs(v: &Value) -> String {
    let jobs = v["jobs"].as_array().cloned().unwrap_or_default();
    if jobs.is_empty() {
        return "No jobs match.\n".into();
    }
    let mut rows = vec![vec![
        "JOB".into(),
        "RUN".into(),
        "REPO".into(),
        "NAME".into(),
        "BRANCH".into(),
        "BY".into(),
        "STATE".into(),
    ]];
    for j in &jobs {
        rows.push(vec![
            n(&j["id"]).to_string(),
            n(&j["runId"]).to_string(),
            s(&j["repo"]).into(),
            s(&j["name"]).into(),
            match j["pr"].as_u64() {
                Some(pr) => format!("#{pr}"),
                None => s(&j["branch"]).into(),
            },
            // Bots and AI agents by name; people are the usual case and stay blank.
            match s(&j["author"]["kind"]) {
                "agent" => format!("✦ {}", s(&j["author"]["name"])),
                "bot" => s(&j["author"]["name"]).into(),
                _ => String::new(),
            },
            job_state(j),
        ]);
    }
    let mut out = table(&rows);
    if n(&v["total"]) > n(&v["shown"]) {
        let _ = writeln!(out, "… {} more (--limit)", n(&v["total"]) - n(&v["shown"]));
    }
    out
}

pub fn runners(v: &Value) -> String {
    let mut out = String::new();
    for t in v["targets"].as_array().into_iter().flatten() {
        let _ = writeln!(
            out,
            "{} · {}/{} bays busy{}",
            s(&t["name"]),
            n(&t["busy"]),
            n(&t["bays"]),
            if t["ok"] == true {
                String::new()
            } else {
                format!(" · DOWN: {}", s(&t["error"]))
            }
        );
        let mut rows = vec![];
        for node in t["nodes"].as_array().into_iter().flatten() {
            let health = if node["ready"] != true {
                "not ready".to_string()
            } else {
                format!("cpu {} · mem {}", p(&node["cpuUse"]), p(&node["memUse"]))
            };
            rows.push(vec![
                format!("  {}", s(&node["name"])),
                health,
                format!("{}/{} busy", n(&node["busy"]), n(&node["bays"])),
            ]);
            for b in node["runners"].as_array().into_iter().flatten() {
                rows.push(bay_row(b));
            }
        }
        for b in t["unscheduled"].as_array().into_iter().flatten() {
            let mut r = bay_row(b);
            r[1] = format!("unscheduled · {}", r[1]);
            rows.push(r);
        }
        out.push_str(&table(&rows));
        out.push('\n');
    }
    out
}

fn bay_row(b: &Value) -> Vec<String> {
    if b["busy"] != true {
        return vec!["    ·".into(), "idle".into(), String::new()];
    }
    let what = match (b["repo"].as_str(), b["job"].as_str()) {
        (Some(r), Some(j)) => format!("{r} · {j}"),
        (Some(r), None) => format!("{r} · starting"),
        _ => "runner".into(),
    };
    let time = match b["expectedRunSeconds"].as_f64() {
        Some(_) => format!(
            "{} of ~{}",
            d(&b["ranSeconds"]),
            d(&b["expectedRunSeconds"])
        ),
        None => d(&b["ranSeconds"]),
    };
    vec!["    ▪".into(), what, time]
}

/// The runner graph as a tree: each target, its nodes, and each bay's job, starting pod or free.
pub fn graph(v: &Value) -> String {
    let mut out = String::new();
    let at = v["at"].as_i64().unwrap_or(0);
    for t in v["targets"].as_array().into_iter().flatten() {
        let state = if t["ok"] == true {
            format!(
                "up · {}/{} bays busy · {} queued",
                n(&t["running"]),
                n(&t["slots"]),
                n(&t["queued"])
            )
        } else {
            format!(
                "DOWN · {}",
                t["error"].as_str().unwrap_or("not checked yet")
            )
        };
        let _ = writeln!(out, "{} · {state}", s(&t["name"]));
        for node in t["nodes"].as_array().into_iter().flatten() {
            let _ = writeln!(
                out,
                "  {} · {}",
                s(&node["name"]),
                if node["ready"] == true {
                    "ready"
                } else {
                    "NOT READY"
                }
            );
            for b in node["bays"].as_array().into_iter().flatten() {
                let _ = writeln!(out, "    {}", bay_tree(b, at));
            }
        }
    }
    out
}

/// One bay in the graph's tree: its job (repo, name, status, for how long), a runner pod
/// starting, or free.
fn bay_tree(b: &Value, at: i64) -> String {
    let held = b["since"]
        .as_i64()
        .map(|since| d(&Value::from((at - since).max(0) / 1000)));
    if b["job"].is_object() {
        let j = &b["job"];
        let state = match held {
            Some(h) => format!("{} · {h}", s(&j["status"])),
            None => s(&j["status"]).into(),
        };
        return format!("▪ {} · {} · {state}", s(&j["repo"]), s(&j["name"]));
    }
    if let Some(pod) = b["pod"].as_str() {
        return match held {
            Some(h) => format!("▪ runner pod {pod} starting · {h}"),
            None => format!("▪ runner pod {pod} starting"),
        };
    }
    "· free".into()
}

/// The audit log, one line per change, newest first:
/// 2026-12-18 14:02 · cli · repo · pi · added acme/web · ok
pub fn audit(v: &Value) -> String {
    let entries = v.as_array().cloned().unwrap_or_default();
    if entries.is_empty() {
        return "No changes recorded yet.\n".into();
    }
    let mut out = String::new();
    for e in &entries {
        // ISO UTC, as the log stores it: 2026-12-18T14:02:07Z → 2026-12-18 14:02.
        let at = iso(e["at"].as_i64().unwrap_or(0));
        let mut bits = vec![
            format!("{} {}", &at[..10], &at[11..16]),
            s(&e["source"]).into(),
            s(&e["action"]).into(),
        ];
        if let Some(t) = e["target"].as_str() {
            bits.push(t.into());
        }
        if let Some(m) = e["message"].as_str() {
            bits.push(m.into());
        }
        bits.push(if e["ok"] == true {
            "ok".into()
        } else {
            "failed".into()
        });
        let _ = writeln!(out, "{}", bits.join(" · "));
    }
    out
}

/// What an import did (or would do): history and health records added or already there,
/// whether the config was written (or would be), and for a dry run the line saying nothing
/// was written.
pub fn import_summary(v: &Value) -> String {
    let mut out = String::new();
    let _ = writeln!(
        out,
        "History: {} added, {} already there",
        n(&v["history"]["added"]),
        n(&v["history"]["present"])
    );
    let _ = writeln!(
        out,
        "Health: {} added, {} already there",
        n(&v["health"]["added"]),
        n(&v["health"]["present"])
    );
    let _ = writeln!(
        out,
        "Config: {}",
        if v["config"]["written"] == true {
            "written"
        } else if v["config"]["wouldWrite"] == true {
            "would be written (--dry-run)"
        } else {
            "not imported (pass --config to)"
        }
    );
    if v["dryRun"] == true {
        let _ = writeln!(out, "Nothing written (--dry-run).");
    }
    out
}

/// A bundle's summary: the file, its version and time, then what it holds - the config's
/// targets, the history records (count, repos, oldest..newest) and the health samples.
pub fn bundle(name: &str, v: &Value) -> String {
    let mut out = String::new();
    let at = match v["at"].as_str() {
        Some(at) => format!(", {}", stamp(at)),
        None => String::new(),
    };
    let _ = writeln!(out, "{name} (v{}{at})", n(&v["v"]));
    match v["config"].as_object() {
        None => out.push_str("Config: none\n"),
        Some(cfg) => {
            let targets = cfg["targets"].as_array().cloned().unwrap_or_default();
            let mut line = format!(
                "Config: {}",
                plural(targets.len() as u64, "target", "targets")
            );
            if !targets.is_empty() {
                let names: Vec<String> = targets
                    .iter()
                    .map(|t| format!("{} \"{}\"", s(&t["id"]), s(&t["name"])))
                    .collect();
                let _ = write!(line, " ({})", names.join(", "));
            }
            out.push_str(&line);
            out.push('\n');
        }
    }
    out.push_str(&summary(
        "History",
        "record",
        "records",
        "repos",
        &v["history"],
    ));
    out.push_str(&summary(
        "Health",
        "sample",
        "samples",
        "targets",
        &v["health"],
    ));
    out
}

/// "History: 412 records, 3 repos, 2026-10-01 .. 2026-12-18", or "History: none".
fn summary(what: &str, one: &str, many: &str, field: &str, v: &Value) -> String {
    let count = n(&v["count"]);
    if count == 0 {
        return format!("{what}: none\n");
    }
    let mut line = format!(
        "{what}: {}, {}",
        plural(count, one, many),
        plural(n(&v[field]), field.trim_end_matches('s'), field)
    );
    if let Some(span) = span(&v["oldest"], &v["newest"]) {
        let _ = write!(line, ", {span}");
    }
    line.push('\n');
    line
}

/// "1 target" or "2 targets".
fn plural(n: u64, one: &str, many: &str) -> String {
    format!("{} {}", thousands(n), if n == 1 { one } else { many })
}

/// 1204 as 1,204.
fn thousands(n: u64) -> String {
    let digits = n.to_string();
    let mut out = String::new();
    for (i, c) in digits.chars().enumerate() {
        if i > 0 && (digits.len() - i).is_multiple_of(3) {
            out.push(',');
        }
        out.push(c);
    }
    out
}

/// "2026-10-01 .. 2026-12-18", one date when both are the same day, or none.
fn span(oldest: &Value, newest: &Value) -> Option<String> {
    let day = |v: &Value| v.as_str().map(|t| t.chars().take(10).collect::<String>());
    let (a, b) = (day(oldest)?, day(newest)?);
    Some(if a == b { a } else { format!("{a} .. {b}") })
}

/// An ISO time as the CLI's usual stamp: 2026-12-18T02:41:00Z -> 2026-12-18 02:41.
fn stamp(iso: &str) -> String {
    iso.replace('T', " ")
        .trim_end_matches('Z')
        .chars()
        .take(16)
        .collect()
}

/// A fleet plan: each target, the repos to add (+) and remove (-), and how many stay.
pub fn fleet_plan(v: &Value) -> String {
    if n(&v["add"]) == 0 && n(&v["remove"]) == 0 {
        return "Nothing to do.\n".into();
    }
    let mut out = String::new();
    for t in v["targets"].as_array().into_iter().flatten() {
        let _ = writeln!(out, "{} ({})", s(&t["id"]), s(&t["name"]));
        let add = t["add"].as_array().cloned().unwrap_or_default();
        let remove = t["remove"].as_array().cloned().unwrap_or_default();
        for r in &add {
            let _ = writeln!(out, "  + {}", s(r));
        }
        for r in &remove {
            let _ = writeln!(out, "  - {}", s(r));
        }
        // A target with nothing to change stays at its header.
        let same = t["same"].as_array().map_or(0, Vec::len);
        if (!add.is_empty() || !remove.is_empty()) && same > 0 {
            let _ = writeln!(out, "  = {same} unchanged");
        }
    }
    let targets = v["targets"].as_array().map_or(0, Vec::len);
    let _ = writeln!(
        out,
        "{targets} target{}, {} to add, {} to remove",
        if targets == 1 { "" } else { "s" },
        n(&v["add"]),
        n(&v["remove"])
    );
    out
}

/// A fleet apply: a dry run is the plan plus a line saying nothing was applied; an apply is
/// how many of the planned changes went through.
pub fn fleet_apply(v: &Value, yes: bool) -> String {
    if !yes {
        let mut out = fleet_plan(v);
        out.push_str("Nothing applied. Pass --yes to apply it.\n");
        return out;
    }
    let applied = v["applied"].as_array().cloned().unwrap_or_default();
    if applied.is_empty() {
        return "Nothing to apply.\n".into();
    }
    let ok = applied.iter().filter(|a| a["ok"] == true).count();
    format!(
        "Applied {ok} of {} change{}.\n",
        applied.len(),
        if applied.len() == 1 { "" } else { "s" }
    )
}

pub fn repos(v: &Value) -> String {
    let mut rows = vec![vec![
        "REPO".into(),
        "ACTIVE".into(),
        "PASS".into(),
        "RUN P50".into(),
        "WAIT P50".into(),
        "LATEST".into(),
    ]];
    for r in v["repos"].as_array().into_iter().flatten() {
        let active = match (n(&r["running"]), n(&r["queued"])) {
            (0, 0) => "—".to_string(),
            (a, 0) => format!("{a} running"),
            (0, q) => format!("{q} queued"),
            (a, q) => format!("{a} running, {q} queued"),
        };
        rows.push(vec![
            s(&r["repo"]).into(),
            active,
            p(&r["passRate"]),
            d(&r["runP50Seconds"]),
            d(&r["waitP50Seconds"]),
            match r["last"].as_object() {
                Some(l) => format!(
                    "{} · {}",
                    l["name"].as_str().unwrap_or(""),
                    l["status"].as_str().unwrap_or("")
                ),
                None => "no jobs yet".into(),
            },
        ]);
    }
    table(&rows)
}

pub fn prs(v: &Value) -> String {
    let prs = v["pullRequests"].as_array().cloned().unwrap_or_default();
    if prs.is_empty() {
        return "No pull requests have recent jobs on your runners.\n".into();
    }
    let mut rows = vec![vec![
        "PR".into(),
        "STATE".into(),
        "JOBS".into(),
        "TITLE".into(),
    ]];
    for pr in &prs {
        let jobs = format!(
            "{} passed, {} failed, {} active",
            n(&pr["passed"]),
            n(&pr["failed"]),
            n(&pr["running"]) + n(&pr["queued"])
        );
        rows.push(vec![
            format!("{}#{}", s(&pr["repo"]), n(&pr["pr"])),
            s(&pr["state"]).into(),
            jobs,
            s(&pr["title"]).into(),
        ]);
        for f in pr["failingJobs"].as_array().into_iter().flatten() {
            let at = f["failedStep"]
                .as_str()
                .map(|x| format!(" at {x}"))
                .unwrap_or_default();
            rows.push(vec![
                String::new(),
                format!("✗ job {}", n(&f["id"])),
                format!("{}{at}", s(&f["name"])),
            ]);
        }
    }
    table(&rows)
}

pub fn health(v: &Value) -> String {
    let mut out = String::new();
    for t in v["targets"].as_array().into_iter().flatten() {
        let _ = writeln!(
            out,
            "{} ({})",
            s(&t["name"]),
            t["host"].as_str().unwrap_or("not reached")
        );
        if t["ok"] != true {
            let _ = writeln!(out, "  DOWN: {}", s(&t["error"]));
        }
        if let Some(vt) = t["vitals"].as_object() {
            let mut bits = vec![
                format!(
                    "load {:.2} on {} CPUs ({})",
                    vt["load1"].as_f64().unwrap_or(0.0),
                    n(&vt["cpus"]),
                    p(&vt["loadPerCpu"])
                ),
                format!("mem {}", p(&vt["memUse"])),
            ];
            if let Some(c) = vt["tempC"].as_f64() {
                bits.push(format!("{c:.1}°C"));
            }
            bits.push(format!(
                "up {}",
                d(&Value::from(
                    vt["uptimeHours"].as_f64().unwrap_or(0.0) * 3600.0
                ))
            ));
            if let Some(th) = vt["throttled"].as_str() {
                bits.push(format!("THROTTLED {th}"));
            }
            let _ = writeln!(out, "  {}", bits.join(" · "));
        }
        let rows: Vec<Vec<String>> = t["nodes"]
            .as_array()
            .into_iter()
            .flatten()
            .map(|node| {
                vec![
                    format!("  {}", s(&node["name"])),
                    if node["ready"] == true {
                        "ready"
                    } else {
                        "NOT READY"
                    }
                    .into(),
                    format!("cpu {}", p(&node["cpuUse"])),
                    format!("mem {}", p(&node["memUse"])),
                ]
            })
            .collect();
        out.push_str(&table(&rows));
        out.push('\n');
    }
    out
}

/// The cost ledger: the window's jobs and bay-hours, per target, the five busiest repos and,
/// when a rate was given, the estimated cost. Bay-hours are rounded to one decimal here;
/// `--json` keeps the exact sums.
pub fn cost(v: &Value) -> String {
    let jobs: u64 = v["targets"]
        .as_array()
        .into_iter()
        .flatten()
        .map(|t| n(&t["jobs"]))
        .sum();
    let mut out = format!(
        "Last {} days · {jobs} jobs · {:.1} bay-hours\n",
        n(&v["days"]),
        v["totalBayHours"].as_f64().unwrap_or(0.0),
    );
    if let Some(targets) = v["targets"].as_array().filter(|t| !t.is_empty()) {
        out.push_str(&ledger_table(targets, |t| s(&t["name"]).to_string()));
    }
    if let Some(repos) = v["repos"].as_array().filter(|r| !r.is_empty()) {
        out.push_str("Repos\n");
        out.push_str(&ledger_table(&repos[..repos.len().min(5)], |r| {
            s(&r["repo"]).to_string()
        }));
    }
    if let Some(rate) = v["hourly"].as_f64() {
        let _ = writeln!(
            out,
            "Estimated cost at {rate}/hour: {:.2}",
            v["totalCost"].as_f64().unwrap_or(0.0)
        );
    }
    out
}

/// Rows of "name  bay-hours · jobs", names padded to line up.
fn ledger_table(list: &[Value], label: impl Fn(&Value) -> String) -> String {
    let rows: Vec<Vec<String>> = list
        .iter()
        .map(|x| {
            vec![
                format!("  {}", label(x)),
                format!(
                    "{:.1} bay-hours · {} jobs",
                    x["bayHours"].as_f64().unwrap_or(0.0),
                    n(&x["jobs"])
                ),
            ]
        })
        .collect();
    table(&rows)
}

pub fn log(v: &Value) -> String {
    let j = &v["job"];
    let mut out = format!(
        "# {} · {} · {} · {} ({}{})\n",
        s(&j["repo"]),
        s(&j["name"]),
        job_state(j),
        s(&v["source"]),
        n(&v["lines"]),
        if v["truncated"] == true {
            " last lines"
        } else {
            " lines"
        }
    );
    out.push_str(s(&v["log"]));
    out.push('\n');
    out
}

pub fn done(v: &Value) -> String {
    format!("{}: {}\n", s(&v["change"]), s(&v["message"]))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::ops::{self, Pitwall};

    #[test]
    fn tables_line_up() {
        let t = table(&[
            vec!["a".into(), "bb".into(), "c".into()],
            vec!["aaa".into(), "b".into(), "c".into()],
        ]);
        assert_eq!(t, "a    bb  c\naaa  b   c\n");
    }

    #[test]
    fn every_command_draws_the_demo() {
        let mut p = Pitwall::demo();
        let snap = p.snapshot();
        let st = status(&ops::status(&snap, true));
        assert!(st.starts_with("Demo data"));
        assert!(st.contains("garage"));
        assert!(st.contains("Last 6 hours"));
        assert!(queue(&ops::queue(&snap)).contains("STARTS IN"));
        assert!(jobs(&ops::jobs(&snap, "all", None, None, 5).unwrap()).contains("more (--limit)"));
        assert!(runners(&ops::runners(&snap)).contains("bays busy"));
        let g = graph(&ops::graph(&snap, None).unwrap());
        assert!(g.contains("garage · up"), "{g}");
        assert!(g.contains("garage-pi · ready"), "{g}");
        assert!(g.contains("· free"), "{g}");
        assert!(g.contains('▪'), "{g}");
        let pr = predict(&ops::predict(&snap, 2, None).unwrap());
        assert!(pr.contains("garage · 9 bays · 3 queued"), "{pr}");
        assert!(pr.contains("wait p50"), "{pr}");
        assert!(pr.contains("+2 bays"), "{pr}");
        assert!(pr.contains("+2 BAYS"), "{pr}");
        assert!(repos(&ops::repos(&snap)).contains("acme/webshop"));
        assert!(health(&ops::health(&snap)).contains("CPUs"));
        let _ = prs(&ops::prs(&snap));
    }

    #[test]
    fn a_bay_says_what_it_holds() {
        let at = 600_000;
        let busy = serde_json::json!({ "since": 540_000, "pod": "runner-1",
            "job": { "id": 7, "repo": "acme/api", "name": "Build", "branch": "main",
                     "status": "running", "startedAt": 540_000 } });
        assert_eq!(bay_tree(&busy, at), "▪ acme/api · Build · running · 1m 00s");
        let starting = serde_json::json!({ "since": 540_000, "pod": "runner-2", "job": null });
        assert_eq!(
            bay_tree(&starting, at),
            "▪ runner pod runner-2 starting · 1m 00s"
        );
        let free = serde_json::json!({ "since": null, "pod": null, "job": null });
        assert_eq!(bay_tree(&free, at), "· free");
    }
}
