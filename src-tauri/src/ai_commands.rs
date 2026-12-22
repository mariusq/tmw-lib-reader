//! Commands for AI book reports. Each one that sends a book runs only on a click.

use std::{
    cell::Cell,
    path::{Path, PathBuf},
    sync::{
        atomic::{AtomicBool, Ordering},
        Arc, Mutex,
    },
    time::Instant,
};

use serde::Serialize;
use tauri::{Manager, State};
use tmw_japanese_core::dictionary_storage::Storage;

use crate::{
    ai_scan::Scan,
    ai_work_dir,
    db::{
        ai_reports::{NewReport, StoredReport},
        Database,
    },
    services::{
        ai::{self, Tokens, Tool, ToolStatus, CANCELLED},
        ai_progress::{Progress, Snapshot},
        ai_report::{self, Choice, Kind, Language, Source},
        book_text, logging,
    },
};

/// One AI job at a time keeps plan usage predictable. Only a scan runs several books at once.
#[derive(Default)]
pub struct AiJobs(Mutex<JobState>);

#[derive(Default)]
pub(crate) struct JobState {
    /// In the order they started.
    pub(crate) running: Vec<(Job, Arc<AtomicBool>, Arc<Progress>)>,
    failed: Option<Failure>,
    /// A scan of several books; it stays here after it ended, to show its results.
    pub(crate) scan: Option<Scan>,
    /// Tokens of the latest finished report, until its book has shown them once.
    used: Option<(i64, Tokens)>,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Job {
    pub(crate) book_id: i64,
    /// "quick" or "full".
    pub(crate) action: String,
    pub(crate) started_at: i64,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Failure {
    pub(crate) book_id: i64,
    pub(crate) message: String,
}

#[derive(Serialize)]
pub struct JobStatus {
    pub(crate) running: Option<Job>,
    pub(crate) progress: Option<Snapshot>,
    pub(crate) failed: Option<Failure>,
    used: Option<Tokens>,
}

impl AiJobs {
    pub(crate) fn state(&self) -> std::sync::MutexGuard<'_, JobState> {
        self.0.lock().unwrap_or_else(|poisoned| poisoned.into_inner())
    }

    fn take_used(&self, book_id: i64) -> Option<Tokens> {
        self.state().used.take_if(|(id, _)| *id == book_id).map(|(_, tokens)| tokens)
    }

    pub(crate) fn run<T>(
        &self,
        book_id: i64,
        action: &str,
        work: impl FnOnce(&AtomicBool, &Arc<Progress>) -> Result<T, String>,
    ) -> Result<T, String> {
        if self.state().scan.as_ref().is_some_and(|scan| scan.active) {
            return Err("An AI scan is running. Wait for it or stop it under Library → AI scan.".into());
        }
        self.run_job(book_id, action, false, work)
    }

    pub(crate) fn run_job<T>(
        &self,
        book_id: i64,
        action: &str,
        in_scan: bool,
        work: impl FnOnce(&AtomicBool, &Arc<Progress>) -> Result<T, String>,
    ) -> Result<T, String> {
        let cancel = Arc::new(AtomicBool::new(false));
        let progress = Arc::new(Progress::default());
        {
            let mut state = self.state();
            // The scan may have been stopped after it chose this book.
            if in_scan && state.scan.as_ref().is_some_and(|scan| scan.stopping) {
                return Err(CANCELLED.into());
            }
            if !in_scan && !state.running.is_empty() {
                return Err("Another AI request is still running. Wait for it or cancel it.".into());
            }
            let started_at = std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .map_or(0, |time| time.as_secs() as i64);
            let job = Job { book_id, action: action.into(), started_at };
            state.running.push((job, cancel.clone(), progress.clone()));
            state.failed = None;
        }
        // Even a panic must not leave the job marked as running.
        let result = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| work(&cancel, &progress)))
            .unwrap_or_else(|_| Err("The analysis stopped unexpectedly. Nothing was saved.".into()));
        let mut state = self.state();
        state.running.retain(|(_, other, _)| !Arc::ptr_eq(other, &cancel));
        if let Err(message) = &result {
            if message != CANCELLED {
                state.failed = Some(Failure { book_id, message: message.clone() });
            }
        }
        result
    }
}

/// What a tool printed could quote the book, so only our own wording is logged.
fn loggable(message: &str) -> &str {
    match message.split_once(" reported an error: ") {
        Some((tool, _)) => &message[..tool.len() + " reported an error".len()],
        None => message,
    }
}

pub(crate) fn log_failure(book_id: i64, action: &str, [tool, model, effort]: [&str; 3], started: Instant, message: &str) {
    if message == CANCELLED {
        return;
    }
    logging::event(
        "error",
        "ai_request_failed",
        &[
            ("book_id", book_id.to_string()),
            ("action", action.to_owned()),
            ("tool", tool.to_owned()),
            ("model", model.to_owned()),
            ("effort", effort.to_owned()),
            ("seconds", started.elapsed().as_secs().to_string()),
            ("message", loggable(message).to_owned()),
        ],
    );
}

#[tauri::command]
pub fn ai_job_status(jobs: State<'_, AiJobs>, book_id: i64) -> JobStatus {
    let used = jobs.take_used(book_id);
    JobStatus { used, ..jobs.status(book_id) }
}

impl AiJobs {
    /// Leaves the token count for the PC to show.
    pub(crate) fn status(&self, book_id: i64) -> JobStatus {
        let state = self.state();
        let running = state.running.iter().find(|(job, ..)| job.book_id == book_id).or(state.running.first());
        JobStatus {
            running: running.map(|(job, ..)| job.clone()),
            progress: running.map(|(_, _, progress)| progress.snapshot()),
            failed: state.failed.clone(),
            used: None,
        }
    }

    pub(crate) fn cancel_book(&self, book_id: i64) {
        for (_, cancel, _) in self.state().running.iter().filter(|(job, ..)| job.book_id == book_id) {
            cancel.store(true, Ordering::Relaxed);
        }
    }
}

#[tauri::command]
pub fn cancel_ai_job(jobs: State<'_, AiJobs>) {
    for (_, cancel, _) in &jobs.state().running {
        cancel.store(true, Ordering::Relaxed);
    }
}

pub(crate) async fn blocking<T: Send + 'static>(
    work: impl FnOnce() -> Result<T, String> + Send + 'static,
) -> Result<T, String> {
    tauri::async_runtime::spawn_blocking(work)
        .await
        .map_err(|error| error.to_string())?
}

pub(crate) fn book_source(database: &Database, book_id: i64) -> Result<(String, i64, i64), String> {
    database
        .ai_source(book_id)
        .map_err(|error| error.to_string())?
        .ok_or_else(|| "This book's file is not available.".into())
}

/// What to run, shared by a single report and a scan.
pub(crate) struct Request {
    pub(crate) kind: Kind,
    pub(crate) definitions: Language,
    pub(crate) tool: Tool,
    pub(crate) model: String,
    pub(crate) effort: String,
    pub(crate) work_dir: PathBuf,
}

pub(crate) struct Outcome {
    /// The saved report.
    pub(crate) result: Result<i64, String>,
    pub(crate) tokens: Option<Tokens>,
    /// The file itself could not be used, so nothing was sent.
    pub(crate) unreadable: bool,
}

pub(crate) fn analyze(app: &tauri::AppHandle, book_id: i64, request: &Request, cancel: &AtomicBool, progress: &Arc<Progress>) -> Outcome {
    progress.step("Opening the book");
    let database = app.state::<Database>();
    let opened = || -> Result<_, String> {
        let (path, size, modified) = book_source(&database, book_id)?;
        let path = Path::new(&path);
        let book = book_text::extract(path)?;
        let pages = if request.kind == Kind::Quick && book.is_manga() {
            book_text::first_pages(path, &book, ai_report::MANGA_PAGES)?
        } else {
            Vec::new()
        };
        Ok((book, pages, size, modified))
    };
    let (book, pages, source_size, source_modified) = match opened() {
        Ok(opened) => opened,
        Err(message) => return Outcome { result: Err(message), tokens: None, unreadable: true },
    };
    let choice = Choice {
        tool: request.tool,
        model: &request.model,
        effort: &request.effort,
        cancel,
        work_dir: &request.work_dir,
        progress: progress.clone(),
        used: Cell::default(),
    };
    let report = || -> Result<i64, String> {
        let catalog = database
            .ai_catalog_context(book_id)
            .map_err(|_| "This book is no longer in the catalog.")?;
        let genres = database.ai_genre_names().map_err(|error| error.to_string())?;
        let vocabulary = database.setting(ai_report::VOCABULARY_SETTING).map_err(|error| error.to_string())?;
        let source = Source {
            catalog: &catalog,
            book: &book,
            pages: &pages,
            genres: &genres,
            definitions: request.definitions,
            vocabulary: ai_report::vocabulary_limit(vocabulary),
        };
        let (mut report, used_model) = ai_report::analyze(request.kind, &source, &choice)?;
        // Without dictionaries, only the book's own furigana is checked.
        let dictionaries = app
            .path()
            .app_data_dir()
            .ok()
            .map(|folder| folder.join("yomitan-v1"))
            .filter(|folder| folder.exists())
            .and_then(|folder| Storage::open(&folder).ok());
        ai_report::check_readings(&mut report.words, &book, |word| {
            dictionaries
                .as_ref()
                .and_then(|storage| storage.query_batch(&[word.to_owned()]).ok())
                .unwrap_or_default()
                .into_iter()
                .filter(|entry| entry.term == word && !entry.reading.is_empty())
                .map(|entry| entry.reading)
                .collect()
        });
        if cancel.load(Ordering::Relaxed) {
            return Err(CANCELLED.into());
        }
        database
            .save_ai_report(&NewReport {
                book_id,
                kind: request.kind.id(),
                tool: request.tool.id(),
                model: used_model.as_deref().unwrap_or(&request.model),
                effort: &request.effort,
                source_size,
                source_modified,
                report: &report,
            })
            .map_err(|error| error.to_string())
    };
    Outcome { result: report(), tokens: choice.used.get(), unreadable: false }
}

#[tauri::command]
pub async fn analyze_book(
    app: tauri::AppHandle,
    book_id: i64,
    kind: String,
    language: String,
    tool: String,
    model: String,
    effort: String,
) -> Result<i64, String> {
    let request = Request {
        kind: Kind::parse(&kind)?,
        definitions: Language::parse(&language)?,
        tool: Tool::parse(&tool)?,
        model,
        effort,
        work_dir: ai_work_dir(&app)?,
    };
    blocking(move || {
        app.state::<AiJobs>().run(book_id, &kind, |cancel, progress| report(&app, book_id, &request, cancel, progress))
    })
    .await
}

fn report(app: &tauri::AppHandle, book_id: i64, request: &Request, cancel: &AtomicBool, progress: &Arc<Progress>) -> Result<i64, String> {
    let started = Instant::now();
    let outcome = analyze(app, book_id, request, cancel, progress);
    match &outcome.result {
        Ok(_) => app.state::<AiJobs>().state().used = outcome.tokens.map(|tokens| (book_id, tokens)),
        Err(message) => {
            log_failure(book_id, request.kind.id(), [request.tool.id(), &request.model, &request.effort], started, message);
        }
    }
    outcome.result
}

/// A report started from the phone, with the tool, model and effort chosen on this PC.
pub(crate) fn report_for_phone(app: &tauri::AppHandle, book_id: i64, kind: Kind, definitions: Language, started: impl FnOnce()) -> Result<i64, String> {
    app.state::<AiJobs>().run(book_id, kind.id(), |cancel, progress| {
        started();
        progress.step("Checking the AI tool on the PC");
        let database = app.state::<Database>();
        let saved = |key: &str| database.setting(key).ok().flatten().unwrap_or_default();
        let work_dir = ai_work_dir(app)?;
        let tools = ai::tools(&work_dir);
        let choice = saved_choice(&tools, saved)?;
        report(app, book_id, &Request { kind, definitions, tool: choice.0, model: choice.1, effort: choice.2, work_dir }, cancel, progress)
    })
}

/// The same rules as in the app's AI choice: what the account no longer offers falls back to the default.
fn saved_choice(tools: &[ToolStatus], saved: impl Fn(&str) -> String) -> Result<(Tool, String, String), String> {
    let chosen = saved("ai_tool");
    let tool = tools
        .iter()
        .find(|tool| tool.id == chosen)
        .or_else(|| tools.iter().find(|tool| tool.installed))
        .filter(|tool| tool.installed)
        .ok_or("The AI tool was not found on the PC. Set it up there under Settings → AI.")?;
    let model = Some(saved(&format!("ai_model_{}", tool.id)))
        .filter(|id| tool.models.iter().any(|model| model.id == *id))
        .unwrap_or_default();
    let effort = Some(saved(&format!("ai_effort_{}", tool.id)))
        .filter(|level| tool.models.iter().any(|item| item.id == model && item.efforts.contains(level)))
        .unwrap_or_default();
    Ok((Tool::parse(tool.id)?, model, effort))
}

/// Reads example sentences from the EPUB; sends nothing.
#[tauri::command]
pub async fn ai_word_sentences(app: tauri::AppHandle, book_id: i64, forms: Vec<String>) -> Result<Vec<String>, String> {
    blocking(move || {
        let (path, _, _) = book_source(&app.state::<Database>(), book_id)?;
        Ok(book_text::extract(Path::new(&path))?.sentences_with(&forms, 5))
    })
    .await
}

#[tauri::command]
pub fn list_ai_reports(database: State<'_, Database>, book_id: i64) -> Result<Vec<StoredReport>, String> {
    database.ai_reports(book_id).map_err(|error| error.to_string())
}

#[tauri::command]
pub fn move_ai_report_to_top(database: State<'_, Database>, report_id: i64) -> Result<(), String> {
    database.move_ai_report_to_top(report_id).map_err(|error| error.to_string())
}

/// Other books at the suggested place in the series, shown as a warning.
#[tauri::command]
pub async fn ai_volume_conflicts(app: tauri::AppHandle, book_id: i64, series: String, volume: String) -> Result<Vec<String>, String> {
    blocking(move || {
        app.state::<Database>()
            .books_at_volume(book_id, &series, &volume)
            .map_err(|error| error.to_string())
    })
    .await
}

#[tauri::command]
pub fn accept_ai_metadata(database: State<'_, Database>, report_id: i64, fields: Vec<String>) -> Result<(), String> {
    database.accept_ai_metadata(report_id, &fields)
}

#[tauri::command]
pub fn undo_ai_metadata(database: State<'_, Database>, book_id: i64) -> Result<(), String> {
    database.undo_ai_metadata(book_id).map_err(|error| error.to_string())
}

#[tauri::command]
pub fn delete_ai_report(database: State<'_, Database>, report_id: i64) -> Result<(), String> {
    database.delete_ai_report(report_id).map_err(|error| error.to_string())
}

#[tauri::command]
pub fn list_ai_genres(database: State<'_, Database>) -> Result<Vec<(i64, String)>, String> {
    database.ai_genres_in_use().map_err(|error| error.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn tool_output_stays_out_of_the_log() {
        assert_eq!(loggable("Claude reported an error: 古い灯台"), "Claude reported an error");
        assert_eq!(loggable("The AI's answer was incomplete."), "The AI's answer was incomplete.");
    }

    #[test]
    fn a_phone_report_uses_the_saved_choice_when_it_still_exists() {
        let status = |id, installed| ToolStatus {
            id,
            label: id,
            installed,
            models: vec![
                ai::Model { id: String::new(), label: "Default".into(), efforts: vec!["low".into()] },
                ai::Model { id: "big".into(), label: "Big".into(), efforts: vec!["high".into()] },
            ],
        };
        let tools = [status("claude", true), status("codex", true)];
        let choice = |tools: &[ToolStatus], model: &str, effort: &str| {
            let found = saved_choice(tools, |key| match key {
                "ai_tool" => "codex".into(),
                "ai_model_codex" => model.into(),
                "ai_effort_codex" => effort.into(),
                _ => String::new(),
            });
            found.map(|(tool, model, effort)| (tool.id(), model, effort))
        };
        assert_eq!(choice(&tools, "big", "high"), Ok(("codex", "big".into(), "high".into())));
        assert_eq!(choice(&tools, "gone", "high"), Ok(("codex", "".into(), "".into())));
        // Another tool is never used in place of the chosen one.
        assert!(choice(&[status("claude", true), status("codex", false)], "", "").is_err());
    }

    #[test]
    fn token_use_is_shown_once_and_only_for_its_book() {
        let jobs = AiJobs::default();
        let tokens = Tokens { total: 5, input: None, output: None };
        jobs.state().used = Some((1, tokens));
        assert_eq!(jobs.take_used(2), None);
        assert_eq!(jobs.take_used(1), Some(tokens));
        assert_eq!(jobs.take_used(1), None);
    }

    #[test]
    fn jobs_run_one_at_a_time_and_always_end() {
        let jobs = AiJobs::default();
        let result = jobs.run(1, "quick", |_, _| {
            assert!(jobs.run(2, "quick", |_, _| Ok(())).unwrap_err().contains("still running"));
            Err::<(), _>("broken".to_string())
        });
        assert!(result.is_err());
        assert_eq!(jobs.state().failed.as_ref().unwrap().message, "broken");
        assert!(jobs.run(1, "full", |_, _| -> Result<(), String> { panic!("bad book") }).is_err());
        assert!(jobs.state().running.is_empty());
        assert_eq!(jobs.run(1, "full", |_, _| Err::<(), _>(CANCELLED.into())), Err(CANCELLED.into()));
        assert!(jobs.state().failed.is_none());
    }
}
