//! What the AI is told about a book's place in the catalog, and the details the user
//! accepted from its answer.

use rusqlite::{params, Connection, OptionalExtension};
use serde::Serialize;

use super::{refresh_search_document, unix_timestamp, Database};
use crate::services::ai_report::{name_key, CatalogBook, CatalogContext};

const MAX_OTHER_BOOKS: usize = 80;

/// Effective details of every book: user correction, then accepted AI value, then EPUB.
const EFFECTIVE: &str = "SELECT b.id, b.parent_folder_path,
    COALESCE(NULLIF(o.title,''),am.title,NULLIF(b.discovered_title,''),b.file_name),
    COALESCE(NULLIF(o.creator,''),am.creator,NULLIF(b.discovered_creator,''),''),
    COALESCE(NULLIF(o.series_name,''),am.series_name,NULLIF(b.discovered_series,''),''),
    COALESCE(NULLIF(o.volume_label,''),am.volume_label,NULLIF(b.discovered_series_index,''),'')
    FROM books b LEFT JOIN book_overrides o ON o.book_id=b.id LEFT JOIN ai_book_metadata am ON am.book_id=b.id";

#[derive(Debug, Clone, Default, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AcceptedMetadata {
    pub title: Option<String>,
    pub creator: Option<String>,
    pub series_name: Option<String>,
    pub volume_label: Option<String>,
}

pub(super) fn accepted(connection: &Connection, book_id: i64) -> rusqlite::Result<AcceptedMetadata> {
    Ok(connection
        .query_row(
            "SELECT title,creator,series_name,volume_label FROM ai_book_metadata WHERE book_id=?1",
            [book_id],
            |row| {
                Ok(AcceptedMetadata {
                    title: row.get(0)?,
                    creator: row.get(1)?,
                    series_name: row.get(2)?,
                    volume_label: row.get(3)?,
                })
            },
        )
        .optional()?
        .unwrap_or_default())
}

fn shared_start(left: &str, right: &str) -> usize {
    left.chars().zip(right.chars()).take_while(|(a, b)| a == b).count()
}

impl Database {
    /// The file's place, current details and related books, so that volumes of one
    /// series get one name.
    pub fn ai_catalog_context(&self, book_id: i64) -> rusqlite::Result<CatalogContext> {
        let connection = self.connection.lock().expect("database mutex poisoned");
        let mut statement = connection.prepare(EFFECTIVE)?;
        let mut books = statement
            .query_map([], |row| {
                Ok((
                    row.get::<_, i64>(0)?,
                    row.get::<_, String>(1)?,
                    CatalogBook { title: row.get(2)?, author: row.get(3)?, series: row.get(4)?, volume: row.get(5)? },
                ))
            })?
            .collect::<rusqlite::Result<Vec<_>>>()?;
        let index = books.iter().position(|book| book.0 == book_id).ok_or(rusqlite::Error::QueryReturnedNoRows)?;
        let (_, folder_path, current) = books.swap_remove(index);
        let author = name_key(&current.author);
        let title = name_key(&current.title);
        let mut related: Vec<(bool, usize, CatalogBook)> = books
            .into_iter()
            .filter_map(|(_, folder, book)| {
                let same_folder = folder == folder_path;
                let same_author = !author.is_empty() && name_key(&book.author) == author;
                (same_folder || same_author)
                    .then(|| (same_folder && same_author, shared_start(&name_key(&book.title), &title), book))
            })
            .collect();
        // Likely volumes of the same series come first, because the list is limited.
        related.sort_by(|a, b| (b.1, b.0).cmp(&(a.1, a.0)).then_with(|| a.2.title.cmp(&b.2.title)));
        let mut others: Vec<CatalogBook> = Vec::new();
        for (_, _, book) in related {
            if others.len() < MAX_OTHER_BOOKS && !others.contains(&book) {
                others.push(book);
            }
        }
        let (file_name, proposed_series) = connection.query_row(
            "SELECT b.file_name,(SELECT c.name FROM series_candidates c WHERE c.path=b.file_path) FROM books b WHERE b.id=?1",
            [book_id],
            |row| Ok((row.get(0)?, row.get(1)?)),
        )?;
        // Only the nearest folders say something about the book.
        let mut folders: Vec<&str> = folder_path.rsplit(['\\', '/']).filter(|part| !part.is_empty()).take(2).collect();
        folders.reverse();
        Ok(CatalogContext { file_name, folder: folders.join("/"), current, others, proposed_series })
    }

    /// Other books that already hold this place in the series: a copy, or a mix-up.
    pub fn books_at_volume(&self, book_id: i64, series: &str, volume: &str) -> rusqlite::Result<Vec<String>> {
        if series.is_empty() || volume.is_empty() {
            return Ok(Vec::new());
        }
        let connection = self.connection.lock().expect("database mutex poisoned");
        let mut statement = connection.prepare(EFFECTIVE)?;
        let books = statement.query_map([], |row| {
            Ok((row.get::<_, i64>(0)?, row.get::<_, String>(2)?, row.get::<_, String>(4)?, row.get::<_, String>(5)?))
        })?;
        let (series, volume) = (name_key(series), volume_key(volume));
        let mut titles = Vec::new();
        for book in books {
            let (id, title, other_series, other_volume) = book?;
            if id != book_id && volume_key(&other_volume) == volume && name_key(&other_series) == series {
                titles.push(title);
            }
        }
        titles.truncate(5);
        Ok(titles)
    }

    /// Accepts the chosen fields of a report. Fields the user corrected are left alone.
    pub fn accept_ai_metadata(&self, report_id: i64, fields: &[String]) -> Result<(), String> {
        let report = self
            .ai_report(report_id)
            .map_err(|error| error.to_string())?
            .ok_or("This report no longer exists.")?;
        let suggested = report.report.metadata.ok_or("This report has no suggested details.")?;
        let mut connection = self.connection.lock().expect("database mutex poisoned");
        let mut save = || -> rusqlite::Result<()> {
            let transaction = connection.transaction()?;
            transaction.execute(
                "INSERT INTO ai_book_metadata(book_id,accepted_at) VALUES(?1,?2) ON CONFLICT(book_id) DO UPDATE SET accepted_at=excluded.accepted_at",
                params![report.book_id, unix_timestamp()],
            )?;
            for (field, column, value) in [
                ("title", "title", &suggested.title),
                ("creator", "creator", &suggested.author),
                ("seriesName", "series_name", &suggested.series),
                ("volumeLabel", "volume_label", &suggested.volume),
            ] {
                if !value.is_empty() && fields.iter().any(|chosen| chosen == field) {
                    transaction.execute(
                        &format!("UPDATE ai_book_metadata SET {column}=?2 WHERE book_id=?1 AND NOT EXISTS (SELECT 1 FROM book_overrides WHERE book_id=?1 AND {column}<>'')"),
                        params![report.book_id, value],
                    )?;
                }
            }
            // Updating the search document also tells the phone that the book changed.
            refresh_search_document(&transaction, report.book_id)?;
            transaction.commit()
        };
        save().map_err(|error| error.to_string())
    }

    /// Returns the book to its own data plus the user's corrections.
    pub fn undo_ai_metadata(&self, book_id: i64) -> rusqlite::Result<()> {
        let mut connection = self.connection.lock().expect("database mutex poisoned");
        let transaction = connection.transaction()?;
        transaction.execute("DELETE FROM ai_book_metadata WHERE book_id=?1", [book_id])?;
        refresh_search_document(&transaction, book_id)?;
        transaction.commit()
    }
}

/// "3", "3.0" and "３" are the same volume.
fn volume_key(volume: &str) -> String {
    use unicode_normalization::UnicodeNormalization;
    let volume: String = volume.trim().nfkc().collect();
    volume.parse::<f64>().map_or(volume, |number| number.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{
        db::ai_reports::NewReport,
        models::{
            book::{BookOverride, BrowseBooksRequest, ExtractedBookMetadata, NewBook},
            library_root::NewLibraryRoot,
        },
        services::ai_report::{BookMetadata, Report},
    };

    #[test]
    fn accepted_details_sit_between_the_epub_and_user_corrections() {
        let folder = tempfile::tempdir().unwrap();
        let db = Database::open(&folder.path().join("catalog.sqlite3")).unwrap();
        let root = db.add_library_root(NewLibraryRoot { path: "absent", display_name: "Books" }).unwrap();
        let add = |file: &str, folder: &str, title: &str, author: &str| {
            let path = format!("{folder}/{file}");
            let id = db.add_book(NewBook { library_root_id: root.id, file_path: &path, parent_folder_path: folder, file_name: file, file_size: 5, modified_time: 7 }).unwrap().id;
            db.save_extracted_metadata(id, &ExtractedBookMetadata { title: Some(title.into()), creator: Some(author.into()), ..Default::default() }).unwrap();
            id
        };
        let book = add("1.epub", "root/shelf/灯台", "1", "山田　灯");
        let second = add("2.epub", "root/other", "灯台の夏 2", "山田 灯");
        add("x.epub", "root/other", "無関係", "別人");
        db.save_book_overrides(second, &BookOverride { series_name: Some("灯台の夏".into()), volume_label: Some("2".into()), ..Default::default() }).unwrap();

        let context = db.ai_catalog_context(book).unwrap();
        assert_eq!((context.file_name.as_str(), context.folder.as_str()), ("1.epub", "shelf/灯台"));
        assert_eq!(context.others.iter().map(|b| b.series.as_str()).collect::<Vec<_>>(), ["灯台の夏"]);

        let report = Report {
            difficulty: 5, difficulty_note: "".into(), genres: vec![], domains: vec![], words: vec![], names: vec![],
            characters: 1, distinct_words: 1, average_sentence: 1, left_out: 0,
            metadata: Some(BookMetadata { title: "灯台の夏 1".into(), author: "山田 灯".into(), series: "灯台の夏".into(), volume: "1".into(), kind: "single".into(), confidence: "high".into(), note: "".into() }),
            definition_language: None, page_images: 0, format: Some("book".into()),
        };
        let report_id = db.save_ai_report(&NewReport { book_id: book, kind: "quick", tool: "claude", model: "", effort: "", source_size: 5, source_modified: 7, report: &report }).unwrap();
        // Saving a report changes nothing by itself.
        assert_eq!(db.book_details(book).unwrap().unwrap().effective_title, "1");
        db.save_book_overrides(book, &BookOverride { creator: Some("My author".into()), ..Default::default() }).unwrap();
        let fields = ["title", "creator", "seriesName", "volumeLabel"].map(String::from);
        db.accept_ai_metadata(report_id, &fields).unwrap();
        let details = db.book_details(book).unwrap().unwrap();
        assert_eq!(details.effective_title, "灯台の夏 1");
        assert_eq!((details.effective_series.as_str(), details.effective_volume.as_str()), ("灯台の夏", "1"));
        assert_eq!(details.effective_creator, "My author");
        assert_eq!(details.ai_values.creator, None);

        let search = |query: &str| {
            let request: BrowseBooksRequest = serde_json::from_value(serde_json::json!({"readingStatus":null,"libraryRootId":null,"tagId":null,"collectionId":null,"needsMetadata":false,"hideDuplicateTitles":false,"query":query,"sort":"title","offset":0,"limit":10})).unwrap();
            db.browse_books(&request).unwrap()
        };
        assert_eq!(search("灯台の夏").len(), 2);
        assert_eq!(search("灯台の夏 1")[0].effective_series, "灯台の夏");
        assert_eq!(db.reader_book(book).unwrap().unwrap().title, "灯台の夏 1");
        assert!(db.books_at_volume(book, "灯台の夏", "1").unwrap().is_empty());
        assert_eq!(db.books_at_volume(book, "灯台の夏", "２").unwrap(), ["灯台の夏 2"]);

        // Accepted details outlive the report and a user correction still wins.
        db.delete_ai_report(report_id).unwrap();
        db.save_book_overrides(book, &BookOverride { title: Some("Mine".into()), ..Default::default() }).unwrap();
        assert_eq!(db.book_details(book).unwrap().unwrap().effective_title, "Mine");
        db.reset_all_book_overrides(book).unwrap();
        assert_eq!(db.book_details(book).unwrap().unwrap().effective_title, "灯台の夏 1");
        db.undo_ai_metadata(book).unwrap();
        let undone = db.book_details(book).unwrap().unwrap();
        assert_eq!((undone.effective_title.as_str(), undone.effective_series.as_str(), undone.effective_creator.as_str()), ("1", "", "山田　灯"));
        assert_eq!(search("灯台の夏").len(), 1);
        assert_eq!(undone.ai_values, AcceptedMetadata::default());
    }
}
