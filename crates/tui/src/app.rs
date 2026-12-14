//! What the terminal UI is showing and how keys change it. Data comes from the shared core:
//! the live poller's state, or the demo's.

use pitwall_core::eta::{self, Eta};
use pitwall_core::model::{self, JobView, Model};
use pitwall_core::poller::{HistoryRecord, State};
use pitwall_core::{demo, logs, now_ms};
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

pub const TABS: [&str; 4] = ["Overview", "Repos", "Activity", "Strategy"];

/// The Strategy tab: a push to each repo, predicted.
pub const STRATEGY: usize = 3;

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
    pub etas: Vec<Eta>,
    pub state: State,
    /// When the model was last built, so rapid keypresses don't rebuild it on every frame.
    last_build: i64,
    /// A newer release's version, once a background check finds one.
    pub update: Arc<Mutex<Option<String>>>,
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
            etas: vec![],
            state: State::default(),
            last_build: 0,
            update: Arc::default(),
        }
    }

    pub fn demo(&self) -> bool {
        matches!(self.source, Source::Demo)
    }

    /// Take a fresh copy of the state and rebuild the model from it (at most once per second).
    pub fn refresh_model(&mut self) {
        let now = now_ms();
        if self.model.is_some() && now.saturating_sub(self.last_build) < 1000 {
            return;
        }
        self.now = now;
        self.last_build = now;
        let (state, history) = match &self.source {
            Source::Demo => (demo::state(self.now), &self.demo_history),
            Source::Live { state, history, .. } => (
                state
                    .lock()
                    .unwrap_or_else(|e| e.into_inner())
                    .clone(),
                &**history,
            ),
        };
        let model = model::build(&state, self.now, WINDOW_MS, history);
        self.etas = model
            .active_repos
            .iter()
            .chain(&model.quiet_repos)
            .filter_map(|r| {
                let full = format!("{}/{}", r.owner, r.name);
                eta::estimate(&state, &model, self.now, &full, None).ok()
            })
            .collect();
        self.model = Some(model);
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

    /// A push to each repo with jobs, predicted: active repos first, like the Repos tab.
    pub fn etas(&self) -> &[Eta] {
        &self.etas
    }

    /// How many rows the current tab lets you move through.
    pub fn row_count(&self) -> usize {
        if self.tab == STRATEGY {
            return self.etas.len();
        }
        let Some(m) = &self.model else { return 0 };
        match self.tab {
            0 => {
                let bays = m
                    .targets
                    .iter()
                    .flat_map(|t| t.nodes.iter().flat_map(|n| &n.bays))
                    .filter(|b| b.job.is_some())
                    .count();
                let queue: usize = m.targets.iter().map(|t| t.queue.len()).sum();
                bays + queue
            }
            1 => m.active_repos.iter().filter(|r| r.last.is_some()).count(),
            _ => m.recent.len(),
        }
    }

    pub fn selected_job(&self) -> Option<JobView> {
        if self.tab == STRATEGY {
            return None;
        }
        let m = self.model.as_ref()?;
        match self.tab {
            0 => {
                let bays = m
                    .targets
                    .iter()
                    .flat_map(|t| t.nodes.iter().flat_map(|n| &n.bays))
                    .filter_map(|b| b.job.as_ref());
                let queue = m
                    .targets
                    .iter()
                    .flat_map(|t| t.queue.iter().map(|q| &q.job));
                bays.chain(queue).nth(self.selected).cloned()
            }
            1 => m
                .active_repos
                .iter()
                .filter_map(|r| r.last.as_ref())
                .nth(self.selected)
                .cloned(),
            _ => m.recent.get(self.selected).cloned(),
        }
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
        let rows = self.row_count();
        match k.code {
            KeyCode::Char('q') => return true,
            KeyCode::Char(c @ '1'..='4') => self.switch((c as u8 - b'1') as usize),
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
                self.last_build = 0;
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
        let state = self.state.clone();
        std::thread::spawn(move || {
            *text.lock().unwrap() = Some(logs::fetch(&state, &job));
        });
    }
}

#[cfg(test)]
mod tests {
    use super::*;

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

    #[test]
    fn strategy_tab_moves_through_repos() {
        let mut app = App::new(Source::Demo, 0);
        app.refresh_model();
        app.key(KeyEvent::from(KeyCode::Char('4')));
        assert_eq!(app.tab, STRATEGY);
        assert_eq!(app.row_count(), 3, "a push to each demo repo");
        app.key(KeyEvent::from(KeyCode::End));
        assert_eq!(app.selected, 2);
        app.key(KeyEvent::from(KeyCode::Enter));
        assert!(matches!(app.popup, Popup::None), "no job to open here");
    }
}
