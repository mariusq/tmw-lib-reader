//! Catalog side of finding and removing extra copies of a book.

use std::collections::HashSet;

use rusqlite::Connection;

use super::{ai_reports::json_error, Database};
use crate::services::ai_report::Report;

/// Reading data and hand-made changes. A copy with any of these is never removed.
const USED: &str = "SELECT id FROM books WHERE reading_status<>'unset' OR completed_at IS NOT NULL
    UNION SELECT book_id FROM reading_progress UNION SELECT book_id FROM reader_resume
    UNION SELECT book_id FROM saved_passages UNION SELECT book_id FROM lookup_history WHERE book_id IS NOT NULL
    UNION SELECT book_id FROM reading_activity UNION SELECT book_id FROM reading_character_coverage
    UNION SELECT book_id FROM book_overrides UNION SELECT book_id FROM book_reading_overrides
    UNION SELECT book_id FROM book_tags UNION SELECT book_id FROM collection_books
    UNION SELECT book_id FROM companion_content_versions";

/// A book with an up-to-date AI report, with its details as the library shows them.
#[derive(Debug, Clone)]
pub struct AnalyzedBook {
    pub id: i64,
    pub path: String,
    pub size: i64,
    pub modified: i64,
    pub title: String,
    pub author: String,
    pub series: String,
    pub volume: String,
    pub report: Report,
}

fn used(connection: &Connection) -> rusqlite::Result<HashSet<i64>> {
    let mut statement = connection.prepare(USED)?;
    let ids = statement.query_map([], |row| row.get(0))?.collect();
    ids
}

impl Database {
    /// Books whose shown report describes the file as it is now.
    pub fn analyzed_books(&self) -> rusqlite::Result<Vec<AnalyzedBook>> {
        let connection = self.connection.lock().expect("database mutex poisoned");
        let mut statement = connection.prepare(
            "SELECT b.id,b.file_path,b.file_size,b.modified_time,
             COALESCE(NULLIF(o.title,''),am.title,NULLIF(b.discovered_title,''),b.file_name),
             COALESCE(NULLIF(o.creator,''),am.creator,NULLIF(b.discovered_creator,''),''),
             COALESCE(NULLIF(o.series_name,''),am.series_name,NULLIF(b.discovered_series,''),''),
             COALESCE(NULLIF(o.volume_label,''),am.volume_label,NULLIF(b.discovered_series_index,''),''),r.report_json,r.format
             FROM ai_reports r JOIN books b ON b.id=r.book_id
             LEFT JOIN book_overrides o ON o.book_id=b.id LEFT JOIN ai_book_metadata am ON am.book_id=b.id
             WHERE r.position=(SELECT MAX(position) FROM ai_reports WHERE book_id=b.id)
             AND r.source_size=b.file_size AND r.source_modified=b.modified_time
             AND b.extraction_status<>'unavailable' ORDER BY b.id",
        )?;
        let books = statement
            .query_map([], |row| {
                let json: String = row.get(8)?;
                Ok(AnalyzedBook {
                    id: row.get(0)?, path: row.get(1)?, size: row.get(2)?, modified: row.get(3)?,
                    title: row.get(4)?, author: row.get(5)?, series: row.get(6)?, volume: row.get(7)?,
                    report: Report { format: row.get(9)?, ..serde_json::from_str(&json).map_err(json_error)? },
                })
            })?
            .collect();
        books
    }

    pub fn used_books(&self) -> rusqlite::Result<HashSet<i64>> {
        used(&self.connection.lock().expect("database mutex poisoned"))
    }

    /// Removes books whose files are gone, all in one step.
    pub fn remove_books(&self, ids: &[i64]) -> rusqlite::Result<()> {
        let mut connection = self.connection.lock().expect("database mutex poisoned");
        let transaction = connection.transaction()?;
        super::remove_book_rows(&transaction, ids)?;
        transaction.commit()
    }
}
