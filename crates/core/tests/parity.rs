//! The rules that exist twice (src/*.js and crates/core/src), checked against one table:
//! test/fixtures/parity.json. The page reads the same file in test/parity.test.js.
#![cfg(feature = "poll")]

use pitwall_core::{authors, format, poller, rightsize};
use serde_json::Value;

fn cases() -> Value {
    serde_json::from_str(include_str!("../../../test/fixtures/parity.json")).unwrap()
}

#[test]
fn formats_match_the_page() {
    let c = cases();
    for v in c["dur"].as_array().unwrap() {
        let ms = v[0].as_f64().unwrap();
        assert_eq!(format::dur(Some(ms)), v[1].as_str().unwrap(), "dur({ms})");
    }
    for v in c["pct"].as_array().unwrap() {
        let x = v[0].as_f64().unwrap();
        assert_eq!(format::pct(Some(x)), v[1].as_str().unwrap(), "pct({x})");
    }
    for v in c["clock"].as_array().unwrap() {
        let ms = v[0].as_f64().unwrap();
        assert_eq!(format::clock(ms), v[1].as_str().unwrap(), "clock({ms})");
    }
    for v in c["ago"].as_array().unwrap() {
        let (ms, now) = (v[0].as_i64().unwrap(), v[1].as_i64().unwrap());
        assert_eq!(
            format::ago(Some(ms), now),
            v[2].as_str().unwrap(),
            "ago({ms}, {now})"
        );
    }
}

#[test]
fn quantities_and_step_names_match_the_page() {
    let c = cases();
    for v in c["bytes"].as_array().unwrap() {
        let q = v[0].as_str().unwrap();
        assert_eq!(
            poller::bytes(&Value::String(q.into())),
            Some(v[1].as_f64().unwrap()),
            "bytes({q})"
        );
    }
    for v in c["cpuM"].as_array().unwrap() {
        let q = v[0].as_str().unwrap();
        assert_eq!(
            poller::cpu_m(&Value::String(q.into())),
            Some(v[1].as_f64().unwrap()),
            "cpu_m({q})"
        );
    }
    for v in c["stepName"].as_array().unwrap() {
        let s = v[0].as_str().unwrap();
        assert_eq!(
            poller::step_name(s),
            v[1].as_str().unwrap(),
            "step_name({s})"
        );
    }
}

#[test]
fn times_match_the_page() {
    for v in cases()["time"].as_array().unwrap() {
        let s = v[0].as_str().unwrap();
        assert_eq!(
            poller::parse_time(s),
            Some(v[1].as_i64().unwrap()),
            "parse_time({s})"
        );
    }
}

#[test]
fn authors_match_the_page() {
    for c in cases()["authors"].as_array().unwrap() {
        let a = authors::author_of(
            c["login"].as_str(),
            c["type"].as_str(),
            c["branch"].as_str().unwrap_or_default(),
            c["message"].as_str(),
        );
        assert_eq!(serde_json::to_value(a.kind).unwrap(), c["out"], "{c}");
    }
}

#[test]
fn invalid_quantities_are_refused() {
    for q in ["1ki", "1.5.5Gi"] {
        assert_eq!(poller::bytes(&Value::String(q.into())), None, "bytes({q})");
    }
}

#[test]
fn sizing_matches_the_page() {
    for v in cases()["sizingCpu"].as_array().unwrap() {
        let m = v[0].as_f64().unwrap();
        assert_eq!(
            rightsize::cpu_quantity(m),
            v[1].as_str().unwrap(),
            "cpu({m})"
        );
    }
    for v in cases()["sizingMem"].as_array().unwrap() {
        let b = v[0].as_f64().unwrap();
        assert_eq!(
            rightsize::mem_quantity(b),
            v[1].as_str().unwrap(),
            "mem({b})"
        );
    }
}

#[test]
fn job_kinds_match_the_page() {
    use pitwall_core::model::Kind;
    for v in cases()["kinds"].as_array().unwrap() {
        let job = poller::Job {
            status: v[0].as_str().unwrap().into(),
            conclusion: v[1].as_str().map(String::from),
            ..Default::default()
        };
        let got = match Kind::of(&job) {
            Kind::Running => "running",
            Kind::Queued => "queued",
            Kind::Success => "success",
            Kind::Failure => "failure",
            Kind::Cancelled => "cancelled",
            Kind::Skipped => "skipped",
        };
        assert_eq!(got, v[2].as_str().unwrap(), "{v}");
    }
}

#[test]
fn target_validation_matches_the_page() {
    for c in cases()["configs"].as_array().unwrap() {
        let target: pitwall_core::config::Target =
            serde_json::from_value(c["target"].clone()).unwrap();
        let cfg = pitwall_core::config::Config {
            targets: vec![target],
        };
        assert_eq!(
            pitwall_core::config::validate(&cfg).is_ok(),
            c["ok"].as_bool().unwrap(),
            "{}",
            c["target"]
        );
    }
}
