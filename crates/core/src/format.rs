//! Durations and times as the page writes them (src/format.js). All durations are milliseconds.

/// 1m 05s, 2h 03m, 42s
pub fn dur(ms: Option<f64>) -> String {
    let Some(ms) = ms.filter(|m| m.is_finite() && *m >= 0.0) else {
        return "—".into();
    };
    let s = (ms / 1000.0).round() as i64;
    if s < 60 {
        return format!("{s}s");
    }
    let m = s / 60;
    if m < 60 {
        return format!("{m}m {:02}s", s % 60);
    }
    format!("{}h {:02}m", m / 60, m % 60)
}

/// Coarse duration for estimates: 4m, 1h 10m, under a minute
pub fn approx(ms: Option<f64>) -> String {
    let Some(ms) = ms.filter(|m| m.is_finite()) else {
        return "—".into();
    };
    if ms < 60e3 {
        return "under a minute".into();
    }
    let m = (ms / 60e3).round() as i64;
    match (m / 60, m % 60) {
        (0, m) => format!("{m}m"),
        (h, 0) => format!("{h}h"),
        (h, m) => format!("{h}h {m}m"),
    }
}

/// Compact coarse duration: 4m, 1h 10m, <1m.
pub fn approx_short(ms: Option<f64>) -> String {
    match ms.filter(|m| m.is_finite()) {
        Some(m) if m < 60e3 => "<1m".into(),
        other => approx(other),
    }
}

/// "now", "~6m", or "~6m (4m–9m)" for a duration range in ms.
pub fn approx_range(mid_ms: f64, low_ms: f64, high_ms: f64) -> String {
    if mid_ms < 30e3 && high_ms < 30e3 {
        return "now".into();
    }
    let (m, l, h) = (
        approx_short(Some(mid_ms)),
        approx_short(Some(low_ms)),
        approx_short(Some(high_ms)),
    );
    if l == h {
        format!("~{m}")
    } else {
        format!("~{m} ({l}–{h})")
    }
}

/// Stopwatch: 4:07, 1:02:33
pub fn clock(ms: f64) -> String {
    let s = if ms.is_finite() && ms > 0.0 {
        (ms / 1000.0) as i64
    } else {
        0
    };
    let (h, m) = (s / 3600, (s % 3600) / 60);
    if h > 0 {
        format!("{h}:{m:02}:{:02}", s % 60)
    } else {
        format!("{m}:{:02}", s % 60)
    }
}

/// just now, 4m ago, 3h ago, 2d ago
pub fn ago(ms: Option<i64>, now: i64) -> String {
    let Some(ms) = ms else { return "—".into() };
    let d = now - ms;
    if d < 60_000 {
        "just now".into()
    } else if d < 3_600_000 {
        format!("{}m ago", d / 60_000)
    } else if d < 86_400_000 {
        format!("{}h ago", d / 3_600_000)
    } else {
        format!("{}d ago", d / 86_400_000)
    }
}

pub fn pct(x: Option<f64>) -> String {
    // Math.round, like the page: halves go toward +infinity, so -87.5 is -87.
    x.filter(|x| x.is_finite())
        .map_or("—".into(), |x| format!("{}%", (x * 100.0 + 0.5).floor()))
}

/// 3.9 GiB, 820 MiB
pub fn size(b: f64) -> String {
    if !b.is_finite() {
        return "—".into();
    }
    let gib = b / 1_073_741_824.0;
    if gib >= 1.0 {
        format!("{gib:.1} GiB")
    } else {
        format!("{:.0} MiB", b / 1_048_576.0)
    }
}

/// Milliseconds since the epoch as an ISO 8601 UTC time, e.g. 2026-12-08T21:05:23Z.
pub fn iso(ms: i64) -> String {
    let secs = ms.div_euclid(1000);
    let (days, rem) = (secs.div_euclid(86_400), secs.rem_euclid(86_400));
    // Howard Hinnant's civil_from_days.
    let z = days + 719_468;
    let era = z.div_euclid(146_097);
    let doe = z.rem_euclid(146_097);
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

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn formats() {
        assert_eq!(dur(Some(42_000.0)), "42s");
        assert_eq!(dur(Some(65_000.0)), "1m 05s");
        assert_eq!(dur(Some(7_380_000.0)), "2h 03m");
        assert_eq!(dur(None), "—");
        assert_eq!(approx(Some(30e3)), "under a minute");
        assert_eq!(approx(Some(70.0 * 60e3)), "1h 10m");
        assert_eq!(clock(247_000.0), "4:07");
        assert_eq!(clock(3_753_000.0), "1:02:33");
        assert_eq!(ago(Some(0), 5 * 60_000), "5m ago");
        assert_eq!(pct(Some(0.876)), "88%");
        assert_eq!(size(4.1 * 1_073_741_824.0), "4.1 GiB");
        // The edges the JS tests pin too: nothing to show, and each "ago" bucket.
        assert_eq!(dur(Some(-1.0)), "—");
        assert_eq!(dur(Some(f64::NAN)), "—");
        assert_eq!(clock(-5.0), "0:00");
        assert_eq!(ago(None, 0), "—");
        assert_eq!(ago(Some(0), 30_000), "just now");
        assert_eq!(ago(Some(0), 3_600_000), "1h ago");
        assert_eq!(ago(Some(0), 86_400_000), "1d ago");
        assert_eq!(approx_short(Some(30e3)), "<1m");
        assert_eq!(approx_range(10e3, 5e3, 20e3), "now");
        assert_eq!(iso(0), "1970-01-01T00:00:00Z");
        assert_eq!(iso(1_796_763_923_000), "2026-12-08T21:05:23Z");
        assert_eq!(iso(951_782_400_000), "2000-02-29T00:00:00Z");
    }
}
