//! What the terminal UI is showing and how keys change it. Data comes from the shared core:
//! the live poller's state, or the demo's.

use pitwall_core::model::{self, JobView, Model};
use pitwall_core::poller::{HistoryRecord, State};
use pitwall_core::{demo, gh, now_ms, ssh};
use ratatui::crossterm::event::{KeyCode, KeyEvent, KeyModifiers};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};

pub enum Source {
    Demo,
    Live {
        state: Arc<Mutex<State>>,
        refresh: Arc<AtomicBool>,
        history: Arc<Vec<HistoryRecord>>,
    },
}

pub const TABS: [&str; 3] = ["Overview", "Repos", "Activity"];

/// The window the metrics cover.
pub const WINDOW_MS: i64 = 6 * 3_600_000;

pub enum Popup {
    None,
    Details(Box<JobView>),
    /// A job's log: its title, and the text once loaded (or why it couldn't be).
    Log {
        title: String,
        text: Arc<Mutex<Option<Result<String, String>>>>,
        scroll: u16,
    },
}

pub struct App {
    pub source: Source,
    pub tab: usize,
    /// Selected row in the list the current tab shows.
    pub selected: usize,
    pub popup: Popup,
    pub demo_history: Vec<HistoryRecord>,
    pub now: i64,
    pub model: Option<Model>,
    pub state: State,
}

impl App {
    pub fn new(source: Source, tab: usize) -> App {
        let now = now_ms();
        let demo_history = match source {
            Source::Demo => demo::history(now),
            Source::Live { .. } => vec![],
        };
        App {
            source,
            tab,
            selected: 0,
            popup: Popup::None,
            demo_history,
            now,
            model: None,
            state: State::default(),
        }
    }

    pub fn demo(&self) -> bool {
        matches!(self.source, Source::Demo)
    }

    /// Take a fresh copy of the state and rebuild the model from it.
    pub fn refresh_model(&mut self) {
        self.now = now_ms();
        let (state, history) = match &self.source {
            Source::Demo => (demo::state(self.now), &self.demo_history),
            Source::Live { state, history, .. } => (state.lock().unwrap().clone(), &**history),
        };
        self.model = Some(model::build(&state, self.now, WINDOW_MS, history));
        self.state = state;
    }

    /// The jobs the current tab lists, in order, for selection.
    pub fn rows(&self) -> Vec<JobView> {
        let Some(m) = &self.model else { return vec![] };
        match self.tab {
            0 => {
                let bays = m
                    .targets
                    .iter()
                    .flat_map(|t| t.nodes.iter().flat_map(|n| &n.bays))
                    .filter_map(|b| b.job.clone());
                let queue = m
                    .targets
                    .iter()
                    .flat_map(|t| t.queue.iter().map(|q| q.job.clone()));
                bays.chain(queue).collect()
            }
            1 => m
                .active_repos
                .iter()
                .filter_map(|r| r.last.clone())
                .collect(),
            _ => m.recent.clone(),
        }
    }

    pub fn selected_job(&self) -> Option<JobView> {
        self.rows().into_iter().nth(self.selected)
    }

    /// Handle a key; true means quit.
    pub fn key(&mut self, k: KeyEvent) -> bool {
        if k.code == KeyCode::Char('c') && k.modifiers.contains(KeyModifiers::CONTROL) {
            return true;
        }
        if !matches!(self.popup, Popup::None) {
            match (&mut self.popup, k.code) {
                (_, KeyCode::Esc | KeyCode::Char('q') | KeyCode::Backspace) => {
                    self.popup = Popup::None
                }
                (Popup::Details(j), KeyCode::Char('l')) => {
                    let j = j.clone();
                    self.open_log(&j);
                }
                (Popup::Log { scroll, .. }, KeyCode::Down | KeyCode::Char('j')) => {
                    *scroll = scroll.saturating_add(1)
                }
                (Popup::Log { scroll, .. }, KeyCode::Up | KeyCode::Char('k')) => {
                    *scroll = scroll.saturating_sub(1)
                }
                (Popup::Log { scroll, .. }, KeyCode::PageDown | KeyCode::Char(' ')) => {
                    *scroll = scroll.saturating_add(20)
                }
                (Popup::Log { scroll, .. }, KeyCode::PageUp) => *scroll = scroll.saturating_sub(20),
                (Popup::Log { scroll, .. }, KeyCode::Char('g') | KeyCode::Home) => *scroll = 0,
                (Popup::Log { scroll, .. }, KeyCode::Char('G') | KeyCode::End) => {
                    *scroll = u16::MAX
                }
                _ => {}
            }
            return false;
        }
        let rows = self.rows().len();
        match k.code {
            KeyCode::Char('q') => return true,
            KeyCode::Char(c @ '1'..='3') => self.switch((c as u8 - b'1') as usize),
            KeyCode::Tab | KeyCode::Right => self.switch((self.tab + 1) % TABS.len()),
            KeyCode::BackTab | KeyCode::Left => {
                self.switch((self.tab + TABS.len() - 1) % TABS.len())
            }
            KeyCode::Down | KeyCode::Char('j') => {
                self.selected = (self.selected + 1).min(rows.saturating_sub(1))
            }
            KeyCode::Up | KeyCode::Char('k') => self.selected = self.selected.saturating_sub(1),
            KeyCode::Home | KeyCode::Char('g') => self.selected = 0,
            KeyCode::End | KeyCode::Char('G') => self.selected = rows.saturating_sub(1),
            KeyCode::Enter => {
                if let Some(j) = self.selected_job() {
                    self.popup = Popup::Details(Box::new(j));
                }
            }
            KeyCode::Char('l') => {
                if let Some(j) = self.selected_job() {
                    self.open_log(&j);
                }
            }
            KeyCode::Char('r') => {
                if let Source::Live { refresh, .. } = &self.source {
                    refresh.store(true, Ordering::Relaxed);
                }
            }
            _ => {}
        }
        false
    }

    fn switch(&mut self, tab: usize) {
        self.tab = tab;
        self.selected = 0;
    }

    /// Load a job's log on a background thread: GitHub's for finished jobs, the runner
    /// pod's over SSH for running ones.
    fn open_log(&mut self, j: &JobView) {
        let text = Arc::new(Mutex::new(None));
        self.popup = Popup::Log {
            title: format!("{} · {} · {}", j.repo, j.job.name, j.kind.label()),
            text: text.clone(),
            scroll: 0,
        };
        if self.demo() {
            *text.lock().unwrap() = Some(Ok(demo::log()));
            return;
        }
        let job = j.clone();
        let pod = (job.kind == model::Kind::Running)
            .then(|| {
                let runner = job.job.runner.as_deref()?;
                self.state.targets.iter().find_map(|t| {
                    let p = t.pods.iter().find(|p| p.name == runner)?;
                    let hosts = t.host.clone().map_or(t.hosts.clone(), |h| vec![h]);
                    Some((hosts, p.namespace.clone(), p.name.clone()))
                })
            })
            .flatten();
        std::thread::spawn(move || {
            let result = match pod {
                Some((hosts, ns, name)) => ssh::live_log(&hosts, &ns, &name),
                None => {
                    let (owner, repo) = job.repo_full.split_once('/').unwrap_or(("", ""));
                    gh::job_log(owner, repo, job.job.id)
                }
            };
            *text.lock().unwrap() = Some(result.map(|t| clean_log(&t)));
        });
    }
}

/// Drop color codes and GitHub's timestamp at the start of each line, so the log reads plainly.
pub fn clean_log(text: &str) -> String {
    let mut out = String::with_capacity(text.len());
    for line in text.lines() {
        let line = match line.split_once(' ') {
            Some((ts, rest)) if ts.len() >= 20 && ts.as_bytes()[4] == b'-' && ts.ends_with('Z') => {
                rest
            }
            _ => line,
        };
        let mut chars = line.chars().peekable();
        while let Some(c) = chars.next() {
            if c == '\u{1b}' {
                if chars.peek() == Some(&'[') {
                    chars.next();
                    for c in chars.by_ref() {
                        if c.is_ascii_alphabetic() {
                            break;
                        }
                    }
                }
                continue;
            }
            if c != '\r' {
                out.push(c);
            }
        }
        out.push('\n');
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn logs_read_plainly() {
        let raw = "2026-12-07T00:29:14.1234567Z \u{1b}[36;1mnpm test\u{1b}[0m\r\nplain line";
        assert_eq!(clean_log(raw), "npm test\nplain line\n");
    }

    #[test]
    fn keys_move_and_switch() {
        let mut app = App::new(Source::Demo, 0);
        app.refresh_model();
        assert_eq!(app.rows().len(), 6, "three running and three queued");
        app.key(KeyEvent::from(KeyCode::Down));
        assert_eq!(app.selected, 1);
        app.key(KeyEvent::from(KeyCode::Char('3')));
        assert_eq!((app.tab, app.selected), (2, 0));
        app.key(KeyEvent::from(KeyCode::Enter));
        assert!(matches!(app.popup, Popup::Details(_)));
        app.key(KeyEvent::from(KeyCode::Char('l')));
        assert!(matches!(app.popup, Popup::Log { .. }));
        app.key(KeyEvent::from(KeyCode::Esc));
        assert!(matches!(app.popup, Popup::None));
        assert!(app.key(KeyEvent::from(KeyCode::Char('q'))));
    }
}
