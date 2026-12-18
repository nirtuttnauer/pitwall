//! Right-sizing: what each repo's runner pod reserves against what its jobs really used.
//! The Rust port of src/rightsize.js. A scale set that asks for more CPU than its jobs use
//! wastes bays (Pitwall sizes bays by the largest request); one that asks for less shares CPU
//! with its neighbours and can be evicted for memory. This reads the poller's state and stored
//! history (cpu_peak/mem_peak, sampled from the runner pod while the job ran) and suggests a
//! request per repo, with the values for gha-runner-scale-set. It reports; it changes nothing.

use crate::model::quantile;
use crate::poller::{HistoryRecord, TargetState};
use serde_json::{json, Map, Value};

const DAY: i64 = 86_400_000;
const MI: f64 = 1_048_576.0;

/// Requests are rounded up to these steps, and never below the floors.
const CPU_STEP: f64 = 100.0; // millicores
const MEM_STEP: f64 = 128.0 * MI;
const CPU_FLOOR: f64 = 100.0;
const MEM_FLOOR: f64 = 256.0 * MI;
/// Headroom over the measured usage: 20% over the 95th percentile peak for CPU, more for memory.
const CPU_HEADROOM: f64 = 1.2;
const MEM_HEADROOM: f64 = 1.25;

fn ceil_to(x: f64, step: f64) -> f64 {
    (x / step).ceil() * step
}

/// A number someone measured: finite and above zero.
fn known(x: f64) -> bool {
    x.is_finite() && x > 0.0
}

fn or_nan(x: Option<f64>) -> f64 {
    x.unwrap_or(f64::NAN)
}

/// A JSON number, or null for NaN/infinity (as JSON.stringify does).
fn num(x: f64) -> Value {
    serde_json::Number::from_f64(x)
        .map(Value::Number)
        .unwrap_or(Value::Null)
}

fn count(x: Option<usize>) -> Value {
    x.map_or(Value::Null, |n| json!(n))
}

/// A Kubernetes CPU quantity: "800m" or "2".
pub fn cpu_quantity(m: f64) -> String {
    if m % 1000.0 == 0.0 {
        format!("{}", m / 1000.0)
    } else {
        format!("{m}m")
    }
}

/// A Kubernetes memory quantity: "1536Mi" or "2Gi".
pub fn mem_quantity(b: f64) -> String {
    if b % (1024.0 * MI) == 0.0 {
        format!("{}Gi", b / (1024.0 * MI))
    } else {
        format!("{}Mi", (b / MI).round())
    }
}

/// The scale set's values for the suggested request (the runner container in ARC's default
/// template). The same snippet the Insights page shows.
pub fn values_yaml(cpu_m: f64, mem: f64) -> String {
    [
        "template:".to_string(),
        "  spec:".into(),
        "    containers:".into(),
        "      - name: runner".into(),
        "        image: ghcr.io/actions/actions-runner:latest".into(),
        "        command: [\"/home/runner/run.sh\"]".into(),
        "        resources:".into(),
        "          requests:".into(),
        format!("            cpu: {}", cpu_quantity(cpu_m)),
        format!("            memory: {}", mem_quantity(mem)),
    ]
    .join("\n")
}

/// Bays on a target's nodes for a runner request, as the board counts them, capped by memory
/// when known. None where bays are set by hand or the CPU request is unknown.
pub fn bays_for(t: &TargetState, cpu_req: f64, mem_req: f64) -> Option<usize> {
    if t.slots_per_node.is_some() {
        return None; // set by hand: requests don't change it
    }
    if !known(cpu_req) {
        return None;
    }
    Some(
        t.nodes
            .iter()
            .filter(|n| n.ready && n.schedulable)
            .map(|n| {
                let mut fit = ((n.cpu_m * 0.95) / cpu_req).floor().max(1.0);
                if known(mem_req) && known(n.mem) {
                    fit = fit.min(((n.mem * 0.95) / mem_req).floor().max(1.0));
                }
                fit as usize
            })
            .sum(),
    )
}

struct RepoSize {
    entry: Value,
    request_cpu: f64,
    request_mem: f64,
    suggest: Option<(f64, f64)>,
    changes: bool,
}

/// Per target, per repo: the request, the measured use (95th percentile of each job's peak, and
/// the highest memory peak), a suggestion and a verdict, plus the bays the target would have if
/// every repo with enough runs took its suggestion.
///
/// verdict: "few-runs" (under min_runs measured jobs, no suggestion), "no-request" (the pod asks
/// for nothing, so the scheduler packs it blind), "under" (uses more than it asks for), "over"
/// (asks for at least a third more CPU than it needs), "fits".
pub fn right_size(
    targets: &[TargetState],
    history: &[HistoryRecord],
    now: i64,
    days: i64,
    min_runs: usize,
) -> Value {
    let from = now - days * DAY;
    let mut recent: std::collections::BTreeMap<&str, Vec<&HistoryRecord>> =
        std::collections::BTreeMap::new();
    for r in history {
        let (Some(done), Some(cpu), Some(mem)) = (r.completed, r.cpu_peak, r.mem_peak) else {
            continue;
        };
        if done >= from && done <= now && cpu.is_finite() && mem.is_finite() {
            recent.entry(r.repo.as_str()).or_default().push(r);
        }
    }
    let targets: Vec<Value> = targets
        .iter()
        .map(|t| {
            let requests: std::collections::BTreeMap<&str, &crate::poller::RunnerRequest> =
                t.runner_requests.iter().map(|q| (q.repo.as_str(), q)).collect();
            let mut names: std::collections::BTreeSet<String> =
                requests.keys().map(|k| k.to_string()).collect();
            for r in &t.repos {
                names.insert(r.full());
            }
            let sizes: Vec<RepoSize> = names
                .into_iter()
                .map(|repo| {
                    let asked = requests.get(repo.as_str());
                    let assumed = asked.is_none();
                    // Older pollers only reported the largest CPU request: use it, and say so.
                    let request_cpu = asked.map_or_else(
                        || if known(t.runner_cpu_m) { t.runner_cpu_m } else { f64::NAN },
                        |q| or_nan(q.cpu_m),
                    );
                    let request_mem = asked.map_or(f64::NAN, |q| or_nan(q.mem));
                    let rs: Vec<&&HistoryRecord> = recent
                        .get(repo.as_str())
                        .map(|v| {
                            v.iter()
                                .filter(|r| r.target.as_deref().is_none_or(|x| x == t.id))
                                .collect()
                        })
                        .unwrap_or_default();
                    let cpu: Vec<f64> = rs.iter().filter_map(|r| r.cpu_peak).collect();
                    let mem: Vec<f64> = rs.iter().filter_map(|r| r.mem_peak).collect();
                    let cpu_p95 = quantile(&cpu, 0.95).unwrap_or(f64::NAN);
                    let mem_p95 = quantile(&mem, 0.95).unwrap_or(f64::NAN);
                    let mem_max = if rs.is_empty() {
                        f64::NAN
                    } else {
                        mem.iter().copied().fold(f64::NEG_INFINITY, f64::max)
                    };

                    let mut entry = Map::new();
                    entry.insert("repo".into(), json!(repo));
                    entry.insert("runs".into(), json!(rs.len()));
                    entry.insert(
                        "request".into(),
                        json!({ "cpuM": num(request_cpu), "mem": num(request_mem), "assumed": assumed }),
                    );
                    entry.insert(
                        "used".into(),
                        json!({ "cpuP95": num(cpu_p95), "memP95": num(mem_p95), "memMax": num(mem_max) }),
                    );

                    if rs.len() < min_runs {
                        entry.insert("suggest".into(), Value::Null);
                        entry.insert("verdict".into(), json!("few-runs"));
                        return RepoSize {
                            entry: Value::Object(entry),
                            request_cpu,
                            request_mem,
                            suggest: None,
                            changes: false,
                        };
                    }
                    let suggest_cpu =
                        ceil_to(cpu_p95 * CPU_HEADROOM, CPU_STEP).max(CPU_FLOOR);
                    let suggest_mem = ceil_to(
                        (mem_p95 * MEM_HEADROOM).max(mem_max * 1.1),
                        MEM_STEP,
                    )
                    .max(MEM_FLOOR);
                    let verdict = if !known(request_cpu) {
                        "no-request"
                    } else if cpu_p95 > request_cpu * 1.1
                        || (known(request_mem) && mem_max > request_mem)
                    {
                        "under"
                    } else if suggest_cpu <= request_cpu * 0.75 {
                        "over"
                    } else {
                        "fits"
                    };
                    entry.insert(
                        "suggest".into(),
                        json!({ "cpuM": num(suggest_cpu), "mem": num(suggest_mem) }),
                    );
                    entry.insert("yaml".into(), json!(values_yaml(suggest_cpu, suggest_mem)));
                    entry.insert("verdict".into(), json!(verdict));
                    RepoSize {
                        entry: Value::Object(entry),
                        request_cpu,
                        request_mem,
                        suggest: Some((suggest_cpu, suggest_mem)),
                        changes: verdict != "fits",
                    }
                })
                .collect();

            // The board sizes bays by the largest request; with the suggestions, by the largest
            // of the requests after every repo that doesn't fit takes its suggestion.
            let bays_now = bays_for(
                t,
                if known(t.runner_cpu_m) { t.runner_cpu_m } else { f64::NAN },
                f64::NAN,
            );
            let bays_after = if sizes.iter().any(|s| s.changes) {
                let mut cpu_after: f64 = 0.0;
                let mut mems: Vec<f64> = Vec::new();
                for s in &sizes {
                    let (c, m) = match (s.changes, s.suggest) {
                        (true, Some(v)) => v,
                        _ => (s.request_cpu, s.request_mem),
                    };
                    cpu_after = cpu_after.max(if known(c) { c } else { 0.0 });
                    mems.push(m);
                }
                let mem_after = if !mems.is_empty() && mems.iter().all(|m| known(*m)) {
                    mems.iter().copied().fold(f64::NEG_INFINITY, f64::max)
                } else {
                    f64::NAN
                };
                bays_for(t, cpu_after, mem_after)
            } else {
                None
            };
            json!({
                "id": t.id,
                "name": t.name,
                "manualBays": t.slots_per_node.is_some(),
                "baysNow": count(bays_now),
                "baysAfter": count(bays_after),
                "repos": sizes.into_iter().map(|s| s.entry).collect::<Vec<Value>>(),
            })
        })
        .collect();
    json!({ "days": days, "minRuns": min_runs, "targets": targets })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::poller::{Node, Repo, RunnerRequest};

    const NOW: i64 = 1_772_000_000_000;
    const MIN: i64 = 60_000;
    const GIB: f64 = 1_073_741_824.0;

    fn node(name: &str, cpu_m: f64, mem: f64, ready: bool) -> Node {
        Node {
            name: name.into(),
            cpu_m,
            mem,
            ready,
            control: false,
            arch: None,
            schedulable: true,
            usage: None,
            slots_fixed: None,
            runner: false,
        }
    }

    fn target() -> TargetState {
        TargetState {
            id: "t1".into(),
            name: "Pi".into(),
            label: "pi-k3s".into(),
            hosts: vec![],
            slots_per_node: None,
            ok: true,
            error: None,
            checked_at: Some(NOW),
            asked_at: None,
            host: None,
            nodes: vec![node("n1", 8000.0, 16.0 * GIB, true)],
            pods: vec![],
            vitals: None,
            runner_cpu_m: 2000.0,
            runner_requests: vec![RunnerRequest {
                repo: "acme/app".into(),
                cpu_m: Some(2000.0),
                mem: Some(4.0 * GIB),
            }],
            repos: vec![Repo {
                owner: "acme".into(),
                name: "app".into(),
                url: "https://github.com/acme/app".into(),
                target_ids: vec!["t1".into()],
            }],
        }
    }

    /// n finished jobs of a repo, each with the given CPU and memory peaks (cycled).
    fn jobs(repo: &str, n: usize, cpu: &[f64], mem: &[f64], on: &str) -> Vec<HistoryRecord> {
        (0..n)
            .map(|i| HistoryRecord {
                id: i as u64,
                repo: repo.into(),
                name: "build".into(),
                branch: None,
                result: Some("success".into()),
                started: Some(NOW - (i as i64 + 1) * 60 * MIN),
                completed: Some(NOW - (i as i64 + 1) * 60 * MIN + 10 * MIN),
                steps: vec![],
                cpu_peak: Some(cpu[i % cpu.len()]),
                mem_peak: Some(mem[i % mem.len()]),
                target: Some(on.into()),
            })
            .collect()
    }

    #[test]
    fn quantities_and_the_values_snippet() {
        assert_eq!(cpu_quantity(800.0), "800m");
        assert_eq!(cpu_quantity(2000.0), "2");
        assert_eq!(mem_quantity(1536.0 * MI), "1536Mi");
        assert_eq!(mem_quantity(2.0 * GIB), "2Gi");
        let y = values_yaml(900.0, 1280.0 * MI);
        assert!(y.starts_with("template:\n  spec:\n    containers:\n      - name: runner\n"));
        assert!(y.ends_with("requests:\n            cpu: 900m\n            memory: 1280Mi"));
    }

    #[test]
    fn an_oversized_request_suggests_a_smaller_one_and_more_bays() {
        let history = jobs(
            "acme/app",
            20,
            &[500.0, 600.0, 700.0, 800.0],
            &[700.0 * MI, 900.0 * MI],
            "t1",
        );
        let out = right_size(&[target()], &history, NOW, 14, 5);
        let t = &out["targets"][0];
        let r = &t["repos"][0];
        assert_eq!(r["verdict"], "over");
        assert_eq!(r["runs"], 20);
        assert_eq!(r["used"]["cpuP95"], 800.0);
        assert_eq!(r["used"]["memMax"], json!(900.0 * MI));
        // 800m x 1.2 = 960, up to the next 100m; memory: max(900Mi x 1.25, 900Mi x 1.1) = 1125Mi,
        // up to 1152Mi.
        assert_eq!(r["suggest"], json!({ "cpuM": 1000.0, "mem": 1152.0 * MI }));
        assert!(r["yaml"].as_str().unwrap().contains("cpu: 1\n"));
        assert_eq!(t["baysNow"], 3); // floor(8000 x 0.95 / 2000)
        assert_eq!(t["baysAfter"], 7); // floor(7600 / 1000)
    }

    #[test]
    fn a_request_below_what_jobs_use_is_flagged_and_the_honest_bay_count_drops() {
        let history = jobs(
            "acme/app",
            10,
            &[2500.0, 2600.0, 2700.0],
            &[3.0 * GIB],
            "t1",
        );
        let out = right_size(&[target()], &history, NOW, 14, 5);
        let t = &out["targets"][0];
        assert_eq!(t["repos"][0]["verdict"], "under");
        assert_eq!(t["repos"][0]["suggest"]["cpuM"], 3300.0); // 2700 x 1.2 = 3240 -> 3300
        assert_eq!(t["baysAfter"], 2);
    }

    #[test]
    fn memory_alone_can_make_a_request_too_small_and_caps_the_bays() {
        // CPU is generous, but jobs peak at 5Gi against a 4Gi request.
        let history = jobs("acme/app", 10, &[600.0], &[5.0 * GIB], "t1");
        let out = right_size(&[target()], &history, NOW, 14, 5);
        let t = &out["targets"][0];
        assert_eq!(t["repos"][0]["verdict"], "under");
        assert_eq!(t["repos"][0]["suggest"]["mem"], json!(6400.0 * MI)); // max(5Gi x 1.25, 5Gi x 1.1)
                                                                         // CPU alone would allow floor(7600 / 800) = 9; memory allows floor(16Gi x 0.95 / 6400Mi) = 2.
        assert_eq!(t["baysAfter"], 2);
    }

    #[test]
    fn a_pod_without_requests_and_a_repo_that_fits() {
        let mut t = target();
        t.runner_cpu_m = 1000.0;
        t.repos = vec![
            Repo {
                owner: "acme".into(),
                name: "app".into(),
                url: "https://github.com/acme/app".into(),
                target_ids: vec!["t1".into()],
            },
            Repo {
                owner: "acme".into(),
                name: "web".into(),
                url: "https://github.com/acme/web".into(),
                target_ids: vec!["t1".into()],
            },
        ];
        t.runner_requests = vec![
            RunnerRequest {
                repo: "acme/app".into(),
                cpu_m: None,
                mem: None,
            },
            RunnerRequest {
                repo: "acme/web".into(),
                cpu_m: Some(1000.0),
                mem: Some(2.0 * GIB),
            },
        ];
        let mut history = jobs("acme/app", 6, &[400.0], &[500.0 * MI], "t1");
        history.extend(jobs(
            "acme/web",
            6,
            &[700.0, 800.0],
            &[GIB, 1.2 * GIB],
            "t1",
        ));
        let out = right_size(&[t], &history, NOW, 14, 5);
        let got: Vec<(&str, &str)> = out["targets"][0]["repos"]
            .as_array()
            .unwrap()
            .iter()
            .map(|r| (r["repo"].as_str().unwrap(), r["verdict"].as_str().unwrap()))
            .collect();
        assert_eq!(got, vec![("acme/app", "no-request"), ("acme/web", "fits")]);
    }

    #[test]
    fn too_few_runs_give_no_suggestion_and_old_or_other_targets_dont_count() {
        let mut history = jobs("acme/app", 3, &[500.0], &[GIB], "t1");
        // Outside the 14 days, run on another target, or never sampled.
        history.extend(
            jobs("acme/app", 5, &[500.0], &[GIB], "t1")
                .into_iter()
                .map(|mut r| {
                    r.completed = Some(NOW - 20 * DAY);
                    r
                }),
        );
        history.extend(jobs("acme/app", 5, &[500.0], &[GIB], "t2"));
        history.extend(
            jobs("acme/app", 5, &[500.0], &[GIB], "t1")
                .into_iter()
                .map(|mut r| {
                    r.cpu_peak = None;
                    r.mem_peak = None;
                    r
                }),
        );
        let out = right_size(&[target()], &history, NOW, 14, 5);
        let r = &out["targets"][0]["repos"][0];
        assert_eq!(r["verdict"], "few-runs");
        assert_eq!(r["runs"], 3);
        assert_eq!(r["suggest"], Value::Null);
        assert!(out["targets"][0]["baysAfter"].is_null());
    }

    #[test]
    fn an_older_pollers_state_uses_the_largest_cpu_request_marked_assumed() {
        let mut old = target();
        old.runner_requests = vec![];
        let out = right_size(
            &[old],
            &jobs("acme/app", 8, &[600.0], &[GIB], "t1"),
            NOW,
            14,
            5,
        );
        let r = &out["targets"][0]["repos"][0];
        assert_eq!(
            r["request"],
            json!({ "cpuM": 2000.0, "mem": Value::Null, "assumed": true })
        );
        assert_eq!(r["verdict"], "over");
    }

    #[test]
    fn bays_set_by_hand_dont_move_unready_nodes_dont_count_and_one_bay_at_least() {
        let mut by_hand = target();
        by_hand.slots_per_node = Some(4);
        assert_eq!(bays_for(&by_hand, 1000.0, f64::NAN), None);
        let mut t = target();
        t.nodes = vec![
            node("a", 4000.0, 8.0 * GIB, true),
            node("b", 4000.0, 8.0 * GIB, false),
            node("c", 500.0, GIB, true),
        ];
        assert_eq!(bays_for(&t, 1000.0, f64::NAN), Some(3 + 1));
        assert_eq!(bays_for(&t, f64::NAN, f64::NAN), None);
    }

    #[test]
    fn the_demo_gets_a_verdict_per_repo_from_its_own_history() {
        let now = NOW;
        let out = right_size(
            &crate::demo::state(now).targets,
            &crate::demo::history(now),
            now,
            14,
            5,
        );
        let t = &out["targets"][0];
        assert_eq!(t["baysNow"], 9);
        let repos: Vec<&str> = t["repos"]
            .as_array()
            .unwrap()
            .iter()
            .map(|r| r["repo"].as_str().unwrap())
            .collect();
        assert_eq!(repos, vec!["acme/api", "acme/docs", "acme/webshop"]);
        for r in t["repos"].as_array().unwrap() {
            assert!(
                r["verdict"] == "few-runs" || r["suggest"]["cpuM"].as_f64().unwrap() > 0.0,
                "{r}"
            );
        }
    }
}
