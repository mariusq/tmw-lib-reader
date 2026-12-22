//! Commands for AI help in the reader: sentences, questions about them, recaps and quizzes. Text is
//! sent only on a click. The phone uses the same functions through `phone_ai`.

use std::{
    path::Path,
    sync::{
        atomic::{AtomicBool, Ordering},
        Arc, Mutex,
    },
    time::Instant,
};

use serde::{Deserialize, Serialize};
use tauri::{ipc::Channel, Manager, State};

use crate::{
    ai_commands::{blocking, book_source, log_failure},
    ai_work_dir,
    db::Database,
    services::{
        ai::{self, Tokens, Tool},
        ai_progress::Progress,
        ai_quiz::{self, Chapter, Quiz},
        ai_recap::{self, Place, Recap},
        ai_report::CatalogContext,
        ai_sentence::{self, Analysis, Options, Passage, Question, Source, Turn},
        book_text,
    },
};

/// Separate from `AiJobs`, so reading goes on while a long report or scan runs.
/// One at a time: a new sentence replaces the one before it.
#[derive(Default)]
pub struct SentenceJob(Mutex<Option<Arc<AtomicBool>>>);

impl SentenceJob {
    fn replace(&self, next: Option<Arc<AtomicBool>>) {
        let mut current = self.0.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
        if let Some(previous) = std::mem::replace(&mut *current, next) {
            previous.store(true, Ordering::Relaxed);
        }
    }
}

/// A recap takes longer, so sentences can be looked at meanwhile.
#[derive(Default)]
pub struct RecapJob(SentenceJob);

#[derive(Default)]
pub struct QuizJob(SentenceJob);

#[derive(Debug, Serialize)]
pub struct Explained<T> {
    pub(crate) analysis: T,
    model: Option<String>,
    tokens: Option<Tokens>,
}

#[cfg(test)]
impl<T> Explained<T> {
    pub(crate) fn new(analysis: T) -> Self {
        Self { analysis, model: None, tokens: None }
    }
}

fn options(database: &Database, tool: Tool) -> Options {
    Options::load(tool, |key| database.setting(key).ok().flatten())
}

#[tauri::command]
pub fn reader_ai_options(database: State<'_, Database>, tool: String) -> Result<Options, String> {
    Ok(options(&database, Tool::parse(&tool)?))
}

/// The tool and options chosen for the reader, and what the catalog knows about the book.
fn prepare(database: &Database, book_id: i64) -> Result<(Tool, Options, CatalogContext), String> {
    let tool = match database.setting("ai_reader_tool").map_err(|error| error.to_string())? {
        Some(id) => Tool::parse(&id)?,
        None => ai::first_installed().ok_or("No AI tool was found. Set one up in the library under Settings → AI.")?,
    };
    let catalog = database
        .ai_catalog_context(book_id)
        .map_err(|_| "This book is no longer in the catalog.")?;
    Ok((tool, options(database, tool), catalog))
}

/// What `explain` and the others below work with.
pub(crate) struct Work<'a> {
    pub(crate) app: &'a tauri::AppHandle,
    pub(crate) book_id: i64,
    pub(crate) cancel: &'a AtomicBool,
    pub(crate) progress: Arc<Progress>,
}

fn streaming(on_text: Channel<Option<String>>) -> Arc<Progress> {
    Arc::new(Progress::with_listener(move |piece| {
        let _ = on_text.send(piece.map(str::to_owned));
    }))
}

fn finish<T>(
    result: Result<(T, ai::Reply), String>,
    (book_id, action): (i64, &str),
    (tool, options): (Tool, &Options),
    started: Instant,
) -> Result<Explained<T>, String> {
    match result {
        Ok((analysis, reply)) => Ok(Explained { analysis, model: reply.model, tokens: reply.tokens }),
        Err(message) => {
            log_failure(book_id, action, [tool.id(), &options.model, &options.effort], started, &message);
            Err(message)
        }
    }
}

/// Names from the book's reports that occur in the passage, without their spoilers.
fn known_names(database: &Database, book_id: i64, passage: &Passage) -> Vec<String> {
    let text = [passage.before.join("\n"), passage.sentence.clone(), passage.after.join("\n")].join("\n");
    let reports = database.ai_reports(book_id).unwrap_or_default();
    let Some(report) = reports.into_iter().find(|report| !report.report.names.is_empty()) else {
        return Vec::new();
    };
    report
        .report
        .names
        .into_iter()
        // The report writes "family given", while a story mostly uses one of the two.
        .filter(|name| name.name.split_whitespace().any(|part| text.contains(part)))
        .take(15)
        .map(|name| format!("{} ({}): {}", name.name, name.reading, name.role))
        .collect()
}

#[tauri::command]
pub async fn analyze_sentence(
    app: tauri::AppHandle,
    book_id: i64,
    word: String,
    passage: Passage,
    on_text: Channel<Option<String>>,
) -> Result<Explained<Analysis>, String> {
    // Taken before the work starts, so that a cancel right after the click counts.
    let cancel = Arc::new(AtomicBool::new(false));
    app.state::<SentenceJob>().replace(Some(cancel.clone()));
    blocking(move || {
        explain(&Work { app: &app, book_id, cancel: &cancel, progress: streaming(on_text) }, word, passage)
    })
    .await
}

pub(crate) fn explain(work: &Work, word: String, passage: Passage) -> Result<Explained<Analysis>, String> {
    about_sentence(work, "sentence", word, passage, |tool, options, source, work_dir| {
        ai_sentence::analyze(tool, options, source, work.cancel, &work.progress, work_dir)
    })
}

fn about_sentence<T>(
    work: &Work,
    action: &str,
    word: String,
    passage: Passage,
    ask: impl FnOnce(Tool, &Options, &Source, &Path) -> Result<(T, ai::Reply), String>,
) -> Result<Explained<T>, String> {
    let started = Instant::now();
    let work_dir = ai_work_dir(work.app)?;
    let database = work.app.state::<Database>();
    let (tool, options, catalog) = prepare(&database, work.book_id)?;
    let passage = passage.limited(&options)?;
    let names = known_names(&database, work.book_id, &passage);
    let word: String = word.chars().take(100).collect();
    let source = Source {
        title: &catalog.current.title,
        author: &catalog.current.author,
        names: &names,
        word: &word,
        passage: &passage,
    };
    finish(ask(tool, &options, &source, &work_dir), (work.book_id, action), (tool, &options), started)
}

/// What was explained before, and the new question about it.
#[derive(Deserialize)]
pub struct Asked {
    explained: String,
    turns: Vec<Turn>,
    question: String,
}

#[tauri::command]
pub async fn ask_about_sentence(
    app: tauri::AppHandle,
    book_id: i64,
    word: String,
    passage: Passage,
    asked: Asked,
    on_text: Channel<Option<String>>,
) -> Result<Explained<String>, String> {
    let cancel = Arc::new(AtomicBool::new(false));
    app.state::<SentenceJob>().replace(Some(cancel.clone()));
    blocking(move || {
        reply_to(&Work { app: &app, book_id, cancel: &cancel, progress: streaming(on_text) }, word, passage, &asked)
    })
    .await
}

pub(crate) fn reply_to(work: &Work, word: String, passage: Passage, asked: &Asked) -> Result<Explained<String>, String> {
    let question = Question { explained: &asked.explained, turns: &asked.turns, question: &asked.question };
    about_sentence(work, "question", word, passage, |tool, options, source, work_dir| {
        ai_sentence::answer(tool, options, source, &question, work.cancel, &work.progress, work_dir)
    })
}

/// Retells the story up to the current page. The book is only read.
#[tauri::command]
pub async fn story_so_far(
    app: tauri::AppHandle,
    book_id: i64,
    place: Place,
    on_text: Channel<Option<String>>,
) -> Result<Explained<Recap>, String> {
    let cancel = Arc::new(AtomicBool::new(false));
    app.state::<RecapJob>().0.replace(Some(cancel.clone()));
    blocking(move || {
        retell(&Work { app: &app, book_id, cancel: &cancel, progress: streaming(on_text) }, &place, |_| Ok(()))
    })
    .await
}

/// `check` can refuse the file before anything is read from it.
pub(crate) fn retell(work: &Work, place: &Place, check: impl FnOnce(&Path) -> Result<(), String>) -> Result<Explained<Recap>, String> {
    let started = Instant::now();
    let work_dir = ai_work_dir(work.app)?;
    let database = work.app.state::<Database>();
    let (tool, options, catalog) = prepare(&database, work.book_id)?;
    let (path, _, _) = book_source(&database, work.book_id)?;
    check(Path::new(&path))?;
    let text = ai_recap::text_so_far(&book_text::extract(Path::new(&path))?, place)?;
    let book = &catalog.current;
    let result = ai_recap::retell(tool, &options, &book.title, &book.author, &text, work.cancel, &work.progress, &work_dir);
    finish(result, (work.book_id, "recap"), (tool, &options), started)
}

#[tauri::command]
pub fn cancel_story_so_far(job: State<'_, RecapJob>) {
    job.0.replace(None);
}

/// Asks about a chapter. The reader collects its text, because the table of contents decides
/// where a chapter starts and ends.
#[tauri::command]
pub async fn quiz_chapter(
    app: tauri::AppHandle,
    book_id: i64,
    chapter: Chapter,
    on_text: Channel<Option<String>>,
) -> Result<Explained<Quiz>, String> {
    let cancel = Arc::new(AtomicBool::new(false));
    app.state::<QuizJob>().0.replace(Some(cancel.clone()));
    blocking(move || quiz(&Work { app: &app, book_id, cancel: &cancel, progress: streaming(on_text) }, &chapter)).await
}

pub(crate) fn quiz(work: &Work, chapter: &Chapter) -> Result<Explained<Quiz>, String> {
    let started = Instant::now();
    let work_dir = ai_work_dir(work.app)?;
    let database = work.app.state::<Database>();
    let (tool, options, catalog) = prepare(&database, work.book_id)?;
    let book = &catalog.current;
    let result = ai_quiz::write(tool, &options, &book.title, &book.author, chapter, work.cancel, &work.progress, &work_dir);
    finish(result, (work.book_id, "quiz"), (tool, &options), started)
}

#[tauri::command]
pub fn cancel_chapter_quiz(job: State<'_, QuizJob>) {
    job.0.replace(None);
}

#[tauri::command]
pub fn cancel_sentence_analysis(job: State<'_, SentenceJob>) {
    job.replace(None);
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_new_sentence_replaces_the_one_before() {
        let job = SentenceJob::default();
        let (first, second) = (Arc::new(AtomicBool::new(false)), Arc::new(AtomicBool::new(false)));
        job.replace(Some(first.clone()));
        job.replace(Some(second.clone()));
        assert!(first.load(Ordering::Relaxed) && !second.load(Ordering::Relaxed));
        job.replace(None);
        assert!(second.load(Ordering::Relaxed));
    }
}
