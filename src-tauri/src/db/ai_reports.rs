use std::collections::{BTreeMap, BTreeSet};

use rusqlite::{params, Connection, OptionalExtension, Transaction};
use serde::Serialize;
use unicode_normalization::UnicodeNormalization;

use super::{unix_timestamp, Database};
use crate::services::ai_report::{name_key, Report, PROMPT_VERSION};

/// Other names for one genre, so 百合, GL and Yuri do not become three genres.
const ALIASES: &[(&str, &str)] = &[
    ("girls' love", "百合 yuri gl girlslove ガールズラブ"),
    ("boys' love", "bl yaoi boyslove ボーイズラブ"),
    ("science fiction", "sf scifi sciencefiction"),
    ("mystery", "ミステリー ミステリ 推理 detective detectivefiction"),
    ("romance", "恋愛 love lovestory ラブコメ romanticcomedy romcom"),
    ("school life", "学園 school schoolstory"),
    ("coming of age", "青春 comingofagestory bildungsroman"),
    ("slice of life", "日常 iyashikei"),
    ("isekai", "異世界 anotherworld portalfantasy"),
    ("supernatural", "paranormal occult"),
    ("historical", "historicalfiction 時代小説 歴史"),
    ("literary fiction", "純文学 literature literary"),
    ("nonfiction", "ノンフィクション"),
    ("short stories", "shortstorycollection 短編集 anthology"),
    ("essay", "essays エッセイ"),
    ("memoir", "autobiography"),
];

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct StoredGenre {
    pub id: i64,
    pub name: String,
    pub reason: String,
    pub added_by_ai: bool,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct StoredReport {
    pub id: i64,
    pub book_id: i64,
    pub kind: String,
    pub tool: String,
    pub model: String,
    pub effort: String,
    pub created_at: i64,
    /// The EPUB changed after this report was made.
    pub outdated: bool,
    pub report: Report,
    pub genres: Vec<StoredGenre>,
    /// Language to word to definition. The ai_definitions table only holds those of
    /// reports made before definitions became part of the Full report.
    pub definitions: BTreeMap<String, BTreeMap<String, String>>,
}

pub struct NewReport<'a> {
    pub book_id: i64,
    pub kind: &'a str,
    pub tool: &'a str,
    pub model: &'a str,
    pub effort: &'a str,
    pub source_size: i64,
    pub source_modified: i64,
    pub report: &'a Report,
}

fn genre_key(name: &str) -> String {
    name.nfkc()
        .flat_map(char::to_lowercase)
        .filter(|c| c.is_alphanumeric())
        .collect()
}

pub(super) fn json_error(error: serde_json::Error) -> rusqlite::Error {
    rusqlite::Error::ToSqlConversionFailure(Box::new(error))
}

fn genre_id(transaction: &Transaction, name: &str) -> rusqlite::Result<i64> {
    let key = genre_key(name);
    let canonical = ALIASES
        .iter()
        .find(|(_, aliases)| aliases.split(' ').any(|alias| genre_key(alias) == key))
        .map(|(genre, _)| genre_key(genre));
    let mut statement = transaction.prepare("SELECT id, name FROM ai_genres")?;
    let known = statement
        .query_map([], |row| Ok((row.get::<_, i64>(0)?, row.get::<_, String>(1)?)))?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    if let Some((id, _)) = known.iter().find(|(_, known)| {
        let known = genre_key(known);
        known == key || canonical.as_ref() == Some(&known)
    }) {
        return Ok(*id);
    }
    transaction.execute("INSERT INTO ai_genres(name, added_by_ai) VALUES (?1, 1)", [name])?;
    Ok(transaction.last_insert_rowid())
}

fn next_position(connection: &Connection, book_id: i64) -> rusqlite::Result<i64> {
    connection.query_row(
        "SELECT COALESCE(MAX(position), 0) + 1 FROM ai_reports WHERE book_id=?1",
        [book_id],
        |row| row.get(0),
    )
}

impl Database {
    /// Saves a checked report as the one shown for its book. Older ones stay.
    pub fn save_ai_report(&self, new: &NewReport) -> rusqlite::Result<i64> {
        let mut connection = self.connection.lock().expect("database mutex poisoned");
        let transaction = connection.transaction()?;
        let mut stored = new.report.clone();
        stored.genres.clear();
        let json = serde_json::to_string(&stored).map_err(json_error)?;
        let position = next_position(&transaction, new.book_id)?;
        transaction.execute(
            "INSERT INTO ai_reports(book_id,kind,tool,model,effort,prompt_version,source_size,source_modified,created_at,position,difficulty,report_json,format) VALUES (?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,?11,?12,?13)",
            params![new.book_id, new.kind, new.tool, new.model, new.effort, PROMPT_VERSION, new.source_size, new.source_modified, unix_timestamp(), position, new.report.difficulty, json, new.report.format],
        )?;
        let id = transaction.last_insert_rowid();
        for (order, genre) in new.report.genres.iter().enumerate() {
            let genre_id = genre_id(&transaction, &genre.name)?;
            transaction.execute(
                "INSERT OR IGNORE INTO ai_report_genres(report_id,genre_id,sort_order,reason) VALUES (?1,?2,?3,?4)",
                params![id, genre_id, order as i64, genre.reason],
            )?;
        }
        for domain in &new.report.domains {
            transaction.execute(
                "INSERT OR IGNORE INTO ai_report_domains(report_id,name) VALUES (?1,?2)",
                params![id, domain],
            )?;
        }
        transaction.commit()?;
        Ok(id)
    }

    /// The shown report comes first.
    pub fn ai_reports(&self, book_id: i64) -> rusqlite::Result<Vec<StoredReport>> {
        let connection = self.connection.lock().expect("database mutex poisoned");
        load(&connection, "r.book_id=?1", book_id)
    }

    pub fn ai_report(&self, id: i64) -> rusqlite::Result<Option<StoredReport>> {
        let connection = self.connection.lock().expect("database mutex poisoned");
        Ok(load(&connection, "r.id=?1", id)?.pop())
    }

    pub fn move_ai_report_to_top(&self, id: i64) -> rusqlite::Result<()> {
        let mut connection = self.connection.lock().expect("database mutex poisoned");
        let transaction = connection.transaction()?;
        let book_id = transaction.query_row("SELECT book_id FROM ai_reports WHERE id=?1", [id], |row| row.get(0))?;
        let position = next_position(&transaction, book_id)?;
        transaction.execute("UPDATE ai_reports SET position=?2 WHERE id=?1", [id, position])?;
        transaction.commit()
    }

    pub fn delete_ai_report(&self, id: i64) -> rusqlite::Result<()> {
        let connection = self.connection.lock().expect("database mutex poisoned");
        connection.execute("DELETE FROM ai_reports WHERE id=?1", [id])?;
        Ok(())
    }

    /// Every genre name, offered to the AI.
    pub fn ai_genre_names(&self) -> rusqlite::Result<Vec<String>> {
        let connection = self.connection.lock().expect("database mutex poisoned");
        let mut statement = connection.prepare("SELECT name FROM ai_genres ORDER BY name")?;
        let names = statement.query_map([], |row| row.get(0))?.collect();
        names
    }

    /// Genres of the shown reports, for the library filter.
    pub fn ai_genres_in_use(&self) -> rusqlite::Result<Vec<(i64, String)>> {
        let connection = self.connection.lock().expect("database mutex poisoned");
        let mut statement = connection.prepare(
            "SELECT g.id, g.name FROM ai_genres g WHERE EXISTS (SELECT 1 FROM ai_report_genres rg JOIN ai_reports r ON r.id=rg.report_id
             WHERE rg.genre_id=g.id AND r.position=(SELECT MAX(position) FROM ai_reports WHERE book_id=r.book_id)) ORDER BY g.name",
        )?;
        let genres = statement.query_map([], |row| Ok((row.get(0)?, row.get(1)?)))?.collect();
        genres
    }
}

fn load(connection: &Connection, condition: &str, id: i64) -> rusqlite::Result<Vec<StoredReport>> {
    let mut statement = connection.prepare(&format!(
        "SELECT r.id,r.book_id,r.kind,r.tool,r.model,r.effort,r.created_at,(r.source_size<>b.file_size OR r.source_modified<>b.modified_time),r.report_json,r.format
         FROM ai_reports r JOIN books b ON b.id=r.book_id WHERE {condition} ORDER BY r.position DESC"
    ))?;
    let mut reports = statement
        .query_map([id], |row| {
            let json: String = row.get(8)?;
            Ok(StoredReport {
                id: row.get(0)?,
                book_id: row.get(1)?,
                kind: row.get(2)?,
                tool: row.get(3)?,
                model: row.get(4)?,
                effort: row.get(5)?,
                created_at: row.get(6)?,
                outdated: row.get(7)?,
                report: Report { format: row.get(9)?, ..standard(serde_json::from_str(&json).map_err(json_error)?) },
                genres: Vec::new(),
                definitions: BTreeMap::new(),
            })
        })?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    let mut genres = connection.prepare(
        "SELECT g.id,g.name,rg.reason,g.added_by_ai FROM ai_report_genres rg JOIN ai_genres g ON g.id=rg.genre_id WHERE rg.report_id=?1 ORDER BY rg.sort_order",
    )?;
    let mut definitions =
        connection.prepare("SELECT language,definitions_json FROM ai_definitions WHERE report_id=?1")?;
    for report in &mut reports {
        report.genres = genres
            .query_map([report.id], |row| {
                Ok(StoredGenre { id: row.get(0)?, name: row.get(1)?, reason: row.get(2)?, added_by_ai: row.get(3)? })
            })?
            .collect::<rusqlite::Result<_>>()?;
        report.definitions = definitions
            .query_map([report.id], |row| {
                let json: String = row.get(1)?;
                Ok((row.get(0)?, serde_json::from_str(&json).map_err(json_error)?))
            })?
            .collect::<rusqlite::Result<_>>()?;
        if let Some(language) = &report.report.definition_language {
            let given = report.report.words.iter().filter(|word| !word.definition.is_empty());
            report.definitions.insert(
                language.clone(),
                given.map(|word| (word.word.clone(), word.definition.clone())).collect(),
            );
        }
    }
    Ok(reports)
}

/// Reports from before the standard form suggest details in the same form as new ones.
fn standard(mut report: Report) -> Report {
    if let Some(metadata) = &mut report.metadata {
        metadata.standardize();
    }
    report
}

/// Books an AI scan can still take: available and without any report.
const UNSCANNED: &str = "FROM books b WHERE b.extraction_status<>'unavailable' AND NOT EXISTS (SELECT 1 FROM ai_reports r WHERE r.book_id=b.id)";

#[derive(Debug, PartialEq)]
pub enum NextBook {
    Book(i64),
    /// All books that could be next are related to one being analyzed.
    Wait,
    None,
}

/// What shows that two books may be volumes of one series.
struct Relation {
    folder: String,
    title: String,
    author: String,
    series: String,
    proposed_series: String,
}

impl Relation {
    fn load(connection: &Connection, book_id: i64) -> rusqlite::Result<Self> {
        let key = |row: &rusqlite::Row, index| row.get::<_, String>(index).map(|value| name_key(&value));
        connection
            .prepare_cached(
                "SELECT b.parent_folder_path,
                 COALESCE(NULLIF(o.title,''),am.title,NULLIF(b.discovered_title,''),b.file_name),
                 COALESCE(NULLIF(o.creator,''),am.creator,NULLIF(b.discovered_creator,''),''),
                 COALESCE(NULLIF(o.series_name,''),am.series_name,NULLIF(b.discovered_series,''),''),
                 COALESCE((SELECT c.name FROM series_candidates c WHERE c.path=b.file_path),'')
                 FROM books b LEFT JOIN book_overrides o ON o.book_id=b.id LEFT JOIN ai_book_metadata am ON am.book_id=b.id WHERE b.id=?1",
            )?
            .query_row([book_id], |row| {
                Ok(Self { folder: row.get(0)?, title: key(row, 1)?, author: key(row, 2)?, series: key(row, 3)?, proposed_series: key(row, 4)? })
            })
    }

    fn may_belong_with(&self, other: &Self) -> bool {
        let same = |left: &str, right: &str| !left.is_empty() && left == right;
        self.folder == other.folder
            || same(&self.author, &other.author)
            || same(&self.series, &other.series)
            || same(&self.proposed_series, &other.proposed_series)
            // Volumes without an author still start alike.
            || self.title.chars().zip(other.title.chars()).take_while(|(a, b)| a == b).count() >= 4
    }
}

/// The phone asks either for the list of shown reports or for some of the reports in it.
#[derive(serde::Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct PhoneRequest {
    /// The revision the phone already holds completely.
    #[serde(default)]
    known: String,
    #[serde(default)]
    after: String,
    #[serde(default)]
    ids: Vec<String>,
}

const PHONE_LIST: usize = 4000;
const PHONE_REPORTS: usize = 50;
const PHONE_BYTES: usize = 900_000;

impl Database {
    /// Shown reports for the phone, which only reads them. The list names a version per
    /// book, so nothing has to be recorded here and a restored backup needs no special case.
    pub fn phone_reports(&self, request: &PhoneRequest) -> Result<serde_json::Value, &'static str> {
        use serde_json::json;
        use sha2::{Digest, Sha256};
        let valid = |id: &str| id.len() == 32 && id.bytes().all(|b| b.is_ascii_hexdigit());
        if !(request.after.is_empty() || valid(&request.after)) || request.known.len() > 64
            || request.ids.len() > PHONE_REPORTS || !request.ids.iter().all(|id| valid(id))
        {
            return Err("invalid_query");
        }
        let mut connection = self.connection.lock().expect("database mutex poisoned");
        let busy = |_| "catalog_busy";
        // One transaction, so that a version always belongs to its report.
        let transaction = connection.transaction().map_err(busy)?;
        let catalog: String = transaction
            .query_row("SELECT value FROM app_settings WHERE key='companion_catalog_id'", [], |row| row.get(0))
            .map_err(busy)?;
        let list = |condition: &str, id: &str| -> rusqlite::Result<Vec<(String, String, i64)>> {
            transaction
                .prepare(&format!(
                    "SELECT c.public_id,'1-'||r.id||'-'||r.created_at||'-'||(r.source_size<>b.file_size OR r.source_modified<>b.modified_time)||'-'||(SELECT COUNT(*) FROM ai_definitions d WHERE d.report_id=r.id),r.id
                     FROM ai_reports r JOIN books b ON b.id=r.book_id JOIN companion_books c ON c.book_id=b.id
                     WHERE r.position=(SELECT MAX(position) FROM ai_reports WHERE book_id=r.book_id) AND {condition} ORDER BY c.public_id"
                ))?
                .query_map([id], |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)))?
                .collect()
        };
        if !request.ids.is_empty() {
            let mut items = Vec::new();
            let mut remaining = Vec::new();
            let mut size = 0;
            for id in &request.ids {
                let Some((_, version, report_id)) = list("c.public_id=?1", id).map_err(busy)?.pop() else { continue };
                if size >= PHONE_BYTES {
                    remaining.push(id);
                    continue;
                }
                let Some(report) = load(&transaction, "r.id=?1", report_id).map_err(busy)?.pop() else { continue };
                let mut report = serde_json::to_value(report).map_err(|_| "metadata_bounds")?;
                // Only the PC can use these: spellings to search the EPUB with, and suggestions to accept.
                if let Some(body) = report["report"].as_object_mut() {
                    body.remove("metadata");
                    body.remove("format");
                    for word in body.get_mut("words").and_then(|words| words.as_array_mut()).into_iter().flatten() {
                        if let Some(word) = word.as_object_mut() {
                            word.remove("forms");
                            word.remove("definition");
                        }
                    }
                }
                if let Some(report) = report.as_object_mut() {
                    report.remove("id");
                    report.remove("bookId");
                }
                let item = json!({"id": id, "version": version, "report": report});
                let length = item.to_string().len();
                if !items.is_empty() && size + length > PHONE_BYTES {
                    remaining.push(id);
                    size = PHONE_BYTES;
                    continue;
                }
                size += length;
                items.push(item);
            }
            return Ok(json!({"protocolVersion": 1, "catalogId": catalog, "items": items, "remaining": remaining}));
        }
        let all = list("?1=''", "").map_err(busy)?;
        let mut digest = Sha256::new();
        for (id, version, _) in &all {
            digest.update(format!("{id} {version}\n"));
        }
        let revision = format!("{:x}", digest.finalize());
        let unchanged = revision == request.known;
        let mut page: Vec<_> = if unchanged {
            Vec::new()
        } else {
            all.iter().filter(|(id, ..)| *id > request.after).take(PHONE_LIST + 1).map(|(id, version, _)| [id, version]).collect()
        };
        let next = (page.len() > PHONE_LIST).then(|| page.truncate(PHONE_LIST)).and(page.last().map(|item| item[0].clone()));
        Ok(json!({"protocolVersion": 1, "catalogId": catalog, "revision": revision, "unchanged": unchanged, "items": page, "next": next}))
    }

    pub fn unscanned_count(&self) -> rusqlite::Result<usize> {
        let connection = self.connection.lock().expect("database mutex poisoned");
        connection.query_row(&format!("SELECT COUNT(*) {UNSCANNED}"), [], |row| row.get(0))
    }

    /// The next book without a report. `by_folder` keeps volumes of a series together,
    /// otherwise the newest books come first. Only the next `window` books are considered,
    /// so running several at once scans the same books as running one at a time.
    pub fn next_unscanned(
        &self,
        by_folder: bool,
        tried: &BTreeSet<i64>,
        running: &[i64],
        window: usize,
    ) -> rusqlite::Result<NextBook> {
        let connection = self.connection.lock().expect("database mutex poisoned");
        let order = if by_folder { "b.file_path" } else { "b.id DESC" };
        let mut statement = connection.prepare(&format!("SELECT b.id {UNSCANNED} ORDER BY {order}"))?;
        let mut rows = statement.query([])?;
        let running = running.iter().map(|id| Relation::load(&connection, *id)).collect::<rusqlite::Result<Vec<_>>>()?;
        let mut seen = 0;
        while let Some(row) = rows.next()? {
            let id = row.get(0)?;
            if tried.contains(&id) {
                continue;
            }
            if running.is_empty() {
                return Ok(NextBook::Book(id));
            }
            let book = Relation::load(&connection, id)?;
            if !running.iter().any(|other| book.may_belong_with(other)) {
                return Ok(NextBook::Book(id));
            }
            seen += 1;
            if seen == window {
                break;
            }
        }
        Ok(if seen > 0 { NextBook::Wait } else { NextBook::None })
    }

    /// Path, size and modified time of an available book, for analysis.
    pub fn ai_source(&self, book_id: i64) -> rusqlite::Result<Option<(String, i64, i64)>> {
        let connection = self.connection.lock().expect("database mutex poisoned");
        connection
            .query_row(
                "SELECT file_path,file_size,modified_time FROM books WHERE id=?1 AND extraction_status<>'unavailable'",
                [book_id],
                |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
            )
            .optional()
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::models::{
        book::{BrowseBooksRequest, NewBook},
        library_root::NewLibraryRoot,
    };
    use crate::services::ai_report::{Genre, Word};

    fn report(difficulty: i64, genres: &[&str]) -> Report {
        Report {
            difficulty,
            difficulty_note: "Note".into(),
            genres: genres.iter().map(|name| Genre { name: (*name).into(), reason: "Why".into() }).collect(),
            domains: vec!["Sea".into()],
            words: vec![Word {
                word: "船".into(), reading: "ふね".into(), domains: vec![], count: 1, forms: vec![],
                check_reading: false, definition: "skip".into(),
            }],
            names: vec![],
            characters: 1,
            distinct_words: 1,
            average_sentence: 1,
            left_out: 0,
            metadata: None,
            definition_language: Some("no".into()), page_images: 0, format: Some("book".into()),
        }
    }

    #[test]
    fn reports_keep_history_and_filter_by_the_shown_genres() {
        let folder = tempfile::tempdir().unwrap();
        let db = Database::open(&folder.path().join("catalog.sqlite3")).unwrap();
        let root = db.add_library_root(NewLibraryRoot { path: "absent", display_name: "Books" }).unwrap();
        let source = NewBook {
            library_root_id: root.id,
            file_path: "absent/book.epub",
            parent_folder_path: "absent",
            file_name: "book.epub",
            file_size: 5,
            modified_time: 7,
        };
        let book_id = db.add_book(source.clone()).unwrap().id;
        let save = |report: &Report| {
            db.save_ai_report(&NewReport {
                book_id, kind: "full", tool: "claude", model: "m", effort: "", source_size: 5, source_modified: 7, report,
            }).unwrap()
        };
        let first = save(&report(4, &["百合", "GL", "Club story"]));
        let second = save(&report(6, &["Mystery", "club-story"]));
        let shown = db.ai_reports(book_id).unwrap();
        assert_eq!(shown.iter().map(|r| r.id).collect::<Vec<_>>(), [second, first]);
        // Aliases of one genre collapse, and an added genre is reused.
        let names = |r: &StoredReport| r.genres.iter().map(|g| (g.name.clone(), g.added_by_ai)).collect::<Vec<_>>();
        assert_eq!(names(&shown[1]), [("Girls' love".into(), false), ("Club story".into(), true)]);
        assert_eq!(names(&shown[0]), [("Mystery".into(), false), ("Club story".into(), true)]);

        let in_use = db.ai_genres_in_use().unwrap();
        assert_eq!(in_use.iter().map(|g| g.1.as_str()).collect::<Vec<_>>(), ["Club story", "Mystery"]);
        let browse = |genre_id| {
            db.browse_books(&BrowseBooksRequest {
                reading_status: None, library_root_id: None, tag_id: None, collection_id: None, genre_id: Some(genre_id), book_format: None, author: None,
                needs_metadata: false, hide_duplicate_titles: false, duplicate_filtering: None,
                query: String::new(), sort: "title".into(), offset: 0, limit: 10,
            }).unwrap().len()
        };
        let love = shown[1].genres[0].id;
        assert_eq!((browse(in_use[1].0), browse(love)), (1, 0));
        db.move_ai_report_to_top(first).unwrap();
        assert_eq!((browse(in_use[1].0), browse(love)), (0, 1));

        // Definitions saved before they became part of the report stay readable.
        db.connection.lock().unwrap().execute(
            "INSERT INTO ai_definitions(report_id,language,created_at,definitions_json) VALUES (?1,'en',1,'{\"船\":\"ship\"}')", [first],
        ).unwrap();
        let stored = db.ai_report(first).unwrap().unwrap();
        assert_eq!((stored.definitions["en"]["船"].as_str(), stored.definitions["no"]["船"].as_str()), ("ship", "skip"));
        assert!(!stored.outdated);
        db.upsert_scanned_book(NewBook { modified_time: 8, ..source }).unwrap();
        assert!(db.ai_report(first).unwrap().unwrap().outdated);

        db.delete_ai_report(first).unwrap();
        assert_eq!(db.ai_reports(book_id).unwrap()[0].id, second);
        db.remove_book(book_id).unwrap();
        assert!(db.ai_reports(book_id).unwrap().is_empty());
        let left: i64 = db.connection.lock().unwrap()
            .query_row("SELECT (SELECT COUNT(*) FROM ai_report_genres)+(SELECT COUNT(*) FROM ai_definitions)", [], |r| r.get(0)).unwrap();
        assert_eq!(left, 0);
    }

    #[test]
    fn books_can_be_filtered_by_the_effective_author() {
        let folder = tempfile::tempdir().unwrap();
        let db = Database::open(&folder.path().join("catalog.sqlite3")).unwrap();
        let root = db.add_library_root(NewLibraryRoot { path: "absent", display_name: "Books" }).unwrap();
        let add = |file: &str, author: &str| {
            let id = db.add_book(NewBook { library_root_id: root.id, file_path: file, parent_folder_path: "absent", file_name: file, file_size: 5, modified_time: 7 }).unwrap().id;
            let connection = db.connection.lock().unwrap();
            connection.execute("INSERT INTO book_overrides(book_id,creator,updated_at) VALUES(?1,?2,1)", params![id, author]).unwrap();
            crate::db::refresh_search_document(&connection, id).unwrap();
            id
        };
        let (a, b) = (add("a.epub", "村田沙耶香"), add("b.epub", "村田 沙耶香"));
        add("c.epub", "村田");
        for query in ["", "a.epub", "epub"] {
            let request: BrowseBooksRequest = serde_json::from_value(serde_json::json!({"libraryRootId": null, "tagId": null, "collectionId": null, "needsMetadata": false, "author": "村田沙耶香", "query": query, "sort": "title", "offset": 0, "limit": 10})).unwrap();
            let expected = if query == "a.epub" { vec![a] } else { vec![a, b] };
            let ids = |books: Vec<crate::models::book::BrowserBook>| books.into_iter().map(|book| book.id).collect::<Vec<_>>();
            let options = crate::db::series::SeriesBrowseOptions { consolidate: true, confidence: None, selected_key: None };
            assert_eq!(ids(db.browse_books(&request).unwrap()), expected, "{query}");
            assert_eq!(ids(db.browse_series_books(&request, Some(&options)).unwrap()), expected, "{query}");
        }
    }

    #[test]
    fn earlier_reports_are_labelled_manga_or_book_and_can_be_filtered() {
        let folder = tempfile::tempdir().unwrap();
        let path = folder.path().join("catalog.sqlite3");
        let db = Database::open(&path).unwrap();
        let root = db.add_library_root(NewLibraryRoot { path: "absent", display_name: "Books" }).unwrap();
        let add = |file: &str, pages: usize, genre: &str| {
            let book_id = db.add_book(NewBook { library_root_id: root.id, file_path: file, parent_folder_path: file, file_name: file, file_size: 5, modified_time: 7 }).unwrap().id;
            let report = Report { page_images: pages, format: None, ..report(4, &[genre]) };
            db.save_ai_report(&NewReport { book_id, kind: "quick", tool: "claude", model: "", effort: "", source_size: 5, source_modified: 7, report: &report }).unwrap();
            book_id
        };
        let (novel, manga, cookbook) = (add("a.epub", 0, "Mystery"), add("b.epub", 3, "Comedy"), add("c.epub", 3, "Nonfiction"));
        db.add_book(NewBook { library_root_id: root.id, file_path: "d.epub", parent_folder_path: "d", file_name: "d.epub", file_size: 5, modified_time: 7 }).unwrap();
        db.connection.lock().unwrap().execute_batch("ALTER TABLE ai_reports DROP COLUMN format; PRAGMA user_version=27;").unwrap();
        drop(db);
        let db = Database::open(&path).unwrap();
        let browse = |format: Option<&str>| {
            let request: BrowseBooksRequest = serde_json::from_value(serde_json::json!({"libraryRootId": null, "tagId": null, "collectionId": null, "needsMetadata": false, "bookFormat": format, "sort": "title", "offset": 0, "limit": 10})).unwrap();
            db.browse_books(&request).map(|books| books.into_iter().map(|book| (book.id, book.book_format)).collect::<Vec<_>>())
        };
        assert_eq!(browse(Some("manga")).unwrap(), [(manga, Some("manga".into()))]);
        assert_eq!(browse(Some("book")).unwrap().iter().map(|book| book.0).collect::<Vec<_>>(), [novel, cookbook]);
        assert_eq!(browse(None).unwrap().len(), 4);
        assert_eq!(browse(None).unwrap()[3].1, None);
        assert!(browse(Some("other")).is_err());
        let request: BrowseBooksRequest = serde_json::from_value(serde_json::json!({"libraryRootId": null, "tagId": null, "collectionId": null, "needsMetadata": false, "bookFormat": "manga", "sort": "title", "offset": 0, "limit": 10})).unwrap();
        let options = crate::db::series::SeriesBrowseOptions { consolidate: true, confidence: None, selected_key: None };
        let grouped = db.browse_series_books(&request, Some(&options)).unwrap();
        assert_eq!((grouped.len(), grouped[0].id, grouped[0].book_format.as_deref()), (1, manga, Some("manga")));
        assert_eq!(db.ai_reports(manga).unwrap()[0].report.format.as_deref(), Some("manga"));
    }

    #[test]
    fn the_phone_gets_the_shown_report_and_only_what_changed() {
        let folder = tempfile::tempdir().unwrap();
        let db = Database::open(&folder.path().join("catalog.sqlite3")).unwrap();
        let root = db.add_library_root(NewLibraryRoot { path: "absent", display_name: "Books" }).unwrap();
        let add = |file: &str| {
            db.add_book(NewBook { library_root_id: root.id, file_path: file, parent_folder_path: "absent", file_name: file, file_size: 5, modified_time: 7 }).unwrap().id
        };
        let save = |book_id, report: &Report| {
            db.save_ai_report(&NewReport { book_id, kind: "full", tool: "claude", model: "m", effort: "", source_size: 5, source_modified: 7, report }).unwrap()
        };
        let ask = |value: serde_json::Value| db.phone_reports(&serde_json::from_value(value).unwrap());
        let (book, other) = (add("a.epub"), add("b.epub"));
        let first = save(book, &report(4, &["Mystery"]));
        save(book, &report(6, &["Horror"]));
        let id = db.public_id(book).unwrap();
        let list = ask(serde_json::json!({})).unwrap();
        assert_eq!((list["items"].as_array().unwrap().len(), list["items"][0][0].as_str(), list["next"].is_null()), (1, Some(id.as_str()), true));
        let known = list["revision"].clone();
        let same = ask(serde_json::json!({"known": known})).unwrap();
        assert!(same["unchanged"] == true && same["items"].as_array().unwrap().is_empty());

        let page = ask(serde_json::json!({"ids": [id, db.public_id(other).unwrap()]})).unwrap();
        assert_eq!(page["items"].as_array().unwrap().len(), 1);
        let item = &page["items"][0];
        assert_eq!(item["version"], list["items"][0][1]);
        assert_eq!((item["report"]["report"]["difficulty"].as_i64(), item["report"]["genres"][0]["name"].as_str()), (Some(6), Some("Horror")));
        assert_eq!(item["report"]["definitions"]["no"]["船"], "skip");
        let word = &item["report"]["report"]["words"][0];
        assert!(word["reading"] == "ふね" && word.get("forms").is_none() && word.get("definition").is_none());

        // Another shown report, a new one and a deleted one all change the list.
        db.move_ai_report_to_top(first).unwrap();
        let moved = ask(serde_json::json!({"known": known})).unwrap();
        assert!(moved["unchanged"] == false && moved["items"][0][1] != list["items"][0][1]);
        let mut large = report(5, &[]);
        large.difficulty_note = "x".repeat(PHONE_BYTES - 1000);
        save(book, &large);
        save(other, &large);
        assert_eq!(ask(serde_json::json!({})).unwrap()["items"].as_array().unwrap().len(), 2);
        let bounded = ask(serde_json::json!({"ids": [id, db.public_id(other).unwrap()]})).unwrap();
        assert_eq!((bounded["items"].as_array().unwrap().len(), bounded["remaining"].as_array().unwrap().len()), (1, 1));
        db.remove_book(book).unwrap();
        assert_eq!(ask(serde_json::json!({})).unwrap()["items"].as_array().unwrap().len(), 1);
        assert!(ask(serde_json::json!({"ids": ["../secret"]})).is_err());
    }
}
