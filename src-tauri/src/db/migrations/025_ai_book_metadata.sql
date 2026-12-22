-- AI details the user accepted. User corrections win over these, and these win over
-- the EPUB's own data. NULL means the field was not accepted.
CREATE TABLE IF NOT EXISTS ai_book_metadata (
  book_id INTEGER PRIMARY KEY REFERENCES books(id) ON DELETE CASCADE,
  title TEXT,
  creator TEXT,
  series_name TEXT,
  volume_label TEXT,
  accepted_at INTEGER NOT NULL
);
