//! Drawing. Four views: Overview (bays per node, the queue, recent jobs), Repos, Activity
//! and Strategy (how long a push to each repo would wait and run), plus popups for a job's details and its log. Plain box drawing and a few
//! symbols only, so it reads well over SSH and in any terminal; NO_COLOR turns colors off.

use crate::app::{App, Popup, STRATEGY, TABS, WINDOW_MS};
use pitwall_core::eta::{Eta, Verdict};
use pitwall_core::format::{ago, approx, clock, dur, pct, size};
use pitwall_core::model;
use pitwall_core::model::{Bay, JobView, Kind, NodeView, Queued, TargetView};
use ratatui::layout::{Constraint, Layout, Rect};
use ratatui::style::{Color, Modifier, Style};
use ratatui::text::{Line, Span};
use ratatui::widgets::{Block, Cell, Clear, Paragraph, Row, Table, TableState, Tabs, Wrap};
use ratatui::Frame;
use std::sync::OnceLock;

fn no_color() -> bool {
    static NO: OnceLock<bool> = OnceLock::new();
    *NO.get_or_init(|| std::env::var_os("NO_COLOR").is_some_and(|v| !v.is_empty()))
}

fn fg(c: Color) -> Style {
    if no_color() {
        Style::default()
    } else {
        Style::default().fg(c)
    }
}
fn dim() -> Style {
    fg(Color::DarkGray)
}
fn bold() -> Style {
    Style::default().add_modifier(Modifier::BOLD)
}
fn selected() -> Style {
    if no_color() {
        Style::default().add_modifier(Modifier::REVERSED)
    } else {
        Style::default()
            .bg(Color::Rgb(40, 52, 74))
            .add_modifier(Modifier::BOLD)
    }
}

fn kind_style(k: Kind) -> Style {
    fg(match k {
        Kind::Running => Color::Yellow,
        Kind::Queued => Color::Cyan,
        Kind::Success => Color::Green,
        Kind::Failure => Color::Red,
        Kind::Cancelled | Kind::Skipped => Color::DarkGray,
    })
}
fn kind_symbol(k: Kind) -> &'static str {
    match k {
        Kind::Running => "●",
        Kind::Queued => "◷",
        Kind::Success => "✓",
        Kind::Failure => "✗",
        Kind::Cancelled => "⊘",
        Kind::Skipped => "–",
    }
}

/// Cut to a width, with an ellipsis when it doesn't fit.
fn fit(s: &str, w: usize) -> String {
    if s.chars().count() <= w {
        format!("{s:<w$}")
    } else if w == 0 {
        String::new()
    } else {
        format!("{}…", s.chars().take(w - 1).collect::<String>())
    }
}

/// A bar of `w` cells, `x` of the way full.
fn bar(x: f64, w: usize) -> String {
    let n = ((x.clamp(0.0, 1.0)) * w as f64).round() as usize;
    format!("{}{}", "▰".repeat(n), "▱".repeat(w - n))
}

/// Green under 60%, yellow under 85%, red above.
fn load_style(x: f64) -> Style {
    fg(if x < 0.6 {
        Color::Green
    } else if x < 0.85 {
        Color::Yellow
    } else {
        Color::Red
    })
}

/// " · by dev", or " · by Claude (AI agent, as dev)" for a bot or an agent.
fn by(job: &pitwall_core::poller::Job) -> String {
    use pitwall_core::authors::AuthorKind;
    let a = &job.author;
    match a.kind {
        AuthorKind::Human => job
            .actor
            .as_ref()
            .map_or(String::new(), |l| format!(" · by {l}")),
        AuthorKind::Bot => format!(" · by {} (bot)", a.name),
        AuthorKind::Agent if !a.login.is_empty() && !a.login.eq_ignore_ascii_case(&a.name) => {
            format!(" · by {} (AI agent, as {})", a.name, a.login)
        }
        AuthorKind::Agent => format!(" · by {} (AI agent)", a.name),
    }
}

fn branch_or_pr(j: &JobView) -> String {
    j.job
        .pr
        .map_or_else(|| j.job.branch.clone(), |p| format!("#{p}"))
}

pub fn draw(f: &mut Frame, app: &mut App) {
    app.refresh_model();
    let rows = app.row_count();
    app.selected = app.selected.min(rows.saturating_sub(1));
    let area = f.area();
    let notices = notices(app);
    let [header, notice_area, tabs, body, footer] = Layout::vertical([
        Constraint::Length(1),
        Constraint::Length(notices.len().min(3) as u16),
        Constraint::Length(1),
        Constraint::Min(3),
        Constraint::Length(1),
    ])
    .areas(area);
    f.render_widget(Paragraph::new(header_line(app)), header);
    f.render_widget(
        Paragraph::new(notices).wrap(Wrap { trim: true }),
        notice_area,
    );
    f.render_widget(
        Tabs::new(
            TABS.iter()
                .enumerate()
                .map(|(i, t)| format!("{} {t}", i + 1)),
        )
        .select(app.tab)
        .style(dim())
        .highlight_style(
            bold()
                .patch(fg(Color::White))
                .add_modifier(Modifier::UNDERLINED),
        )
        .divider("│"),
        tabs,
    );
    match app.tab {
        0 => overview(f, app, body),
        1 => repos(f, app, body),
        2 => activity(f, app, body),
        _ => strategy(f, app, body),
    }
    let keys = match app.popup {
        Popup::None if app.tab == STRATEGY => "q quit  1-4/Tab views  ↑↓ pick a repo  r refresh",
        Popup::None => "q quit  1-4/Tab views  ↑↓ move  Enter details  l log  r refresh",
        Popup::Details(_) => "Esc close  l log",
        Popup::Log { .. } => "Esc close  ↑↓ PgUp PgDn scroll  g/G top/end",
    };
    let mut foot = vec![Span::styled(keys, dim())];
    if let Some(v) = app.update.lock().unwrap().as_deref() {
        foot.push(Span::styled(
            format!("   {v} is out: pitwall update"),
            fg(Color::Yellow),
        ));
    }
    f.render_widget(Paragraph::new(Line::from(foot)), footer);
    popup(f, app, area);
}

fn header_line(app: &App) -> Line<'static> {
    let Some(m) = &app.model else {
        return Line::default();
    };
    let mut spans = vec![Span::styled(" PITWALL ", bold().patch(fg(Color::Magenta)))];
    if app.demo() {
        spans.push(Span::styled("demo ", fg(Color::Magenta)));
    }
    for t in &m.targets {
        let s = &t.target;
        let (dot, style) = match (s.ok, s.checked_at) {
            (_, None) => ("○", dim()),
            (true, _) => ("●", fg(Color::Green)),
            (false, _) => ("●", fg(Color::Red)),
        };
        spans.push(Span::raw("│ "));
        spans.push(Span::styled(format!("{dot} "), style));
        spans.push(Span::styled(s.name.clone(), bold()));
        let checked = if s.checked_at.is_some() {
            format!(" {}", ago(s.checked_at, app.now))
        } else {
            " connecting…".into()
        };
        spans.push(Span::styled(format!("{checked} "), dim()));
    }
    let g = &app.state.github;
    let (dot, style) = match (g.ok, g.checked_at) {
        (_, None) => ("○", dim()),
        (true, _) if g.warning.is_some() => ("●", fg(Color::Yellow)),
        (true, _) => ("●", fg(Color::Green)),
        (false, _) => ("●", fg(Color::Red)),
    };
    spans.push(Span::raw("│ "));
    spans.push(Span::styled(format!("{dot} "), style));
    spans.push(Span::styled("GitHub", bold()));
    if let Some(r) = g.rate_remaining {
        spans.push(Span::styled(format!(" {r} left"), dim()));
    }
    spans.push(Span::raw(" │ "));
    spans.push(Span::styled(
        format!("{}/{}", m.running_count, m.total_slots),
        bold().patch(fg(Color::Yellow)),
    ));
    spans.push(Span::raw(" bays busy · "));
    spans.push(Span::styled(
        format!("{}", m.queue_count),
        bold().patch(fg(Color::Cyan)),
    ));
    spans.push(Span::raw(" queued │ "));
    let mt = &m.metrics;
    spans.push(Span::styled(
        format!(
            "{}h: {} jobs, {} passed, wait {}",
            WINDOW_MS / 3_600_000,
            mt.jobs,
            pct(mt.pass_rate),
            approx(mt.wait_p50)
        ),
        dim(),
    ));
    Line::from(spans)
}

/// Problems worth a line under the header: a target that's down, GitHub errors or warnings.
fn notices(app: &App) -> Vec<Line<'static>> {
    let mut out = vec![];
    for t in &app.state.targets {
        if let (false, Some(e)) = (t.ok, &t.error) {
            out.push(Line::from(vec![
                Span::styled(" ✗ ", fg(Color::Red)),
                Span::styled(format!("{}: ", t.name), bold()),
                Span::raw(e.clone()),
            ]));
        }
    }
    let g = &app.state.github;
    if let Some(e) = &g.error {
        if g.checked_at.is_some() {
            out.push(Line::from(vec![
                Span::styled(" ✗ GitHub: ", fg(Color::Red)),
                Span::raw(e.clone()),
            ]));
        }
    }
    if let Some(w) = &g.warning {
        out.push(Line::from(vec![
            Span::styled(" ! ", fg(Color::Yellow)),
            Span::raw(w.clone()),
        ]));
    }
    if let Some(m) = &app.model {
        if m.stale_jobs > 0 {
            out.push(Line::from(vec![
                Span::styled(" ! ", fg(Color::Yellow)),
                Span::raw(format!(
                    "{} job{} belong to runs a newer push replaced.",
                    m.stale_jobs,
                    if m.stale_jobs == 1 { "" } else { "s" }
                )),
            ]));
        }
    }
    out
}

// ---------- Overview ----------

fn overview(f: &mut Frame, app: &App, area: Rect) {
    let Some(m) = &app.model else { return };
    // Side by side when there's room; stacked in a narrow terminal (a phone over SSH, a split pane).
    let bay_lines: usize = m
        .targets
        .iter()
        .map(|t| t.nodes.iter().map(|n| n.bays.len() + 1).sum::<usize>() + t.waiting.len() + 1)
        .sum();
    let [left, right] = if area.width >= 110 {
        Layout::horizontal([Constraint::Percentage(58), Constraint::Percentage(42)]).areas(area)
    } else {
        Layout::vertical([Constraint::Length(bay_lines as u16 + 2), Constraint::Min(6)]).areas(area)
    };
    let mut row = 0usize; // index into app.rows(): bays with jobs first, then the queue

    // Bays, one block per target.
    let mut lines: Vec<Line> = vec![];
    let w = left.width.saturating_sub(2) as usize;
    for t in &m.targets {
        if m.targets.len() > 1 {
            lines.push(Line::from(Span::styled(
                format!("{} · {}", t.target.name, t.target.label),
                bold(),
            )));
        }
        if t.nodes.is_empty() {
            let why = if t.target.checked_at.is_none() {
                "Connecting…"
            } else {
                "No nodes seen."
            };
            lines.push(Line::from(Span::styled(format!("  {why}"), dim())));
        }
        for n in &t.nodes {
            lines.push(node_line(n));
            for b in &n.bays {
                let sel = b.job.is_some() && row == app.selected && app.tab == 0;
                lines.push(bay_line(b, app.now, w, sel));
                if b.job.is_some() {
                    row += 1;
                }
            }
        }
        for b in &t.waiting {
            lines.push(bay_line(b, app.now, w, false).patch_style(dim()));
        }
        lines.push(Line::default());
    }
    let title = format!(" Bays · {}/{} busy ", m.running_count, m.total_slots);
    f.render_widget(
        Paragraph::new(lines).block(Block::bordered().title(title).border_style(dim())),
        left,
    );

    // Queue and recent jobs.
    let queue_len: usize = m.targets.iter().map(|t| t.queue.len()).sum();
    let [qa, ra] = Layout::vertical([
        Constraint::Length(queue_len.max(1) as u16 + 2),
        Constraint::Min(3),
    ])
    .areas(right);
    let qw = qa.width.saturating_sub(2) as usize;
    let mut qlines: Vec<Line> = vec![];
    for t in &m.targets {
        for q in &t.queue {
            qlines.push(queue_line(
                q,
                t,
                app.now,
                qw,
                row == app.selected && app.tab == 0,
            ));
            row += 1;
        }
    }
    if qlines.is_empty() {
        qlines.push(Line::from(Span::styled("Nothing waiting.", dim())));
    }
    f.render_widget(
        Paragraph::new(qlines).block(
            Block::bordered()
                .title(format!(" Queue · {queue_len} "))
                .border_style(dim()),
        ),
        qa,
    );
    let rw = ra.width.saturating_sub(2) as usize;
    let recent: Vec<Line> = m
        .recent
        .iter()
        .filter(|j| j.kind != Kind::Running)
        .take(ra.height.saturating_sub(2) as usize)
        .map(|j| recent_line(j, app.now, rw))
        .collect();
    f.render_widget(
        Paragraph::new(recent).block(Block::bordered().title(" Recent ").border_style(dim())),
        ra,
    );
}

fn node_line(n: &NodeView) -> Line<'static> {
    let mut spans = vec![Span::styled(n.node.name.clone(), bold())];
    let mut tags = vec![];
    if let Some(a) = &n.node.arch {
        tags.push(a.clone());
    }
    if n.node.control {
        tags.push("control".into());
    }
    if !n.node.ready {
        tags.push("not ready".into());
    } else if !n.node.schedulable {
        tags.push("cordoned".into());
    }
    spans.push(Span::styled(format!(" {} ", tags.join(" · ")), dim()));
    spans.push(Span::styled(
        format!("{}/{} ", n.busy, n.slots),
        fg(Color::Yellow),
    ));
    if let Some(u) = &n.node.usage {
        let cpu = u.cpu_m / n.node.cpu_m;
        let mem = u.mem / n.node.mem;
        spans.push(Span::styled(" cpu ", dim()));
        spans.push(Span::styled(
            format!("{} {:>3}", bar(cpu, 5), pct(Some(cpu))),
            load_style(cpu),
        ));
        spans.push(Span::styled("  mem ", dim()));
        spans.push(Span::styled(
            format!("{} {:>3}", bar(mem, 5), pct(Some(mem))),
            load_style(mem),
        ));
    }
    if let Some(v) = &n.vitals {
        if let Some(t) = v.temp_milli_c {
            let c = t / 1000.0;
            spans.push(Span::styled(
                format!("  {c:.0}°C"),
                load_style((c - 30.0) / 50.0),
            ));
        }
        if v.cpus > 0.0 {
            spans.push(Span::styled(
                format!("  load {:.1}", v.load),
                load_style(v.load / v.cpus / 1.5),
            ));
        }
        if v.throttled.as_deref().is_some_and(|t| t != "0x0") {
            spans.push(Span::styled("  ⚡ power", fg(Color::Red)));
        }
        if v.mem_total > 0.0 && n.node.usage.is_none() {
            spans.push(Span::styled(
                format!("  {} free", size(v.mem_available)),
                dim(),
            ));
        }
    }
    Line::from(spans)
}

fn bay_line(b: &Bay, now: i64, w: usize, sel: bool) -> Line<'static> {
    let base = if sel { selected() } else { Style::default() };
    if b.idle() {
        return Line::from(vec![
            Span::styled("  ○ ", dim()),
            Span::styled("idle", dim()),
        ])
        .style(base);
    }
    let elapsed = b.since.map_or(f64::NAN, |s| (now - s) as f64);
    let repo = fit(b.repo.as_deref().unwrap_or("?"), 10);
    let Some(j) = &b.job else {
        return Line::from(vec![
            Span::styled("  ◌ ", fg(Color::Yellow)),
            Span::styled(repo, bold()),
            Span::styled(format!(" starting a runner… {}", clock(elapsed)), dim()),
        ])
        .style(base);
    };
    let name_w = (w.saturating_sub(46) * 3 / 5).clamp(8, 28);
    let mut spans = vec![
        Span::styled("  ● ", kind_style(Kind::Running)),
        Span::styled(repo, bold()),
        Span::raw(" "),
        Span::raw(fit(&j.job.name, name_w)),
        Span::styled(format!(" {:>7}", clock(elapsed)), fg(Color::Yellow)),
    ];
    let expected = b.expected.filter(|e| e.is_finite());
    spans.push(Span::styled(
        format!(" / {:<5}", expected.map_or("?".into(), |e| approx(Some(e)))),
        dim(),
    ));
    if let Some((done, total, current, _)) = j.steps() {
        let x = expected.map_or(done as f64 / total as f64, |e| elapsed / e);
        let over = expected.is_some_and(|e| elapsed > e * 1.5);
        spans.push(Span::styled(
            format!(" {} ", bar(x, 8)),
            if over {
                fg(Color::Red)
            } else {
                fg(Color::Yellow)
            },
        ));
        spans.push(Span::styled(format!("{done}/{total} "), dim()));
        if let Some(c) = current {
            spans.push(Span::raw(fit(c, w.saturating_sub(name_w + 46).max(4))));
        }
    }
    Line::from(spans).style(base)
}

fn queue_line(q: &Queued, t: &TargetView, now: i64, w: usize, sel: bool) -> Line<'static> {
    let waited = q.since.map_or(f64::NAN, |s| (now - s) as f64);
    let start = q.starts_at - now as f64;
    let when = if start <= 30e3 {
        if t.slots == 0 {
            "no bays".to_string()
        } else {
            "starts now".into()
        }
    } else {
        let lo = approx(Some(q.starts_low - now as f64));
        let hi = approx(Some(q.starts_high - now as f64));
        if lo == hi {
            format!("in ~{lo}")
        } else {
            format!("in {lo}–{hi}")
        }
    };
    let name_w = w.saturating_sub(40).clamp(6, 30);
    Line::from(vec![
        Span::styled("◷ ", kind_style(Kind::Queued)),
        Span::styled(fit(&q.job.repo, 9), bold()),
        Span::raw(" "),
        Span::raw(fit(&q.job.job.name, name_w)),
        Span::styled(format!(" {:<13}", when), fg(Color::Cyan)),
        Span::styled(
            format!(
                " waited {}",
                approx(Some(waited)).replace("under a minute", "<1m")
            ),
            dim(),
        ),
    ])
    .style(if sel { selected() } else { Style::default() })
}

fn recent_line(j: &JobView, now: i64, w: usize) -> Line<'static> {
    let name_w = w.saturating_sub(38).clamp(6, 30);
    Line::from(vec![
        Span::styled(format!("{} ", kind_symbol(j.kind)), kind_style(j.kind)),
        Span::styled(fit(&j.repo, 9), bold()),
        Span::raw(" "),
        Span::raw(fit(&j.job.name, name_w)),
        Span::styled(format!(" {:>7}", dur(j.run_ms().map(|d| d as f64))), dim()),
        Span::styled(
            format!(" {:>8}", ago(j.job.completed_at.or(j.job.started_at), now)),
            dim(),
        ),
        Span::styled(
            format!(
                " {}",
                fit(&branch_or_pr(j), w.saturating_sub(name_w + 30).max(4))
            ),
            dim(),
        ),
    ])
}

// ---------- Repos ----------

fn repos(f: &mut Frame, app: &App, area: Rect) {
    let Some(m) = &app.model else { return };
    let header = Row::new([
        "Repo",
        "Run",
        "Queue",
        "Latest job",
        "Result",
        "Pass",
        "Typical run",
        "Wait",
        "Last",
    ])
    .style(dim().add_modifier(Modifier::BOLD));
    let rows: Vec<Row> = m
        .active_repos
        .iter()
        .map(|r| {
            let last = r.last.as_ref();
            Row::new(vec![
                Cell::from(Span::styled(r.name.clone(), bold())),
                Cell::from(Span::styled(
                    if r.running > 0 {
                        r.running.to_string()
                    } else {
                        "·".into()
                    },
                    kind_style(Kind::Running),
                )),
                Cell::from(Span::styled(
                    if r.queued > 0 {
                        r.queued.to_string()
                    } else {
                        "·".into()
                    },
                    kind_style(Kind::Queued),
                )),
                Cell::from(last.map_or(String::new(), |j| j.job.name.clone())),
                Cell::from(last.map_or(Span::raw(""), |j| {
                    Span::styled(
                        format!("{} {}", kind_symbol(j.kind), j.kind.label()),
                        kind_style(j.kind),
                    )
                })),
                Cell::from(Span::styled(
                    pct(r.pass_rate),
                    match r.pass_rate {
                        Some(p) if p < 0.7 => fg(Color::Red),
                        Some(p) if p < 0.9 => fg(Color::Yellow),
                        Some(_) => fg(Color::Green),
                        None => dim(),
                    },
                )),
                Cell::from(dur(r.run_p50)),
                Cell::from(approx(r.wait_p50).replace("under a minute", "<1m")),
                Cell::from(Span::styled(ago(r.last_at, app.now), dim())),
            ])
        })
        .collect();
    let quiet = if m.quiet_repos.is_empty() {
        String::new()
    } else {
        format!(
            " · quiet: {}",
            m.quiet_repos
                .iter()
                .map(|r| r.name.as_str())
                .collect::<Vec<_>>()
                .join(", ")
        )
    };
    let table = Table::new(
        rows,
        [
            Constraint::Min(12),
            Constraint::Length(4),
            Constraint::Length(6),
            Constraint::Min(16),
            Constraint::Length(12),
            Constraint::Length(5),
            Constraint::Length(12),
            Constraint::Length(6),
            Constraint::Length(9),
        ],
    )
    .header(header)
    .row_highlight_style(selected())
    .block(
        Block::bordered()
            .title(format!(" Repos · {}{quiet} ", m.active_repos.len()))
            .border_style(dim()),
    );
    let mut state = TableState::default().with_selected(Some(app.selected));
    f.render_stateful_widget(table, area, &mut state);
}

// ---------- Activity ----------

fn activity(f: &mut Frame, app: &App, area: Rect) {
    let Some(m) = &app.model else { return };
    let header = Row::new([
        "", "Repo", "Job", "Branch", "Waited", "Ran", "When", "Runner",
    ])
    .style(dim().add_modifier(Modifier::BOLD));
    let rows: Vec<Row> = m
        .recent
        .iter()
        .map(|j| {
            let ran = if j.kind == Kind::Running {
                Span::styled(
                    clock(j.job.started_at.map_or(0.0, |s| (app.now - s) as f64)),
                    fg(Color::Yellow),
                )
            } else {
                Span::raw(dur(j.run_ms().map(|d| d as f64)))
            };
            Row::new(vec![
                Cell::from(Span::styled(kind_symbol(j.kind), kind_style(j.kind))),
                Cell::from(Span::styled(j.repo.clone(), bold())),
                Cell::from(j.job.name.clone()),
                Cell::from(Span::styled(branch_or_pr(j), dim())),
                Cell::from(dur(j.wait_ms().map(|d| d as f64))),
                Cell::from(ran),
                Cell::from(Span::styled(
                    ago(j.job.completed_at.or(j.job.started_at), app.now),
                    dim(),
                )),
                Cell::from(Span::styled(
                    j.job.runner.clone().unwrap_or_default(),
                    dim(),
                )),
            ])
        })
        .collect();
    let table = Table::new(
        rows,
        [
            Constraint::Length(1),
            Constraint::Length(10),
            Constraint::Min(18),
            Constraint::Length(18),
            Constraint::Length(7),
            Constraint::Length(8),
            Constraint::Length(9),
            Constraint::Length(20),
        ],
    )
    .header(header)
    .row_highlight_style(selected())
    .block(
        Block::bordered()
            .title(format!(" Activity · {} jobs ", m.recent.len()))
            .border_style(dim()),
    );
    let mut state = TableState::default().with_selected(Some(app.selected));
    f.render_stateful_widget(table, area, &mut state);
}

// ---------- Strategy ----------

fn verdict_style(v: Verdict) -> Style {
    fg(match v {
        Verdict::Clear => Color::Green,
        Verdict::Busy => Color::Yellow,
        Verdict::BackedUp => Color::Red,
    })
}

fn verdict_label(v: Verdict) -> &'static str {
    match v {
        Verdict::Clear => "● clear",
        Verdict::Busy => "● busy",
        Verdict::BackedUp => "● backed up",
    }
}

/// "now", "~6m", or "~6m (4–9m)" for a duration in ms.
fn eta_text(mid: f64, low: f64, high: f64) -> String {
    if mid < 30e3 && high < 30e3 {
        return "now".into();
    }
    let a = |x: f64| approx(Some(x)).replace("under a minute", "<1m");
    let (m, l, h) = (a(mid), a(low), a(high));
    if l == h {
        format!("~{m}")
    } else {
        format!("~{m} ({l}–{h})")
    }
}

fn strategy(f: &mut Frame, app: &App, area: Rect) {
    let Some(m) = &app.model else { return };
    let etas = app.etas();
    let [top, bottom] = Layout::vertical([
        Constraint::Length(etas.len().max(1) as u16 + 3),
        Constraint::Min(6),
    ])
    .areas(area);

    // One row per repo: if you pushed now.
    let header = Row::new(["Repo", "Runners", "Starts", "Runs", "Done", "Jobs", "Ahead"])
        .style(dim().add_modifier(Modifier::BOLD));
    let rows: Vec<Row> = etas
        .iter()
        .map(|e| {
            let w = e.first_start.from_now(e.now);
            let d = e.done.from_now(e.now);
            let r = e.longest_run();
            Row::new(vec![
                Cell::from(Span::styled(
                    e.repo.split('/').nth(1).unwrap_or(&e.repo).to_string(),
                    bold(),
                )),
                Cell::from(Span::styled(
                    verdict_label(e.verdict),
                    verdict_style(e.verdict),
                )),
                Cell::from(Span::styled(
                    eta_text(w.mid, w.low, w.high),
                    fg(Color::Cyan),
                )),
                Cell::from(eta_text(r.mid, r.low, r.high)),
                Cell::from(Span::styled(eta_text(d.mid, d.low, d.high), bold())),
                Cell::from(e.jobs.len().to_string()),
                Cell::from(Span::styled(e.ahead.to_string(), dim())),
            ])
        })
        .collect();
    let empty = rows.is_empty();
    let table = Table::new(
        rows,
        [
            Constraint::Length(16),
            Constraint::Length(12),
            Constraint::Length(16),
            Constraint::Length(16),
            Constraint::Length(16),
            Constraint::Length(5),
            Constraint::Length(6),
        ],
    )
    .header(header)
    .row_highlight_style(selected())
    .block(
        Block::bordered()
            .title(if empty {
                " If you pushed now · no repo has jobs to go by yet ".to_string()
            } else {
                " If you pushed now ".to_string()
            })
            .border_style(dim()),
    );
    let mut state = TableState::default().with_selected(Some(app.selected));
    f.render_stateful_widget(table, top, &mut state);

    let [left, right] = if bottom.width >= 110 {
        Layout::horizontal([Constraint::Percentage(62), Constraint::Percentage(38)]).areas(bottom)
    } else {
        Layout::vertical([Constraint::Percentage(55), Constraint::Percentage(45)]).areas(bottom)
    };
    if let Some(e) = etas.get(app.selected) {
        push_plan(f, e, left);
    } else {
        f.render_widget(Block::bordered().border_style(dim()), left);
    }
    freeing(f, app, m, right);
}

/// The selected repo's push, job by job, on a timeline from now: waiting, then running.
fn push_plan(f: &mut Frame, e: &Eta, area: Rect) {
    let w = area.width.saturating_sub(2) as usize;
    let now = e.now as f64;
    let end = e.done.high.max(now + 60e3);
    let name_w = (w / 3).clamp(8, 26);
    let bar_w = w.saturating_sub(name_w + 23).max(10);
    let col = |t: f64| {
        (((t - now) / (end - now)) * bar_w as f64)
            .round()
            .clamp(0.0, bar_w as f64) as usize
    };
    let mut lines = vec![
        Line::from(Span::raw(e.summary())),
        Line::default(),
        Line::from(vec![
            Span::styled(fit("", name_w), dim()),
            Span::styled(
                format!(
                    " now{:>width$}",
                    format!("+{}", approx(Some(end - now))),
                    width = bar_w.saturating_sub(3)
                ),
                dim(),
            ),
        ]),
    ];
    for j in &e.jobs {
        let (s, x) = (
            col(j.starts.mid),
            col(j.ends.mid).max(col(j.starts.mid) + 1).min(bar_w),
        );
        let hi = col(j.ends.high).max(x).min(bar_w);
        let wait = "·".repeat(s);
        let run = "▰".repeat(x.saturating_sub(s));
        let slow = "▱".repeat(hi.saturating_sub(x));
        let rest = " ".repeat(bar_w.saturating_sub(hi));
        let d = j.ends.from_now(e.now);
        lines.push(Line::from(vec![
            Span::raw(fit(&j.name, name_w)),
            Span::raw(" "),
            Span::styled(wait, fg(Color::Cyan)),
            Span::styled(run, fg(Color::Yellow)),
            Span::styled(slow, dim()),
            Span::raw(rest),
            Span::styled(format!(" done {}", eta_text(d.mid, d.low, d.high)), dim()),
        ]));
    }
    lines.push(Line::default());
    let runs: Vec<String> = e
        .from_runs
        .iter()
        .map(|(wf, id, branch)| format!("{wf} #{id} on {branch}"))
        .collect();
    lines.push(Line::from(vec![
        Span::styled("· waiting  ", fg(Color::Cyan)),
        Span::styled("▰ typical run  ", fg(Color::Yellow)),
        Span::styled("▱ if slow", dim()),
    ]));
    lines.push(Line::from(Span::styled(
        format!("Job list from the {} run {}", e.event, runs.join(", ")),
        dim(),
    )));
    f.render_widget(
        Paragraph::new(lines).wrap(Wrap { trim: false }).block(
            Block::bordered()
                .title(format!(" Push to {} ", e.repo))
                .border_style(dim()),
        ),
        area,
    );
}

/// Every busy bay and when it should free up, soonest first.
fn freeing(f: &mut Frame, app: &App, m: &model::Model, area: Rect) {
    let mut busy: Vec<(f64, String, &Bay)> = vec![];
    for t in &m.targets {
        for n in &t.nodes {
            for (i, b) in n.bays.iter().enumerate() {
                if !b.idle() {
                    let at = model::bay_free_at(b, app.now, &m.times, 0.5);
                    busy.push((at, format!("{} bay {}", n.node.name, i + 1), b));
                }
            }
        }
    }
    busy.sort_by(|a, b| a.0.total_cmp(&b.0));
    let idle = m.total_slots.saturating_sub(busy.len());
    let w = area.width.saturating_sub(2) as usize;
    let mut lines: Vec<Line> = vec![];
    if idle > 0 {
        lines.push(Line::from(vec![
            Span::styled("○ ", fg(Color::Green)),
            Span::styled(
                format!("{idle} bay{} free now", if idle == 1 { "" } else { "s" }),
                fg(Color::Green),
            ),
        ]));
    }
    for (at, label, b) in &busy {
        let what = match &b.job {
            Some(j) => format!("{} · {}", j.repo, j.job.name),
            None => b.repo.clone().unwrap_or_else(|| "starting".into()),
        };
        let left = approx(Some(at - app.now as f64)).replace("under a minute", "<1m");
        lines.push(Line::from(vec![
            Span::styled("● ", kind_style(Kind::Running)),
            Span::styled(fit(label, 16), bold()),
            Span::styled(format!(" in ~{left:<6}"), fg(Color::Cyan)),
            Span::styled(fit(&what, w.saturating_sub(30).max(6)), dim()),
        ]));
    }
    if lines.is_empty() {
        lines.push(Line::from(Span::styled("No bays seen yet.", dim())));
    }
    f.render_widget(
        Paragraph::new(lines).block(
            Block::bordered()
                .title(" Bays freeing up ")
                .border_style(dim()),
        ),
        area,
    );
}

// ---------- Popups ----------

fn centered(area: Rect, w: u16, h: u16) -> Rect {
    let w = w.min(area.width.saturating_sub(2));
    let h = h.min(area.height.saturating_sub(2));
    Rect {
        x: area.x + (area.width - w) / 2,
        y: area.y + (area.height - h) / 2,
        width: w,
        height: h,
    }
}

fn popup(f: &mut Frame, app: &mut App, area: Rect) {
    match &mut app.popup {
        Popup::None => {}
        Popup::Details(j) => {
            let mut lines = vec![
                Line::from(vec![
                    Span::styled(
                        format!("{} {}  ", kind_symbol(j.kind), j.kind.label()),
                        kind_style(j.kind),
                    ),
                    Span::styled(format!("{} · {}", j.repo_full, j.job.name), bold()),
                ]),
                Line::from(Span::styled(j.job.title.clone(), Style::default())),
                Line::from(Span::styled(
                    format!(
                        "{} · {} · {} · attempt {}{}",
                        j.job.workflow,
                        branch_or_pr(j),
                        j.job.event,
                        j.job.attempt,
                        by(&j.job)
                    ),
                    dim(),
                )),
                Line::from(Span::styled(
                    format!(
                        "waited {} · ran {} · runner {}",
                        dur(j.wait_ms().map(|d| d as f64)),
                        if j.kind == Kind::Running {
                            clock(j.job.started_at.map_or(0.0, |s| (app.now - s) as f64))
                        } else {
                            dur(j.run_ms().map(|d| d as f64))
                        },
                        j.job.runner.as_deref().unwrap_or("—")
                    ),
                    dim(),
                )),
                Line::default(),
            ];
            for s in &j.job.steps {
                let (sym, style) = match (s.status.as_str(), s.conclusion.as_deref()) {
                    ("in_progress", _) => ("●", kind_style(Kind::Running)),
                    (_, Some("success")) => ("✓", kind_style(Kind::Success)),
                    (_, Some("failure")) => ("✗", kind_style(Kind::Failure)),
                    (_, Some("skipped")) => ("–", dim()),
                    _ => ("·", dim()),
                };
                lines.push(Line::from(vec![
                    Span::styled(format!(" {sym} "), style),
                    Span::raw(fit(&s.name, 40)),
                    Span::styled(
                        format!(
                            " {:>8}",
                            s.ms.map_or(String::new(), |m| dur(Some(m as f64)))
                        ),
                        dim(),
                    ),
                ]));
            }
            if j.job.steps.is_empty() {
                lines.push(Line::from(Span::styled(" No steps yet.", dim())));
            }
            lines.push(Line::default());
            lines.push(Line::from(Span::styled(j.job.url.clone(), fg(Color::Blue))));
            let r = centered(area, 72, lines.len() as u16 + 2);
            f.render_widget(Clear, r);
            f.render_widget(
                Paragraph::new(lines)
                    .wrap(Wrap { trim: false })
                    .block(Block::bordered().title(" Job ")),
                r,
            );
        }
        Popup::Log {
            title,
            text,
            scroll,
        } => {
            // The whole screen but the key line: logs are wide.
            let r = Rect {
                height: area.height.saturating_sub(1),
                ..area
            };
            let visible = r.height.saturating_sub(2) as usize;
            let body = match &*text.lock().unwrap_or_else(|e| e.into_inner()) {
                None => {
                    *scroll = 0;
                    vec![Line::from(Span::styled("Loading…", dim()))]
                }
                Some(Err(e)) => {
                    *scroll = 0;
                    vec![Line::from(Span::styled(e.clone(), fg(Color::Red)))]
                }
                Some(Ok(t)) => {
                    let total = t.lines().count();
                    let max = (total.min(u16::MAX as usize) as u16).saturating_sub(visible as u16);
                    *scroll = (*scroll).min(max);
                    t.lines()
                        .skip(*scroll as usize)
                        .take(visible.max(1))
                        .map(|l| {
                            let style = if l.starts_with("##[error]") {
                                fg(Color::Red)
                            } else if l.starts_with("##[group]") || l.starts_with("[command]") {
                                fg(Color::Cyan)
                            } else if l.starts_with("##[") {
                                dim()
                            } else {
                                Style::default()
                            };
                            Line::from(Span::styled(l.to_string(), style))
                        })
                        .collect()
                }
            };
            f.render_widget(Clear, r);
            f.render_widget(
                Paragraph::new(body)
                    .block(Block::bordered().title(format!(" Log · {title} "))),
                r,
            );
        }
    }
}

/// Draw one frame off-screen and return it as plain text, for --print.
pub fn render_text(app: &mut App, w: u16, h: u16) -> String {
    let mut terminal =
        ratatui::Terminal::new(ratatui::backend::TestBackend::new(w, h)).expect("test backend");
    terminal.draw(|f| draw(f, app)).expect("draw");
    let buf = terminal.backend().buffer();
    let mut out = String::new();
    for y in 0..h {
        let mut line = String::new();
        for x in 0..w {
            line.push_str(buf[(x, y)].symbol());
        }
        out.push_str(line.trim_end());
        out.push('\n');
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::app::Source;

    #[test]
    fn demo_screens_render() {
        for tab in 0..4 {
            let mut app = App::new(Source::Demo, tab);
            let text = render_text(&mut app, 140, 40);
            assert!(text.contains("PITWALL"), "{text}");
            match tab {
                0 => {
                    assert!(
                        text.contains("garage-pi") && text.contains("attic-nuc"),
                        "{text}"
                    );
                    assert!(text.contains("Queue · 3"), "{text}");
                    assert!(text.contains("3/9"), "{text}");
                }
                1 => assert!(text.contains("webshop") && text.contains("Pass"), "{text}"),
                3 => {
                    assert!(text.contains("If you pushed now"), "{text}");
                    assert!(text.contains("A push to acme/"), "{text}");
                    assert!(text.contains("Bays freeing up"), "{text}");
                    assert!(text.contains("6 bays free now"), "{text}");
                }
                _ => assert!(
                    text.contains("Activity") && text.contains("pi-k3s-runner"),
                    "{text}"
                ),
            }
        }
    }

    #[test]
    fn small_terminals_dont_panic() {
        for (w, h) in [(20, 10), (40, 12), (80, 24)] {
            let mut app = App::new(Source::Demo, 3);
            render_text(&mut app, w, h);
            app.tab = 0;
            render_text(&mut app, w, h);
            app.popup = Popup::Details(Box::new(app.rows()[0].clone()));
            render_text(&mut app, w, h);
        }
    }

    #[test]
    fn footer_mentions_a_newer_release() {
        let mut app = App::new(Source::Demo, 0);
        assert!(!render_text(&mut app, 140, 40).contains("pitwall update"));
        *app.update.lock().unwrap() = Some("9.9.9".into());
        assert!(render_text(&mut app, 140, 40).contains("9.9.9 is out: pitwall update"));
    }

    #[test]
    fn fits() {
        assert_eq!(fit("abcdef", 4), "abc…");
        assert_eq!(fit("ab", 4), "ab  ");
        assert_eq!(bar(0.5, 4), "▰▰▱▱");
    }
}
