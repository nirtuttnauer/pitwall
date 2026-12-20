//! This machine's CPU and memory, parsed per OS. Split out of hostrunner.rs.

use super::*;

/// One reading: cores, total and used memory in bytes, and either CPU busy now (0–1) or the
/// counters (busy, total) to take the difference of.
#[derive(Clone, Debug, PartialEq, Default)]
pub struct Vitals {
    pub cores: u32,
    pub mem: u64,
    pub mem_used: u64,
    pub busy: Option<f64>,
    pub times: Option<(u64, u64)>,
}

/// Linux: /proc/stat's first line and /proc/meminfo.
pub(super) fn parse_linux(stat: &str, meminfo: &str) -> Option<Vitals> {
    let cpu = stat.lines().find(|l| l.starts_with("cpu "))?;
    let n: Vec<u64> = cpu
        .split_whitespace()
        .skip(1)
        .take(8)
        .filter_map(|x| x.parse().ok())
        .collect();
    if n.len() < 4 {
        return None;
    }
    let total: u64 = n.iter().sum();
    let idle = n[3] + n.get(4).copied().unwrap_or(0);
    let cores = stat
        .lines()
        .filter(|l| l.starts_with("cpu") && l.as_bytes().get(3).is_some_and(u8::is_ascii_digit))
        .count() as u32;
    let kb = |key: &str| {
        meminfo
            .lines()
            .find(|l| l.starts_with(key))
            .and_then(|l| l.split_whitespace().nth(1))
            .and_then(|x| x.parse::<u64>().ok())
            .map(|k| k * 1024)
    };
    let mem = kb("MemTotal:")?;
    let avail = kb("MemAvailable:").or_else(|| kb("MemFree:"))?;
    Some(Vitals {
        cores: cores.max(1),
        mem,
        mem_used: mem.saturating_sub(avail),
        busy: None,
        times: Some((total - idle, total)),
    })
}

/// macOS: `sysctl -n hw.ncpu hw.memsize`, the sum of `ps -A -o %cpu`, and `vm_stat`.
pub(super) fn parse_macos(sysctl: &str, ps: &str, vm_stat: &str) -> Option<Vitals> {
    let mut it = sysctl.split_whitespace();
    let cores: u32 = it.next()?.parse().ok()?;
    let mem: u64 = it.next()?.parse().ok()?;
    let pct: f64 = ps
        .lines()
        .filter_map(|l| l.trim().parse::<f64>().ok())
        .sum();
    let page: u64 = vm_stat
        .lines()
        .next()
        .and_then(|l| l.split("page size of ").nth(1))
        .and_then(|r| r.split_whitespace().next())
        .and_then(|x| x.parse().ok())
        .unwrap_or(4096);
    let pages = |key: &str| {
        vm_stat
            .lines()
            .find(|l| l.starts_with(key))
            .and_then(|l| l.rsplit(':').next())
            .and_then(|x| x.trim().trim_end_matches('.').parse::<u64>().ok())
            .unwrap_or(0)
    };
    let used =
        (pages("Pages active") + pages("Pages wired down") + pages("Pages occupied by compressor"))
            * page;
    Some(Vitals {
        cores: cores.max(1),
        mem,
        mem_used: used.min(mem),
        busy: Some((pct / (cores.max(1) as f64 * 100.0)).clamp(0.0, 1.0)),
        times: None,
    })
}

/// Windows: four lines from PowerShell: CPU load %, total and free memory in KB, logical cores.
pub(super) fn parse_windows(out: &str) -> Option<Vitals> {
    let n: Vec<f64> = out
        .lines()
        .filter_map(|l| l.trim().replace(',', ".").parse::<f64>().ok())
        .collect();
    if n.len() < 4 {
        return None;
    }
    let mem = (n[1] * 1024.0) as u64;
    Some(Vitals {
        cores: (n[3] as u32).max(1),
        mem,
        mem_used: mem.saturating_sub((n[2] * 1024.0) as u64),
        busy: Some((n[0] / 100.0).clamp(0.0, 1.0)),
        times: None,
    })
}

const WIN_VITALS: &str = "(Get-CimInstance Win32_Processor | Measure-Object -Property LoadPercentage -Average).Average; \
$o = Get-CimInstance Win32_OperatingSystem; $o.TotalVisibleMemorySize; $o.FreePhysicalMemory; \
(Get-CimInstance Win32_ComputerSystem).NumberOfLogicalProcessors";

pub(super) fn read_vitals() -> Option<Vitals> {
    let out = |cmd: &mut Command| {
        cmd.stdin(Stdio::null())
            .output()
            .ok()
            .filter(|o| o.status.success())
            .map(|o| String::from_utf8_lossy(&o.stdout).into_owned())
    };
    match std::env::consts::OS {
        "linux" => parse_linux(
            &std::fs::read_to_string("/proc/stat").ok()?,
            &std::fs::read_to_string("/proc/meminfo").ok()?,
        ),
        "macos" => parse_macos(
            &out(quiet_command("/usr/sbin/sysctl").args(["-n", "hw.ncpu", "hw.memsize"]))?,
            &out(quiet_command("/bin/ps").args(["-A", "-o", "%cpu="]))?,
            &out(&mut quiet_command("/usr/bin/vm_stat"))?,
        ),
        "windows" => parse_windows(&out(quiet_command("powershell").args([
            "-NoProfile",
            "-NonInteractive",
            "-Command",
            WIN_VITALS,
        ]))?),
        _ => None,
    }
}

/// CPU busy between two counter readings, or None without an earlier one (or counters went back).
pub(super) fn busy_between(prev: Option<(u64, u64)>, cur: (u64, u64)) -> Option<f64> {
    let (pb, pt) = prev?;
    let (cb, ct) = cur;
    if ct <= pt || cb < pb {
        return None;
    }
    Some(((cb - pb) as f64 / (ct - pt) as f64).clamp(0.0, 1.0))
}
