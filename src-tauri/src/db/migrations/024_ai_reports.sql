-- AI book reports. Results stay separate from tags, series and user corrections.
CREATE TABLE IF NOT EXISTS ai_reports (
  id INTEGER PRIMARY KEY,
  book_id INTEGER NOT NULL REFERENCES books(id) ON DELETE CASCADE,
  kind TEXT NOT NULL CHECK(kind IN ('quick','full')),
  tool TEXT NOT NULL,
  model TEXT NOT NULL,
  effort TEXT NOT NULL,
  prompt_version INTEGER NOT NULL,
  source_size INTEGER NOT NULL,
  source_modified INTEGER NOT NULL,
  created_at INTEGER NOT NULL,
  -- The report with the highest position is the one shown for its book.
  position INTEGER NOT NULL,
  difficulty INTEGER NOT NULL CHECK(difficulty BETWEEN 1 AND 10),
  report_json TEXT NOT NULL,
  UNIQUE(book_id, position)
);
CREATE TABLE IF NOT EXISTS ai_genres (
  id INTEGER PRIMARY KEY,
  name TEXT NOT NULL COLLATE NOCASE UNIQUE,
  added_by_ai INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS ai_report_genres (
  report_id INTEGER NOT NULL REFERENCES ai_reports(id) ON DELETE CASCADE,
  genre_id INTEGER NOT NULL REFERENCES ai_genres(id) ON DELETE CASCADE,
  sort_order INTEGER NOT NULL,
  reason TEXT NOT NULL,
  PRIMARY KEY(report_id, genre_id)
);
CREATE INDEX IF NOT EXISTS ai_report_genres_genre ON ai_report_genres(genre_id, report_id);
CREATE TABLE IF NOT EXISTS ai_report_domains (
  report_id INTEGER NOT NULL REFERENCES ai_reports(id) ON DELETE CASCADE,
  name TEXT NOT NULL COLLATE NOCASE,
  PRIMARY KEY(report_id, name)
);
CREATE TABLE IF NOT EXISTS ai_definitions (
  report_id INTEGER NOT NULL REFERENCES ai_reports(id) ON DELETE CASCADE,
  language TEXT NOT NULL CHECK(language IN ('en','ja')),
  created_at INTEGER NOT NULL,
  definitions_json TEXT NOT NULL,
  PRIMARY KEY(report_id, language)
);
INSERT OR IGNORE INTO ai_genres(name) VALUES
  ('Action'),('Adventure'),('Boys'' love'),('Children''s'),('Comedy'),('Coming of age'),
  ('Contemporary fiction'),('Crime'),('Drama'),('Dystopian'),('Essay'),('Fantasy'),
  ('Food'),('Girls'' love'),('Historical'),('Horror'),('Isekai'),('Literary fiction'),
  ('Magical realism'),('Martial arts'),('Mecha'),('Memoir'),('Military'),('Mystery'),
  ('Nonfiction'),('Philosophical'),('Psychological'),('Romance'),('Satire'),
  ('School life'),('Science fiction'),('Short stories'),('Slice of life'),('Sports'),
  ('Supernatural'),('Suspense'),('Thriller'),('War'),('Workplace');
