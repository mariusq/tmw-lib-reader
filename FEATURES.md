# TMW EPUB Library features

What the desktop (Windows) app and the Android companion do today, followed by
proposals that have not been started. The rules and storage contracts behind
these features are in `AGENTS.md`; update this file whenever behavior changes.

# Part 1 — Implemented features

## Library (desktop)

- **Library roots and scanning:** add folders as library roots. Background scans
  show books as they are committed and can be cancelled. A sidebar indicator shows
  scan progress while you are on other pages. Books whose files disappear become
  unavailable instead of being deleted, and they come back if the file returns.
- **Browsing:** Grid or List layout (remembered per device). The grid is a
  responsive auto-fill grid (about 6 columns at 1280px), and its titles wrap to two
  lines. Covers lift slightly on hover. An available book shows a ▶ Read pill on
  hover or focus, which opens the reader at the saved position.
- **Author link:** clicking an author on a library card shows all books by that author. It
  replaces the current search and filters, and Back restores them.
- **Search and filters:** search, reading status and sort share one labelled row.
  Search covers title, author, series, filenames, folders and tags, with Japanese,
  kana-reading and romaji matching (spaced or joined), but never book contents.
  Ctrl+F or `/` focuses search. More filters (root, tag, collection, duplicates,
  metadata attention) are under Filters, which shows how many are active. Each
  active filter appears as a removable chip, and there is a Reset action. Empty
  results offer to reset filters or add a folder.
- **Saved shelves:** smart shelves with saved filters.
- **Batch tagging:** select several books (checkboxes appear on hover, or stay
  once any book is selected) to tag them together.
- **Book Details:** shows metadata, and edits always win over extracted values. It
  has a primary Read book button. Unsaved corrections are confirmed before
  Escape or a backdrop click discards them. DELETE BOOK at the bottom, with
  confirmation, backs up the catalog and the EPUB, then removes the EPUB and its
  catalog data.
- **Covers:** extracted covers are cached on a user-selected drive. Settings →
  Covers controls whether covers are shown. A hidden, missing or broken cover is
  replaced by a generated cover: a stable colour gradient per title with the title
  text (written vertically for Japanese titles).
- **Delete extra copies:** Settings → Duplicates finds AI-analyzed books with the same title,
  author, series and volume, lists which copy stays (the largest file) and which go, and after a
  confirmation moves all extra copies to the Windows Recycle Bin. Books of clearly different
  length, unsure AI answers, and copies with reading data, tags, collections or corrections are kept.
- **Duplicates:** exact normalized-title duplicates and candidate copies can be
  collapsed, keeping an available copy as the representative. Show all copies
  turns this off.
- Back and Forward (buttons, Alt+Left/Right or the side buttons of a mouse) return to earlier
  screens, searches, filters, series, books and AI reports, with the place in the list.

## Series

- **Series consolidation** (off by default): the library shows one card per series
  instead of one per volume. Groups come from explicit series labels or from
  bundled review-only proposals. Settings sets how strict the proposals are: high,
  high+medium, or all. Proposals are never saved as series assignments.
- **Series detail:** a breadcrumb leads back to the library, and Back restores the
  previous results, filters and scroll position. Detail follows the Grid/List
  setting and includes every copy. Matching-title copies can be grouped and
  expanded, and each copy opens and keeps its status independently.
- Proposed series names are searchable, and series cards are listed before
  individual books.

## Home (desktop)

- **Continue Reading:** up to 12 recent unfinished books. Removing a book from the
  list keeps its position. Reading a book on the phone adds it here.
- **Reading tracker:** a 52-week heatmap that can show time, characters or
  lookups. Selecting a day shows that day's per-book breakdown. Weekly totals
  cover time, estimated characters, lookups, reading days and finished books.
  Current and longest streaks are shown. Tracking can be paused, and a confirmed
  clear removes activity only.
- **Want to read shelf:** six books, with a link to the full filtered list.

## Reader (both platforms)

- Paginated single-page reading. Writing direction is Horizontal left to right
  or Vertical right to left; page-turn controls follow the direction.
- Nine reading palettes: Light, Warm paper, Sepia, Pastel (trans-flag pastels), Matcha,
  Dusk, Pastel night, Midnight and Dark. Font size controls.
  On reflowable books, choose Gothic or Mincho, line spacing and margins in
  Typography (desktop) or the reader menu (Android). Preferences stay on the device.
- Hide furigana and hold Peek to reveal it temporarily without moving the text.
  On desktop you can also hold R.
- Click or tap a local illustration to zoom from fit to 5×. Drag or scroll to pan.
  Linked images retain their links. The viewer supports embedded images and
  image references inside SVG wrappers. Standalone vector drawings stay on the page.
- Jump back returns to earlier locations after chapter, passage or same-book
  history jumps. The last 20 jumps are kept while the book is open.
- The desktop reader's top bar has Go to chapter, ✦ AI (Story so far, Chapter quiz), Aa (text size,
  theme, direction, furigana, typography), More (passages, history, status, dictionary, shortcuts)
  and Close. Peek and Jump back appear at the bottom when they can be used.
- Desktop fullscreen (F11) hides the toolbars. Move the pointer to the top or
  bottom edge to reveal them. Escape dismisses overlays or exits fullscreen
  before closing the book. Press ? for shortcuts. Arrows follow reading direction,
  Space/PageDown advance, PageUp goes back, T opens chapters, J jumps back,
  F toggles furigana and D opens manual dictionary search.
- A Go to chapter picker built from the book's own table of contents, including
  nested entries.
- Desktop shows a character-based progress percentage.
- **Reading statuses:** Unset, Want to read, Reading, Paused, Finished. Explicit
  completion dates are kept.
- **Position sync:** positions follow automatically between PC and phone. If you
  have navigated locally and the other device has moved too, the reader offers Go
  to synced position or Keep this position.

## Dictionary and words

- Clicking or tapping text looks it up, with Yomitan-style deinflection. Desktop
  uses Alt or Ctrl plus click. Results show the original matched text, sentence
  context, rich glossaries, frequency and pitch data, and images.
- **Yomitan dictionaries:** import ZIP dictionaries, then enable, reorder, replace
  or remove them, and set a per-dictionary result limit. Android also includes
  bundled offline JMdict. Manual dictionary search is available.
- **Saved passages:** lightweight bookmarks of a word and its sentence, with a
  note, that jump back to the place in the book.
- **Lookup history:** records successful lookups. Recording can be turned off and
  history can be cleared separately.

## Android companion

- Pairs privately with the PC over Tailscale Serve. The desktop starts its private
  connection automatically (can be turned off under Settings). Browses the full catalog
  offline, with search, filters and series consolidation, and downloads read-only
  copies.
- Home shows Continue Reading/Resume, recent books (including books read only on
  the PC, with a download action), the Want to read shelf, and a compact weekly
  tracker with a day strip, metrics and streaks.
- Progress, passages, history and reading activity sync both ways with offline
  queues. Sync saved data now and Sync activity now trigger delivery manually.
- AI reports made on the PC arrive with Refresh from PC and can be read offline: difficulty,
  genres, domains, words with readings and definitions, and names with spoilers hidden. Books
  show their difficulty and genres, and Filter & sort has a genre filter. Example sentences
  and older reports stay on the PC.
- **AI from the phone:** the PC does the work with its own AI tool and settings, over the private
  connection, so the PC app must be running. Tap a word and choose Analyze with AI, ask follow-up
  questions about the passage, open Story so far or Chapter quiz in the reader menu, or start a Quick or Full report
  from a book in the library. A report continues on the PC if you close the phone app. This works for
  books from the PC library, not for EPUBs opened directly on the phone.
- The reader menu has a short first page: chapters, AI, Bookmark this page, and pages for text and theme,
  saved passages, lookup history and the dictionary. Back returns to the menu.
- Refresh from PC fetches only what changed since the last refresh.
- A thumbnail cache with a size limit, and a recovery ZIP export.

## Settings (desktop)

Settings has nine categories: General, Library Roots, Covers, Dictionaries, AI,
Android connection, Backup & restore (standalone SQLite backups, restore with
an automatic pre-restore backup), Maintenance (search-index rebuild) and Licenses.
The interface is available in English and Japanese. General also picks the library
color scheme: Dark (default), Pastel (trans-flag pastels), Pastel night, Matcha or
Midnight; the reader keeps its own reading palette.

AI connects to the user's own Claude Code or Codex (ChatGPT) command-line tool, with
dropdowns for tool, model and effort. Send test prompt sends a short fixed message and shows
the reply. The same choices are used for AI reports.

## AI sentence analysis (desktop reader)

Look up a word in the reader, then choose **Analyze with AI** in the popup or press
Ctrl+Enter. The AI translates and explains the sentence the word is in, then the word itself:
dictionary form, reading, type and meaning here. It can also cover the context and left-out
subjects, a part-by-part breakdown, grammar, and nuance with similar words.

- The answer appears while it is being written and can be cancelled. It is kept while the
  book is open, so opening the same word again sends nothing. It is not saved.
- The AI gets the sentence, its neighbours in the same chapter, the book's own furigana, the
  title and author, and matching names from an earlier Full report.
- Settings → AI has separate choices for this: tool, model and effort, the number of sentences
  before (default 10, up to 50) and after (default 2, up to 10), the language of the
  explanations (English, Japanese or Norwegian), which parts to include, and your level or
  wishes. The default is Claude Sonnet with low effort, for a quick answer.
- It works while a book report or AI scan is running. A new sentence replaces an unfinished one.
- Below a finished analysis you can ask your own questions about the passage. The AI gets the
  same passage, its explanation and your earlier questions about it (the last 10).

## Story so far (desktop reader)

**Story so far** in the reader reminds you what has happened after a break: what was going on just
before this page, the story in short paragraphs, the people, and what is still open.

- The AI gets the text before the start of the current page and nothing after it, and is told
  not to use what it may know about the book. If your place cannot be read, nothing is sent.
- It is sent only when you choose Write recap. Far into a long book it uses about as much of
  your plan as a Full report. It covers this book only, not earlier volumes.
- It uses the tool, model, effort, language and wishes chosen for sentence analysis. The recap
  is kept while the book is open and is not saved. Other AI features can run meanwhile.
- It is not available for manga and other fixed-layout or image books.

## Chapter quiz

A quick multiple-choice check of whether you understood what you read, from easy to hard. There is
no score, nothing is saved, and "I don't know" is always an answer.

- When you turn the page into a new chapter, the reader offers a quiz about the chapter you just
  finished. The offer can be turned off under Settings → AI, and nothing is sent until you accept.
- ✦ AI → Chapter quiz can be used at any time. Choose this chapter up to your page, the previous
  chapter, everything up to your page, or from a chapter you pick up to your page, and how many
  questions (up to 20). The usual number is set under Settings → AI (5 at first).
- After each answer you see the right one, why it is right, and usually the sentence that shows it.
- Text after the current page is never sent. Chapters come from the book's table of contents.
- It uses the tool, model, effort, language and wishes chosen for sentence analysis.
- On the phone it is under Menu → Chapter quiz, for books from the PC library. The PC makes the quiz, so
  the PC app must be running. The offer and the usual number of questions are set in the phone's Settings.
- It is not available for manga and other fixed-layout or image books, or for very short chapters.

## AI book reports (desktop)

Book Details can analyze a book with the chosen AI. **Quick** sends a few excerpts and
gives difficulty (1–10), genres and vocabulary domains; the AI may ask for up to two more
samples. **Full** sends the whole text and adds names and a vocabulary list (at most 300 words, or 50–500 as set under Settings → AI) with
definitions in English, Japanese (monolingual) or Norwegian, chosen beforehand. One request
runs at a time and can be cancelled; it continues if Book Details is closed.

- The report page has Overview, Vocabulary, Names and History. Vocabulary can be filtered
  by domain, searched and sorted, and clicking a word shows sentences from the book.
- Another definition language needs a new Full report. Older reports keep any definitions
  they already have.
- Both kinds also suggest a clean title, author, series and volume, using the file name,
  folder and titles of related books. Book Details shows each value now and as suggested;
  only ticked values are used, and Undo AI details removes them. Your own corrections
  always win. It warns when another book already has that volume number in the series.
- Manga and other image books get a Quick report from their first 3 pages, sent as images.
  This is mainly for reading the title, volume and author from the cover and title page.
  Difficulty is then an estimate, and the report says so. Full is not available for them.
- Every report labels the book **Manga** or **Book**. The label shows on library cards and in the
  report, and Filter & sort can show only one kind. Books without a report have no label.
- Library → AI scan makes Quick reports for a chosen number of books without one (up to 1,000),
  with the same tool, model and effort choices. After a warning it overwrites title, author,
  series and volume with the AI's; your own corrections are kept. It runs in the background,
  shows each change, and can be stopped, or undone for one book or the whole scan. Books at once
  (1–5, default 3) makes it faster; books by one author or in one series still go one at a time.
- Titles, authors, series and volumes from EPUBs and AI use one standard form (single spaces,
  half-width numbers, 野村美月 instead of 野村 美月, "Series 8" instead of "Series(8)"). Corrections
  you typed are never reformatted.
- While a report runs, Book Details lists each step with its time, how much of the answer has
  arrived and when there was last any activity. The AI's text itself is not shown, to avoid spoilers.
- When a report finishes, Book Details shows once how many tokens it used. This is not saved.
- Failed requests are logged with the tool, model, effort, time and word counts.
- Words that do not occur in the book are left out, and readings that differ from the
  book's furigana or the imported dictionaries are marked "check reading".
- Reruns keep older reports. History can view, delete or move one to the top; the top
  report is the one shown and used by the library's genre filter.
- Spoilers in Names are hidden until switched on.

---

# Part 2 — Proposals

2026-10-19. These are proposals only. Nothing here has been started, and each one
needs an explicit request before work begins (see AGENTS.md, "Current status").
Every proposal stays within the AGENTS.md boundaries: local-first, source EPUBs
read-only, no accounts or cloud, no searching inside book contents, no flashcards
or SRS, and no mandatory goals. Before writing any proposal, I checked the current
code to confirm the feature does not already exist.

Effort: **S** = under ~1 hour of agent work, **M** = a few hours,
**L** = multi-session. Ordered roughly by value-for-effort.

---

## 1. "Next in series" handoff (S–M, desktop first)

**Today:** series membership exists (explicit series labels plus bundled
proposals), but finishing a volume leaves the reader at a dead end.

**Proposal:**
- On the reader's last page, and in Book Details for a book marked Finished,
  show a **Next volume** card. It finds the next member of the same effective
  series, ordered by volume number. Only the user's explicit series or a
  proposal at the selected confidence counts, and nothing is ever saved as a
  series assignment.
- Continue Reading on Home can show "Up next: <title>" for a recently finished
  series volume whose successor is still Unset or Want to read.

**Notes:** this only reads existing series data, so no migration is needed.
Never infer completion from a final-page visit; showing the card is not the
same as marking the book Finished.

## 2. Saved-passage and lookup-history export (S, desktop)

**Today:** passages and lookup history can only be viewed in the app (the user
reviews vocabulary separately in Jiten).

**Proposal:** add an Export button to Saved passages and Lookup history. It
writes a UTF-8 CSV or TSV file (with BOM, so Excel opens it correctly) with
these columns: surface, headword, reading, sentence, note, book title, date.
Filters cover one book, all books, or a date range. Use the Tauri save dialog,
so nothing is written into source folders.

**Notes:** this is a one-way export, not an SRS. A TSV whose columns Jiten or
Anki can import also serves people who study elsewhere, without adding any
study features to the app.

## 3. Estimated time left in chapter/book (S–M, both platforms)

**Today:** the app already has character-based progress locations and stores
measured characters covered against active reading time.

**Proposal:** show "~12 min left in chapter · ~4 h left in book" in the reader
footer. The estimate uses the user's own characters-per-minute rate, as a median
over the last N recorded days. Hide it until there is enough history (for
example, 30 minutes of measured reading), and for fixed-layout or image-only
books.

**Notes:** this is display-only. Remaining characters come from the existing
150-character location index, and the rate comes from existing activity tables.
It never creates new tracking data.

## 4. Personal rating and short review (S–M, desktop + sync)

**Proposal:** an optional 1–5 rating and private note on a book in Book Details,
which the library can sort and filter by ("Rated 4+", "Finished, unrated").
Smart shelves gain a rating filter.

**Notes:** this needs an additive catalog migration (user data, so it must be
included in backups). Syncing to the phone is optional, as a later v3 user-sync
field. Doing it desktop-only first is fine.

## 5. Optional daily reading target (S, both platforms)

**Proposal:** an opt-in target, off by default, such as "20 minutes" or
"5,000 characters a day". Home shows a quiet progress ring for today, and the
heatmap can outline days that met the target.

**Notes:** AGENTS.md rules out *mandatory* goals. This one stays off unless the
user enables it, with no nagging or notifications, and it is derived purely from
existing activity totals. The setting is a device-local preference.

## 6. Library statistics page (M, desktop)

**Proposal:** a Stats view built from data the app already stores. It shows
books finished per month or year (from explicit completion dates), total reading
time and characters per month, the most-read authors and series, and how the
library splits across statuses. Each view can be exported to CSV.

**Notes:** read-only queries only. It can extend Home's existing activity
aggregation instead of adding new tables.

## 7. Save a sentence with a shortcut (desktop)

**Proposal:** use B to save a passage when a sentence and its anchor are available.

## 8. Lookup "seen before" indicator (M, both platforms)

**Proposal:** when the dictionary popup opens for a headword the user has looked
up before, show "Looked up 3× · last in <book>". That entry links to the
existing lookup history.

**Notes:** this uses existing portable history identities (source/revision plus
headword/reading), so ambiguous results stay unresolved instead of guessed. It
helps people notice repeated lookups without turning into an SRS.

---

## Already tracked

Planned earlier and done only when requested:
- automatic phone recovery import
- correct journal compaction
- phone metadata/tag/collection editing
- true EPUB streaming
- global cross-book jumps from phone history

## Deliberately excluded

The following were considered and left out because they conflict with
AGENTS.md: full-text search of book content, cloud sync or accounts,
flashcards/SRS/mastery scores, and anything that writes into source
folders.
