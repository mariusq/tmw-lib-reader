//! A scan runs Quick reports on books without one, a few at the same time, and uses the
//! suggested details at once. It starts only after the user confirmed the overwrite.
//! Books that may belong together never run at the same time, because each one is told
//! the corrected details of the others.

use std::{
    collections::BTreeSet,
    panic::{catch_unwind, AssertUnwindSafe},
    sync::{atomic::Ordering, Condvar, Mutex, PoisonError},
    time::{Instant, SystemTime, UNIX_EPOCH},
};

use serde::Serialize;
use tauri::{Manager, State};

use crate::{
    ai_commands::{analyze, blocking, log_failure, AiJobs, Outcome, Request},
    ai_work_dir,
    db::{ai_reports::NextBook, Database},
    services::{
        ai::{self, Tokens, Tool, CANCELLED},
        ai_progress::Snapshot,
        ai_report::{Kind, Language},
    },
};

const MAX_BOOKS: usize = 1_000;
const MAX_AT_ONCE: usize = 5;
/// Several failures in a row mean the tool, the sign-in or the plan limit is the problem.
const MAX_FAILURES_IN_A_ROW: usize = 3;
const FIELDS: [&str; 4] = ["title", "creator", "seriesName", "volumeLabel"];

#[derive(Clone, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Scan {
    pub active: bool,
    target: usize,
    /// Books with a new report.
    done: usize,
    failed: usize,
    started_at: i64,
    ended_at: Option<i64>,
    pub(crate) stopping: bool,
    /// Why it ended early, when it was not the user.
    problem: Option<String>,
    tokens: Option<Tokens>,
    rows: Vec<Row>,
}

#[derive(Clone, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Row {
    book_id: i64,
    title: String,
    changes: Vec<Change>,
    /// The AI was unsure about the details.
    unsure: bool,
    error: Option<String>,
    undone: bool,
}

#[derive(Clone, Serialize, PartialEq, Debug)]
pub struct Change {
    field: &'static str,
    before: String,
    after: String,
}

#[derive(Serialize)]
pub struct ScanStatus {
    /// Books a scan could still take.
    remaining: Option<usize>,
    /// Books being analyzed now.
    current: Vec<Current>,
    scan: Option<Scan>,
}

#[derive(Serialize)]
pub struct Current {
    title: String,
    progress: Snapshot,
}

fn now() -> i64 {
    SystemTime::now().duration_since(UNIX_EPOCH).map_or(0, |time| time.as_secs() as i64)
}

/// Title, author, series and volume as the library shows them.
fn shown(database: &Database, book_id: i64) -> Option<[String; 4]> {
    let details = database.book_details(book_id).ok()??;
    Some([details.effective_title, details.effective_creator, details.effective_series, details.effective_volume])
}

/// Uses the suggested details of a new report and says what changed.
fn overwrite(database: &Database, book_id: i64, report_id: i64, keep_when_unsure: bool) -> Result<Row, String> {
    let report = database.ai_report(report_id).map_err(|error| error.to_string())?;
    let unsure = report
        .and_then(|report| report.report.metadata)
        .is_some_and(|metadata| metadata.confidence == "low");
    let before = shown(database, book_id).unwrap_or_default();
    if !(unsure && keep_when_unsure) {
        database.accept_ai_metadata(report_id, &FIELDS.map(String::from))?;
    }
    let after = shown(database, book_id).unwrap_or_default();
    let title = after[0].clone();
    let changes = FIELDS
        .into_iter()
        .zip(before.into_iter().zip(after))
        .filter(|(_, (before, after))| before != after)
        .map(|(field, (before, after))| Change { field, before, after })
        .collect();
    Ok(Row { book_id, title, changes, unsure, ..Default::default() })
}

/// What the workers of one scan share.
#[derive(Default)]
struct Shared {
    tried: BTreeSet<i64>,
    /// Books being analyzed now.
    running: Vec<i64>,
    failures_in_a_row: usize,
    problem: Option<String>,
}

/// Takes books until enough were sent, up to `at_once` at the same time. `work` analyzes one book.
fn scan_books(
    jobs: &AiJobs,
    database: &Database,
    at_once: usize,
    by_folder: bool,
    keep_when_unsure: bool,
    work: impl Fn(i64) -> Outcome + Sync,
) -> Result<(), String> {
    let shared = Mutex::new(Shared::default());
    let finished = Condvar::new();
    let lock = || shared.lock().unwrap_or_else(PoisonError::into_inner);

    // Waits while every book that could be next is related to one being analyzed.
    let take = || -> Option<i64> {
        let mut shared = lock();
        loop {
            let wanted = {
                let state = jobs.state();
                let scan = state.scan.as_ref().filter(|scan| !scan.stopping)?;
                scan.target.saturating_sub(scan.done + scan.failed)
            };
            if wanted == 0 {
                return None;
            }
            // Books running now may turn out to be damaged and need a replacement.
            let next = match wanted.saturating_sub(shared.running.len()) {
                0 => Ok(NextBook::Wait),
                window => database.next_unscanned(by_folder, &shared.tried, &shared.running, window),
            };
            match next {
                Ok(NextBook::Book(book_id)) => {
                    shared.tried.insert(book_id);
                    shared.running.push(book_id);
                    return Some(book_id);
                }
                Ok(NextBook::Wait) => {
                    shared = finished.wait(shared).unwrap_or_else(PoisonError::into_inner);
                }
                Ok(NextBook::None) => return None,
                Err(error) => {
                    shared.problem.get_or_insert(error.to_string());
                    return None;
                }
            }
        }
    };

    let analyze_one = |book_id: i64| {
        // Even a panic must release the book, or the other workers would wait for it forever.
        let (row, tokens, unreadable, cancelled, title) = catch_unwind(AssertUnwindSafe(|| {
            let outcome = work(book_id);
            let cancelled = outcome.result.as_ref().is_err_and(|message| message == CANCELLED);
            // Related books start after this, so they see the corrected details.
            let row = outcome.result.and_then(|report_id| overwrite(database, book_id, report_id, keep_when_unsure));
            let title = shown(database, book_id).map(|details| details[0].clone()).unwrap_or_default();
            (row, outcome.tokens, outcome.unreadable, cancelled, title)
        }))
        .unwrap_or_else(|_| (Err("The analysis stopped unexpectedly.".into()), None, false, false, String::new()));

        let mut shared = lock();
        shared.running.retain(|id| *id != book_id);
        if let Some(scan) = &mut jobs.state().scan {
            if let Some(tokens) = tokens {
                scan.tokens = Some(scan.tokens.map_or(tokens, |sum| sum.plus(tokens)));
            }
            match row {
                Ok(row) => {
                    scan.done += 1;
                    shared.failures_in_a_row = 0;
                    scan.rows.push(row);
                }
                Err(_) if cancelled => scan.stopping = true,
                Err(message) => {
                    // A damaged file cost nothing, so another book takes its place.
                    if !unreadable {
                        scan.failed += 1;
                        shared.failures_in_a_row += 1;
                    }
                    scan.rows.push(Row { book_id, title, error: Some(message.clone()), ..Default::default() });
                    if shared.failures_in_a_row >= MAX_FAILURES_IN_A_ROW {
                        // Books that are already being analyzed may still finish.
                        scan.stopping = true;
                        shared.problem.get_or_insert(message);
                    }
                }
            }
        }
        finished.notify_all();
    };

    std::thread::scope(|scope| {
        for _ in 0..at_once {
            scope.spawn(|| {
                while let Some(book_id) = take() {
                    analyze_one(book_id);
                }
            });
        }
    });
    let problem = lock().problem.take();
    problem.map_or(Ok(()), Err)
}

impl AiJobs {
    fn begin_scan(&self, count: usize) -> Result<(), String> {
        let mut state = self.state();
        if !state.running.is_empty() || state.scan.as_ref().is_some_and(|scan| scan.active) {
            return Err("Another AI request is still running. Wait for it or cancel it.".into());
        }
        state.scan = Some(Scan { active: true, target: count, started_at: now(), ..Default::default() });
        Ok(())
    }

    fn end_scan(&self, result: Result<(), String>) {
        if let Some(scan) = &mut self.state().scan {
            scan.active = false;
            scan.ended_at = Some(now());
            scan.problem = result.err();
        }
    }
}

#[tauri::command]
#[allow(clippy::too_many_arguments)]
pub async fn start_ai_scan(
    app: tauri::AppHandle,
    count: usize,
    at_once: usize,
    by_folder: bool,
    keep_when_unsure: bool,
    tool: String,
    model: String,
    effort: String,
) -> Result<(), String> {
    if !(1..=MAX_BOOKS).contains(&count) {
        return Err(format!("Choose between 1 and {MAX_BOOKS} books."));
    }
    if !(1..=MAX_AT_ONCE).contains(&at_once) {
        return Err(format!("Choose between 1 and {MAX_AT_ONCE} books at once."));
    }
    let request = Request {
        kind: Kind::Quick,
        definitions: Language::English,
        tool: Tool::parse(&tool)?,
        model,
        effort,
        work_dir: ai_work_dir(&app)?,
    };
    ai::check_installed(request.tool)?;
    app.state::<AiJobs>().begin_scan(count)?;
    // The scan goes on when the page is closed; its state is read with `ai_scan_status`.
    tauri::async_runtime::spawn_blocking(move || {
        let jobs = app.state::<AiJobs>();
        let database = app.state::<Database>();
        let scan = AssertUnwindSafe(|| {
            scan_books(&jobs, &database, at_once, by_folder, keep_when_unsure, |book_id| {
                let started = Instant::now();
                let (mut tokens, mut unreadable) = (None, false);
                let result = jobs.run_job(book_id, Kind::Quick.id(), true, |cancel, progress| {
                    let outcome = analyze(&app, book_id, &request, cancel, progress);
                    (tokens, unreadable) = (outcome.tokens, outcome.unreadable);
                    outcome.result
                });
                if let Err(message) = &result {
                    log_failure(book_id, "scan", [&tool, &request.model, &request.effort], started, message);
                }
                Outcome { result, tokens, unreadable }
            })
        });
        let result = catch_unwind(scan).unwrap_or_else(|_| Err("The scan stopped unexpectedly.".into()));
        jobs.end_scan(result);
    });
    Ok(())
}

/// `details` adds the count of books left and the result list.
#[tauri::command]
pub async fn ai_scan_status(app: tauri::AppHandle, details: bool) -> Result<ScanStatus, String> {
    blocking(move || {
        let database = app.state::<Database>();
        let (mut scan, current) = {
            let jobs = app.state::<AiJobs>();
            let state = jobs.state();
            let active = state.scan.as_ref().is_some_and(|scan| scan.active);
            let running = state.running.iter().filter(|_| active && details);
            let current: Vec<_> = running.map(|(job, _, progress)| (job.book_id, progress.snapshot())).collect();
            (state.scan.clone(), current)
        };
        if !details {
            if let Some(scan) = &mut scan {
                scan.rows.clear();
            }
            return Ok(ScanStatus { remaining: None, current: Vec::new(), scan });
        }
        Ok(ScanStatus {
            remaining: Some(database.unscanned_count().map_err(|error| error.to_string())?),
            current: current
                .into_iter()
                .map(|(book_id, progress)| Current {
                    title: shown(&database, book_id).map(|details| details[0].clone()).unwrap_or_default(),
                    progress,
                })
                .collect(),
            scan,
        })
    })
    .await
}

/// Ends the scan after the books being analyzed, or at once with `now`.
#[tauri::command]
pub fn stop_ai_scan(jobs: State<'_, AiJobs>, now: bool) {
    let mut state = jobs.state();
    let Some(scan) = state.scan.as_mut().filter(|scan| scan.active) else { return };
    scan.stopping = true;
    if now {
        for (_, cancel, _) in &state.running {
            cancel.store(true, Ordering::Relaxed);
        }
    }
}

fn undo(jobs: &AiJobs, database: &Database) -> Result<(), String> {
    let books: Vec<i64> = {
        let state = jobs.state();
        let Some(scan) = &state.scan else { return Ok(()) };
        if scan.active {
            return Err("The scan is still running.".into());
        }
        scan.rows.iter().filter(|row| !row.changes.is_empty() && !row.undone).map(|row| row.book_id).collect()
    };
    for book_id in books {
        database.undo_ai_metadata(book_id).map_err(|error| error.to_string())?;
        if let Some(scan) = &mut jobs.state().scan {
            scan.rows.iter_mut().filter(|row| row.book_id == book_id).for_each(|row| row.undone = true);
        }
    }
    Ok(())
}

/// Returns every book the last scan changed to its own data plus the user's corrections.
#[tauri::command]
pub async fn undo_ai_scan(app: tauri::AppHandle) -> Result<(), String> {
    blocking(move || undo(&app.state::<AiJobs>(), &app.state::<Database>())).await
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{
        db::ai_reports::NewReport,
        models::{
            book::{BookOverride, ExtractedBookMetadata, NewBook},
            library_root::NewLibraryRoot,
        },
        services::ai_report::{BookMetadata, Report},
    };

    fn report(title: &str, confidence: &str) -> Report {
        Report {
            difficulty: 5, difficulty_note: "".into(), genres: vec![], domains: vec![], words: vec![], names: vec![],
            characters: 1, distinct_words: 1, average_sentence: 1, left_out: 0,
            metadata: Some(BookMetadata { title: title.into(), author: "AI author".into(), confidence: confidence.into(), ..Default::default() }),
            definition_language: None, page_images: 0, format: Some("book".into()),
        }
    }

    #[test]
    fn a_scan_overwrites_details_and_can_be_undone() {
        let folder = tempfile::tempdir().unwrap();
        let db = Database::open(&folder.path().join("catalog.sqlite3")).unwrap();
        let root = db.add_library_root(NewLibraryRoot { path: "absent", display_name: "Books" }).unwrap();
        let books: Vec<i64> = (1..=6)
            .map(|number| {
                let path = format!("absent/{number}.epub");
                let id = db.add_book(NewBook { library_root_id: root.id, file_path: &path, parent_folder_path: "absent", file_name: "x.epub", file_size: 5, modified_time: 7 }).unwrap().id;
                db.save_extracted_metadata(id, &ExtractedBookMetadata { title: Some(format!("Old {number}")), creator: Some("Old author".into()), ..Default::default() }).unwrap();
                id
            })
            .collect();
        db.save_book_overrides(books[1], &BookOverride { creator: Some("Mine".into()), ..Default::default() }).unwrap();
        let save = |book_id: i64, confidence: &str| {
            db.save_ai_report(&NewReport { book_id, kind: "quick", tool: "claude", model: "", effort: "", source_size: 5, source_modified: 7, report: &report(&format!("New {book_id}"), confidence) }).unwrap()
        };
        // A book that already has a report is never taken.
        save(books[0], "high");
        assert_eq!(db.unscanned_count().unwrap(), 5);

        let jobs = AiJobs::default();
        let tokens = Some(Tokens { total: 10, input: None, output: None });
        jobs.begin_scan(3).unwrap();
        assert!(jobs.begin_scan(1).is_err());
        assert!(jobs.run(books[0], "quick", |_, _| Ok(())).unwrap_err().contains("AI scan"));
        let taken = Mutex::new(Vec::new());
        let result = scan_books(&jobs, &db, 1, true, true, |id| {
            taken.lock().unwrap().push(id);
            if id == books[2] {
                // Damaged: skipped, and replaced by the next book.
                return Outcome { result: Err("damaged".into()), tokens: None, unreadable: true };
            }
            Outcome { result: Ok(save(id, if id == books[3] { "low" } else { "high" })), tokens, unreadable: false }
        });
        jobs.end_scan(result);
        assert_eq!(*taken.lock().unwrap(), &books[1..=4]);
        let scan = jobs.state().scan.clone().unwrap();
        assert_eq!((scan.active, scan.done, scan.failed, scan.tokens.unwrap().total), (false, 3, 0, 30));
        // The user's own correction is kept, and so are details the AI was unsure about.
        assert_eq!(scan.rows[0].changes, [Change { field: "title", before: "Old 2".into(), after: format!("New {}", books[1]) }]);
        assert_eq!(scan.rows[1].error.as_deref(), Some("damaged"));
        assert!(scan.rows[2].unsure && scan.rows[2].changes.is_empty());
        assert_eq!(scan.rows[3].changes.len(), 2);

        undo(&jobs, &db).unwrap();
        assert_eq!(shown(&db, books[4]).unwrap()[..2], ["Old 5".to_string(), "Old author".into()]);
        assert_eq!(db.unscanned_count().unwrap(), 2);
    }

    #[test]
    fn a_scan_ends_on_request_and_after_repeated_failures() {
        let folder = tempfile::tempdir().unwrap();
        let db = Database::open(&folder.path().join("catalog.sqlite3")).unwrap();
        let root = db.add_library_root(NewLibraryRoot { path: "absent", display_name: "Books" }).unwrap();
        for number in 0..6 {
            db.add_book(NewBook { library_root_id: root.id, file_path: &format!("{number}"), parent_folder_path: "", file_name: "x.epub", file_size: 5, modified_time: 7 }).unwrap();
        }
        let failing = |message: &'static str| move |_| Outcome { result: Err(message.into()), tokens: None, unreadable: false };
        let jobs = AiJobs::default();
        jobs.begin_scan(6).unwrap();
        assert_eq!(scan_books(&jobs, &db, 1, false, false, failing("usage limit")), Err("usage limit".into()));
        assert_eq!(jobs.state().scan.as_ref().unwrap().failed, 3);
        jobs.end_scan(Ok(()));
        jobs.begin_scan(6).unwrap();
        assert_eq!(scan_books(&jobs, &db, 1, false, false, failing(CANCELLED)), Ok(()));
        assert!(jobs.state().scan.as_ref().unwrap().rows.is_empty());
        jobs.state().scan.as_mut().unwrap().stopping = true;
        assert_eq!(scan_books(&jobs, &db, 1, false, false, |_| panic!("must not start")), Ok(()));
    }

    /// Runs a scan with three workers and returns the most books that ran together, and
    /// whether two of `related` ever did.
    fn run_together(db: &Database, count: usize, related: &[i64], work: impl Fn(i64) -> Outcome + Sync) -> (usize, bool, AiJobs) {
        let jobs = AiJobs::default();
        jobs.begin_scan(count).unwrap();
        let running = Mutex::new((Vec::<i64>::new(), 0, false));
        let result = scan_books(&jobs, db, 3, true, false, |id| {
            {
                let mut running = running.lock().unwrap();
                running.0.push(id);
                running.1 = running.1.max(running.0.len());
                running.2 |= running.0.iter().filter(|id| related.contains(id)).count() > 1;
            }
            std::thread::sleep(std::time::Duration::from_millis(60));
            let outcome = work(id);
            running.lock().unwrap().0.retain(|other| *other != id);
            outcome
        });
        jobs.end_scan(result);
        let (_, most, clash) = running.into_inner().unwrap();
        (most, clash, jobs)
    }

    #[test]
    fn several_books_run_together_but_never_related_ones() {
        let folder = tempfile::tempdir().unwrap();
        let db = Database::open(&folder.path().join("catalog.sqlite3")).unwrap();
        let root = db.add_library_root(NewLibraryRoot { path: "absent", display_name: "Books" }).unwrap();
        // Every book has its own folder. The first three share an author.
        let books: Vec<i64> = (1..=8)
            .map(|number| {
                let (path, parent) = (format!("absent/{number}/a.epub"), format!("absent/{number}"));
                let id = db.add_book(NewBook { library_root_id: root.id, file_path: &path, parent_folder_path: &parent, file_name: "a.epub", file_size: 5, modified_time: 7 }).unwrap().id;
                let creator = if number <= 3 { "Same author".into() } else { format!("Author {number}") };
                db.save_extracted_metadata(id, &ExtractedBookMetadata { title: Some(format!("{number}")), creator: Some(creator), ..Default::default() }).unwrap();
                id
            })
            .collect();
        let work = |id: i64| {
            if id == books[4] {
                return Outcome { result: Err("damaged".into()), tokens: None, unreadable: true };
            }
            if id == books[5] {
                panic!("bad book");
            }
            let id = db.save_ai_report(&NewReport { book_id: id, kind: "quick", tool: "claude", model: "", effort: "", source_size: 5, source_modified: 7, report: &report("T", "high") }).unwrap();
            Outcome { result: Ok(id), tokens: Some(Tokens { total: 10, input: None, output: None }), unreadable: false }
        };
        let (most, clash, jobs) = run_together(&db, 6, &books[..3], work);
        assert_eq!((most, clash), (3, false));
        let scan = jobs.state().scan.clone().unwrap();
        // The damaged book was replaced; the last one was not needed.
        assert_eq!((scan.done, scan.failed, scan.tokens.unwrap().total, scan.problem), (5, 1, 50, None));
        let mut seen: Vec<i64> = scan.rows.iter().map(|row| row.book_id).collect();
        seen.sort_unstable();
        assert_eq!(seen, &books[..7]);
    }

    #[test]
    fn stopping_and_repeated_failures_end_every_worker() {
        let folder = tempfile::tempdir().unwrap();
        let db = Database::open(&folder.path().join("catalog.sqlite3")).unwrap();
        let root = db.add_library_root(NewLibraryRoot { path: "absent", display_name: "Books" }).unwrap();
        for number in 0..20 {
            db.add_book(NewBook { library_root_id: root.id, file_path: &format!("{number}/a"), parent_folder_path: &format!("{number}"), file_name: &format!("{number}.epub"), file_size: 5, modified_time: 7 }).unwrap();
        }
        let failing = |message: &'static str| move |_| Outcome { result: Err(message.into()), tokens: None, unreadable: false };
        let (_, _, jobs) = run_together(&db, 20, &[], failing("usage limit"));
        let scan = jobs.state().scan.clone().unwrap();
        assert_eq!(scan.problem.as_deref(), Some("usage limit"));
        // Two more were already on their way.
        assert!((3..=5).contains(&scan.failed), "{}", scan.failed);

        let (_, _, jobs) = run_together(&db, 20, &[], failing(CANCELLED));
        let scan = jobs.state().scan.clone().unwrap();
        assert_eq!((scan.rows.len(), scan.problem, scan.active), (0, None, false));

        // A book chosen just before "Stop now" is not sent any more.
        jobs.begin_scan(1).unwrap();
        jobs.state().scan.as_mut().unwrap().stopping = true;
        assert_eq!(jobs.run_job(1, "quick", true, |_, _| -> Result<(), String> { panic!("must not start") }), Err(CANCELLED.into()));
    }
}
