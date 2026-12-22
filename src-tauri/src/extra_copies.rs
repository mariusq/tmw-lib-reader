//! Finds extra copies among books the AI has analyzed, and moves them to the Recycle Bin.
//! Copies have the same title, author, series and volume in the library, and the numbers in
//! their reports must agree too. Finding them reads the catalog only, never the files.
//! Deleting starts only on the user's confirmed click.

use std::{
    collections::{BTreeMap, HashSet},
    fs,
    path::{Path, PathBuf},
    sync::{
        atomic::{AtomicBool, Ordering},
        Mutex, MutexGuard, PoisonError,
    },
    time::SystemTime,
};

use serde::Serialize;
use tauri::{Manager, State};
use unicode_normalization::UnicodeNormalization;

use crate::{
    ai_commands::blocking,
    db::{extra_copies::AnalyzedBook, Database},
    services::{logging, scanner::{modified_time, ScanController}},
};

/// Two editions differ a little in length. A larger difference means another book, a
/// sample or a wrong title.
const MIN_LENGTH_PERCENT: usize = 90;
/// Catalog rows are removed in groups, because each removal reads the whole search index.
const BATCH: usize = 40;
/// Windows cannot move files with longer paths to the Recycle Bin.
const MAX_PATH_CHARACTERS: usize = 259;

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Copy {
    book_id: i64,
    title: String,
    author: String,
    path: String,
    size: i64,
    /// Has reading data, tags or corrections, so it is never deleted.
    used: bool,
    #[serde(skip)]
    modified: i64,
    /// Length of the text; missing for manga.
    #[serde(skip)]
    characters: Option<usize>,
}

/// Copies of one book. `kept` holds the best one, and every other one the user has used.
#[derive(Debug, Clone, Serialize)]
pub struct Group {
    kept: Vec<Copy>,
    extra: Vec<Copy>,
}

#[derive(Default, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Status {
    /// "", "ready", "deleting" or "deleted".
    phase: &'static str,
    done: usize,
    total: usize,
    /// Books that have an up-to-date AI report.
    analyzed: usize,
    /// Books with extra copies.
    books: usize,
    extra: usize,
    bytes: i64,
    /// Same details, but the length differs or the AI was not sure; they are kept.
    doubtful: usize,
    deleted: usize,
    deleted_bytes: i64,
    failed: Vec<Failed>,
    problem: Option<String>,
}

#[derive(Clone, Serialize)]
pub struct Failed {
    path: String,
    message: String,
}

#[derive(Default)]
pub struct ExtraCopies {
    state: Mutex<(Status, Vec<Group>)>,
    cancel: AtomicBool,
}

impl ExtraCopies {
    fn state(&self) -> MutexGuard<'_, (Status, Vec<Group>)> {
        self.state.lock().unwrap_or_else(PoisonError::into_inner)
    }

    fn find(&self, database: &Database) -> Result<Status, String> {
        let books = database.analyzed_books().map_err(|error| error.to_string())?;
        let used = database.used_books().map_err(|error| error.to_string())?;
        let analyzed = books.len();
        let (groups, doubtful) = group(books, &used);
        let extra = || groups.iter().flat_map(|group| &group.extra);
        let status = Status {
            phase: "ready",
            analyzed,
            books: groups.len(),
            extra: extra().count(),
            bytes: extra().map(|copy| copy.size).sum(),
            doubtful,
            ..Default::default()
        };
        let mut state = self.state();
        if state.0.phase == "deleting" {
            return Err("Extra copies are being deleted.".into());
        }
        *state = (status.clone(), groups);
        Ok(status)
    }

    fn begin_delete(&self, count: usize) -> Result<(), String> {
        let mut state = self.state();
        if state.0.phase != "ready" || state.0.extra != count {
            return Err("The list has changed. Find duplicates again before deleting.".into());
        }
        state.0.phase = "deleting";
        state.0.total = count;
        self.cancel.store(false, Ordering::Relaxed);
        Ok(())
    }
}

/// Copies that are certain, and the number of books that only look like copies.
fn group(books: Vec<AnalyzedBook>, used: &HashSet<i64>) -> (Vec<Group>, usize) {
    let key = |text: &str| -> String { text.nfkc().flat_map(char::to_lowercase).filter(|c| !c.is_whitespace()).collect() };
    let mut same: BTreeMap<([String; 4], Option<String>), Vec<(AnalyzedBook, bool)>> = BTreeMap::new();
    for book in books {
        let details = [&book.title, &book.author, &book.series, &book.volume].map(|text| key(text));
        if details[0].is_empty() || details[1].is_empty() {
            continue;
        }
        // Manga has no text to compare, so the AI must be certain about what it read.
        let confidence = book.report.metadata.as_ref().map_or("", |metadata| metadata.confidence.as_str());
        let sure = confidence == "high" || (confidence == "medium" && book.report.page_images == 0);
        same.entry((details, book.report.format.clone())).or_default().push((book, sure));
    }
    let (mut groups, mut doubtful) = (Vec::new(), 0);
    for books in same.into_values().filter(|books| books.len() > 1) {
        let all = books.len();
        let mut copies: Vec<Copy> = books
            .into_iter()
            .filter(|(_, sure)| *sure)
            .map(|(book, _)| Copy {
                book_id: book.id, title: book.title, author: book.author, path: book.path, size: book.size,
                used: used.contains(&book.id), modified: book.modified,
                characters: (book.report.page_images == 0).then_some(book.report.characters),
            })
            .collect();
        // Used copies always stay. Otherwise the largest one has the best pictures.
        copies.sort_by_key(|copy| (!copy.used, std::cmp::Reverse(copy.size), copy.book_id));
        // Editions of clearly different length become groups of their own.
        let mut editions: Vec<Vec<Copy>> = Vec::new();
        for copy in copies {
            match editions.iter_mut().find(|edition| same_length(edition[0].characters, copy.characters)) {
                Some(edition) => edition.push(copy),
                None => editions.push(vec![copy]),
            }
        }
        doubtful += all - editions.iter().map(Vec::len).max().unwrap_or(1);
        for mut kept in editions {
            let extra = kept.split_off(kept.iter().filter(|copy| copy.used).count().max(1));
            if !extra.is_empty() {
                groups.push(Group { kept, extra });
            }
        }
    }
    (groups, doubtful)
}

fn same_length(left: Option<usize>, right: Option<usize>) -> bool {
    match (left, right) {
        (Some(left), Some(right)) => left.min(right) * 100 >= left.max(right) * MIN_LENGTH_PERCENT,
        (None, None) => true,
        _ => false,
    }
}

/// The file must still be the one that was analyzed.
fn unchanged(copy: &Copy) -> bool {
    fs::symlink_metadata(&copy.path).is_ok_and(|metadata| {
        metadata.is_file() && metadata.len() as i64 == copy.size && modified_time(&metadata) == Some(copy.modified)
    })
}

/// Everything is checked again right before a file goes, because time has passed.
fn check_file(extra: &Copy, kept: &Copy, roots: &[PathBuf]) -> Result<(), String> {
    let (path, kept_path) = (Path::new(&extra.path), Path::new(&kept.path));
    if extra.path.encode_utf16().count() >= MAX_PATH_CHARACTERS {
        return Err("The path is too long for the Recycle Bin.".into());
    }
    if !path.extension().is_some_and(|extension| extension.eq_ignore_ascii_case("epub")) {
        return Err("Not an EPUB file.".into());
    }
    if !unchanged(kept) {
        return Err("The copy to keep has changed or is missing.".into());
    }
    if !unchanged(extra) {
        return Err("The file has changed or is missing.".into());
    }
    let real = path.canonicalize().map_err(|error| error.to_string())?;
    if real == kept_path.canonicalize().map_err(|error| error.to_string())? {
        return Err("Both entries are the same file.".into());
    }
    if !roots.iter().any(|root| real.starts_with(root)) {
        return Err("The file is outside your library folders.".into());
    }
    Ok(())
}

fn delete(jobs: &ExtraCopies, database: &Database, scans: &ScanController, recycle: impl Fn(&Path) -> Result<(), String>) -> Result<(), String> {
    let pairs: Vec<(Copy, Copy)> = jobs.state().1.iter()
        .flat_map(|group| group.extra.iter().map(|extra| (extra.clone(), group.kept[0].clone())))
        .collect();
    let roots: Vec<PathBuf> = database.library_roots().map_err(|error| error.to_string())?.into_iter()
        .filter_map(|root| PathBuf::from(root.root.path).canonicalize().ok())
        .collect();
    for batch in pairs.chunks(BATCH) {
        if jobs.cancel.load(Ordering::Relaxed) {
            break;
        }
        scans.while_idle(|| {
            let used = database.used_books().map_err(|error| error.to_string())?;
            let mut gone = Vec::new();
            for (extra, kept) in batch {
                if jobs.cancel.load(Ordering::Relaxed) {
                    break;
                }
                let path = Path::new(&extra.path);
                let result = if used.contains(&extra.book_id) {
                    Err("You have started using this copy.".into())
                } else {
                    check_file(extra, kept, &roots).and_then(|()| recycle(path))
                };
                // Whatever was reported, the catalog follows what is on the disk.
                let removed = result.is_ok() && matches!(path.try_exists(), Ok(false));
                let mut state = jobs.state();
                state.0.done += 1;
                if removed {
                    state.0.deleted += 1;
                    state.0.deleted_bytes += extra.size;
                    gone.push(extra.book_id);
                } else {
                    let message = result.err().unwrap_or_else(|| "Windows did not remove the file.".into());
                    state.0.failed.push(Failed { path: extra.path.clone(), message });
                }
            }
            database.remove_books(&gone).map_err(|error| {
                format!("The files are in the Recycle Bin, but the library was not updated: {error}. Rescan the library.")
            })
        })?;
    }
    Ok(())
}

#[tauri::command]
pub async fn find_extra_copies(app: tauri::AppHandle) -> Result<Status, String> {
    blocking(move || app.state::<ExtraCopies>().find(&app.state::<Database>())).await
}

#[tauri::command]
pub fn extra_copies_status(jobs: State<'_, ExtraCopies>) -> Status {
    jobs.state().0.clone()
}

#[tauri::command]
pub fn list_extra_copies(jobs: State<'_, ExtraCopies>, offset: usize, limit: usize) -> Vec<Group> {
    jobs.state().1.iter().skip(offset).take(limit.min(200)).cloned().collect()
}

#[tauri::command]
pub fn cancel_extra_copies(jobs: State<'_, ExtraCopies>) {
    jobs.cancel.store(true, Ordering::Relaxed);
}

/// Deletes what the last check found. `count` is the number the user confirmed.
#[tauri::command]
pub fn delete_extra_copies(app: tauri::AppHandle, count: usize) -> Result<(), String> {
    app.state::<ExtraCopies>().begin_delete(count)?;
    tauri::async_runtime::spawn_blocking(move || {
        let jobs = app.state::<ExtraCopies>();
        let work = std::panic::AssertUnwindSafe(|| -> Result<(), String> {
            let database = app.state::<Database>();
            let stamp = SystemTime::now().duration_since(SystemTime::UNIX_EPOCH).map_or(0, |time| time.as_secs());
            let backups = app.path().app_data_dir().map_err(|error| error.to_string())?.join("backups");
            fs::create_dir_all(&backups).map_err(|error| error.to_string())?;
            database
                .backup_to(&backups.join(format!("before-deleting-copies-{stamp}.sqlite3")))
                .map_err(|error| format!("Nothing was deleted, because the library backup failed: {error}"))?;
            delete(&jobs, &database, &app.state::<ScanController>(), |path| trash::delete(path).map_err(|error| error.to_string()))
        });
        let result = std::panic::catch_unwind(work).unwrap_or_else(|_| Err("Deleting stopped unexpectedly.".into()));
        let mut state = jobs.state();
        state.0.phase = "deleted";
        state.0.problem = result.err();
        state.1.clear();
        logging::event("info", "extra_copies_deleted", &[("deleted", state.0.deleted.to_string()), ("kept", state.0.failed.len().to_string())]);
    });
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{
        db::ai_reports::NewReport,
        models::{book::NewBook, library_root::NewLibraryRoot},
        services::ai_report::{BookMetadata, Report},
    };

    struct Library {
        folder: tempfile::TempDir,
        db: Database,
        root: i64,
    }

    impl Library {
        fn new() -> Self {
            let folder = tempfile::tempdir().unwrap();
            let db = Database::open(&folder.path().join("catalog.sqlite3")).unwrap();
            let books = folder.path().join("books");
            fs::create_dir(&books).unwrap();
            let root = db.add_library_root(NewLibraryRoot { path: books.to_str().unwrap(), display_name: "Books" }).unwrap().id;
            Self { folder, db, root }
        }

        /// A made-up file; `size` stands for its pictures.
        fn add(&self, size: usize) -> i64 {
            let path = self.folder.path().join("books").join(format!("{}.epub", uuid::Uuid::new_v4()));
            fs::write(&path, vec![0; size]).unwrap();
            let modified = modified_time(&fs::metadata(&path).unwrap()).unwrap();
            self.db.add_book(NewBook { library_root_id: self.root, file_path: path.to_str().unwrap(), parent_folder_path: "", file_name: "book.epub", file_size: size as i64, modified_time: modified }).unwrap().id
        }

        fn analyze(&self, id: i64, title: &str, volume: &str, characters: usize, page_images: usize, confidence: &str) {
            let book = self.db.book_details(id).unwrap().unwrap().book;
            let report = Report {
                difficulty: 5, difficulty_note: "".into(), genres: vec![], domains: vec![], words: vec![], names: vec![],
                characters, distinct_words: 1, average_sentence: 1, left_out: 0,
                metadata: Some(BookMetadata { title: title.into(), author: "作者".into(), series: "灯台".into(), volume: volume.into(), confidence: confidence.into(), ..Default::default() }),
                definition_language: None, page_images, format: Some(if page_images > 0 { "manga" } else { "book" }.into()),
            };
            let report = self.db.save_ai_report(&NewReport { book_id: id, kind: "quick", tool: "claude", model: "", effort: "", source_size: book.file_size, source_modified: book.modified_time, report: &report }).unwrap();
            self.db.accept_ai_metadata(report, &["title", "creator", "seriesName", "volumeLabel"].map(String::from)).unwrap();
        }

        fn copy(&self, size: usize) -> i64 {
            let id = self.add(size);
            self.analyze(id, "灯台 1", "1", 100_000, 0, "high");
            id
        }

        fn find(&self) -> (ExtraCopies, Status, Vec<Group>) {
            let jobs = ExtraCopies::default();
            let status = jobs.find(&self.db).unwrap();
            let groups = jobs.state().1.clone();
            (jobs, status, groups)
        }

        fn delete(&self, jobs: &ExtraCopies) -> Status {
            let count = jobs.state().0.extra;
            jobs.begin_delete(count).unwrap();
            delete(jobs, &self.db, &ScanController::default(), |path| fs::remove_file(path).map_err(|error| error.to_string())).unwrap();
            jobs.state().0.clone()
        }

        fn left(&self, id: i64) -> bool {
            self.db.book_details(id).unwrap().is_some()
        }
    }

    fn ids(copies: &[Copy]) -> Vec<i64> {
        copies.iter().map(|copy| copy.book_id).collect()
    }

    #[test]
    fn only_analyzed_books_with_the_same_details_are_copies() {
        let library = Library::new();
        let small = library.copy(10);
        let large = library.copy(20);
        let slightly_longer = library.add(15);
        library.analyze(slightly_longer, "灯台　１", "1", 104_000, 0, "medium");
        // Not analyzed, another volume, a sample, a manga of the same name, and an unsure answer.
        let others = [library.add(10), library.add(11), library.add(12), library.add(13), library.add(14)];
        library.analyze(others[1], "灯台 2", "2", 100_000, 0, "high");
        library.analyze(others[2], "灯台 1", "1", 9_000, 0, "high");
        library.analyze(others[3], "灯台 1", "1", 0, 3, "high");
        library.analyze(others[4], "灯台 1", "1", 100_000, 0, "low");
        let (jobs, status, groups) = library.find();
        assert_eq!((status.analyzed, status.books, status.extra, status.bytes, status.doubtful), (7, 1, 2, 25, 2));
        assert_eq!((ids(&groups[0].kept), ids(&groups[0].extra)), (vec![large], vec![slightly_longer, small]));
        assert!(jobs.begin_delete(1).is_err());
        let status = library.delete(&jobs);
        assert_eq!((status.deleted, status.deleted_bytes, status.failed.len()), (2, 25, 0));
        assert!(library.left(large) && others.iter().all(|id| library.left(*id)));
        assert!(!library.left(small) && !Path::new(&groups[0].extra[1].path).exists());
    }

    #[test]
    fn manga_needs_a_certain_answer() {
        let library = Library::new();
        for confidence in ["high", "high", "medium"] {
            let id = library.add(10);
            library.analyze(id, "灯台 1", "1", 300, 3, confidence);
        }
        let (_, status, _) = library.find();
        assert_eq!((status.extra, status.doubtful), (1, 1));
    }

    #[test]
    fn used_copies_always_stay() {
        let library = Library::new();
        let (large, reading, wanted) = (library.copy(30), library.copy(10), library.copy(20));
        library.db.set_reading_status(reading, "reading").unwrap();
        library.db.set_reading_status(wanted, "want").unwrap();
        let (jobs, _, groups) = library.find();
        assert_eq!((ids(&groups[0].kept), ids(&groups[0].extra)), (vec![wanted, reading], vec![large]));
        assert_eq!(library.delete(&jobs).deleted, 1);
        assert!(library.left(reading) && library.left(wanted) && !library.left(large));
    }

    #[test]
    fn anything_that_changed_since_the_check_is_left_alone() {
        let library = Library::new();
        for size in [10, 20, 30] {
            library.copy(size);
        }
        let (jobs, _, groups) = library.find();
        // One extra copy was replaced, the other one is being read now.
        fs::write(&groups[0].extra[0].path, "new").unwrap();
        library.db.set_reading_status(groups[0].extra[1].book_id, "reading").unwrap();
        let status = library.delete(&jobs);
        assert_eq!((status.deleted, status.failed.len()), (0, 2));

        let library = Library::new();
        library.copy(10);
        library.copy(20);
        let (jobs, _, groups) = library.find();
        fs::remove_file(&groups[0].kept[0].path).unwrap();
        assert_eq!(library.delete(&jobs).deleted, 0);
        assert!(Path::new(&groups[0].extra[0].path).exists());
    }

    /// Puts one made-up file in the Recycle Bin and takes only that one out again.
    #[test]
    #[ignore = "uses the real Recycle Bin"]
    fn live_recycle() {
        let folder = tempfile::tempdir().unwrap();
        let name = format!("tmw-test-{}.epub", uuid::Uuid::new_v4());
        let path = folder.path().join(&name);
        fs::write(&path, "test").unwrap();
        trash::delete(&path).unwrap();
        assert!(!path.exists());
        let items: Vec<_> = trash::os_limited::list().unwrap().into_iter().filter(|item| item.name.to_string_lossy() == name).collect();
        assert_eq!(items.len(), 1);
        trash::os_limited::purge_all(items).unwrap();
    }
}
