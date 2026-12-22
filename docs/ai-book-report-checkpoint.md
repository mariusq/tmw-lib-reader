# AI book reports: checkpoint

Written 2026-12-21. The AI connection and single-book reports are built, but **not
committed**. Genre management and the library-wide quick run are not built.
Rules live in `AGENTS.md`; this file records state and decisions, and grants no
permission by itself.

- **Decided** = the user asked for it or agreed to it.
- **Suggested** = proposed by Claude, not confirmed. Ask or test before relying on it.

## Goal

Click a button on a book and get AI-generated information about it: language
difficulty, vocabulary domains, useful words, names and genres. Save it for reuse.

## Decided

**Connection**
- Use the user's own subscriptions through the Claude Code and Codex command-line
  tools, not API keys.
- Tool, model and effort are dropdowns. Model lists are dynamic for both tools.
- Build in small steps: connection and test prompt first, book features later.

**Data sent**
- EPUBs and their text may be sent to the user's own Claude or ChatGPT account.
  The exception is written in `AGENTS.md` under Mandatory boundaries.

**Report**
- Save reports in the database as structured data. The reply is forced into JSON.
- Domains are clickable and show the vocabulary belonging to that domain.
- Word lists can be very long, so everything must not be squeezed into one window.
- Books also get **genres**, separate from domains. Girls' love is a genre, not a domain.
- The AI picks from the current genre list and **may add a new genre when none fits**.
- The user wants genres for filtering the whole library, and wants a **quick mode** run
  over the whole library. That run is started manually, later.
- The library-wide quick run only covers books with **no report at all**. Any existing
  report, Quick or Full, means the book is skipped.
- Reports serve two purposes: **Quick** for choosing a book, **Full** for preparing to
  read one. Both are offered.
- Explanations are in English.
- **Definitions are part of the Full report** (changed 2026-12-22). The user picks English,
  Japanese (monolingual) or Norwegian before starting. The earlier Add definitions button
  is removed, because a second request used too many tokens. Definitions come from the AI,
  not from the imported dictionaries. Another language needs a new Full report.
- The AI also gives the readings.
- Clicking a word shows sentences from the book.
- A genre added by the AI is usable at once, without approval.
- In a Quick report the AI may ask for another sample when the first is not enough, for
  example when it is mostly a foreword.
- Difficulty is a 1–10 score.
- Rerunning a book keeps the old reports and shows the newest. A history button lists
  them, where a report can be deleted or moved to the top.

**Metadata, series and duplicates** (decided 2026-12-21; built for single books)
- A quick analysis also returns this deeper information: corrected metadata, series and
  volume, and help with duplicates. This applies to one book and to the library run.
- No separate metadata trial or run; it is part of the analysis.

**Manga** (decided and built 2026-12-22)
- The rule against OCR is removed. A Quick report of an image book sends its first 3 pages
  as images, mainly to repair titles and authors. No Full report for these books.
- In a random sample of 400 books, about 1 in 7 were mostly images.
- 69 books had HTML codes in their title or series, some escaped twice. Schema 26 decodes
  them once at start-up, and new scans decode them directly.

## Suggested, not confirmed

**Division of work**
- The app does all counting and picks words that stand out. The AI gives readings,
  domains, difficulty and genres. This keeps counts exact and limits plan usage.
- Readings come with the report, since they are short and needed for sorting.
- Limit extra Quick samples to two per book, and skip obvious front matter when sampling.
- The app checks the reply: do words and names occur in the book, do readings match
  the book's furigana and the imported dictionaries, is the score in range.
- "Unknown" is allowed, especially for readings, so the AI need not guess.
- Start with about 300 words per book, each with one or more domains. Useful words
  without a domain go under General.
- Flag a reading that does not match instead of silently changing it. A mismatch is not
  always an error: names and unusual furigana may be missing from dictionaries.

**Metadata, series and duplicates**
- Fields: clean title, author, series, volume, edition or type (single volume, bundle,
  short-story extra), and how sure the AI is. Full reports include them too.
- Send the filename, folder, current metadata, the author's other titles, series names
  already accepted for that author, and the rule-based proposal. One book alone is not
  enough to name a series the same way every time.
- The app groups copies afterwards from series, volume and edition. Identical files are
  found by comparing contents, without AI. Copies are grouped, never deleted.
- Store AI values apart from user edits, which always win. The user accepts them, in bulk
  for confident series without conflicts, and can undo it. EPUB files are never changed.
- Starting point: the October rule-based results (1,268 series covering 8,510 of 17,412
  books; 687 high-confidence groups of differently named copies). About 8,900 books have
  no proposal, though many of those are single books.
- Reports made before this lack metadata, and the library run skips books with a report.
  Such books need a small top-up or a rerun.

**Screens**
- Book Details shows a short summary: difficulty, domains, Open full report.
- The full report is its own page with Overview, Vocabulary and Names tabs, plus a
  domain filter, search and sorting.
- The app finds a word's sentences by itself, without AI.
- Spoilers stay hidden until clicked.
- History shows each report's date, tool, model, effort and Quick or Full. Deleting asks
  for confirmation.
- "Move to top" makes that report the one shown for the book, including its difficulty,
  domains and genres in library filters. A later rerun becomes the shown report again.

**Genres**
- Give the AI the current list, starting with about 30–40 genres, several per book,
  each with a one-sentence spoiler-free reason.
- Before adding a new genre, compare it with existing names and aliases so 百合, GL and
  Yuri do not become three genres. Mark AI-added genres, and let the user rename,
  merge or remove them.
- User changes to a book's genres win and survive a rerun. Genres stay separate from tags.
- Clicking a genre shows other books in it.
- Use the EPUB subject field only as a hint (see Findings).

**Storage**
- One row per report: book, source-file version, tool, model, effort, date, prompt
  version, quick or full, and the complete JSON.
- Store difficulty, domains and genres separately as well, for sorting and filtering.
- Record which report is shown for each book. Flag a report whose file changed.
- A failed or invalid reply is not saved as a report. Show the error; no automatic retry.

**Modes**
- Quick: title, any blurb and a few excerpts, for genre, domain and difficulty.
- Full: the whole book, needed for names and the vocabulary list.

## Constraints

- Source EPUBs and folders are read-only. Work on a copy or extracted text.
- `testLibrary/` is read-only and never committed. Tests use generated fixtures.
- Catalog and managed files stay in app data, never in source folders.
- Use a new additive migration; the latest is 023. Never edit a shipped one.
- User edits always win. AI results never overwrite tags, series or corrections, and
  never assign a series.
- Never log book contents. Never read, store or forward tool credentials.
- Send prompts only on an explicit click, off the window thread, with a timeout.
  A library-wide run needs its own explicit start.
- Offline reading and lookup must keep working. No flashcards, SRS or mastery scores.
- The user is on **Claude Pro**, so plan limits matter. Actual usage per book is unknown.
- Validation takes at most half of task time (see the testing budget in `AGENTS.md`).

## Completed

- `src-tauri/src/services/ai.rs`: finds the tools, lists models and effort levels, and
  sends a prompt over stdin with a 180-second timeout.
- `src-tauri/src/lib.rs`: commands `list_ai_tools` and `send_ai_test`.
- `src/components/AiSettings.tsx` and its test: **Settings → AI** page with the three
  dropdowns, setup help and Send test prompt. Wired through `SettingsLayout.tsx` and
  `LibraryShell.tsx`.
- Choices are saved per tool in app settings: `ai_tool`, `ai_model_*`, `ai_effort_*`.
- `AGENTS.md` and `FEATURES.md` describe the connection.
- Clickable mock-up with an invented book: `docs/ai-book-report-design.html`.
- Single-book reports: text extraction, counting, forced JSON, checks, migration 024,
  Book Details summary, report page, definitions, history and library genre filter.

**Checked**
- Real test prompts worked: Claude Sonnet (default and High) and Codex (default, and
  GPT-6.2-Sol on Medium), in about 2–7 seconds.
- Desktop front-end suite: 140 passed. Rust: 87 passed, 2 failed because the app was open and
  held port 47831 (the activity endpoint test, which passes otherwise, and the private API test
  that returns 503, already listed as pre-existing in `AGENTS.md`).
- Four Rust tests had fixtures left stale by migrations 022–023; those were repaired.
- Report screens clicked through in a browser with mocked app calls, dark and pastel.
- Migration 024 applied cleanly to an in-memory copy of the real catalog (17,412 books).
- Windows build: `src-tauri/target/release/tmw-epub-library.exe`, SHA-256
  `e1041e13ce5e143a94f1674f7df7437a58b53f1f40ff7be0b40c8411f09ec8ca`.

**Not checked**
- AI pages and reports have not been used in the running app by an agent.
- The Android suite was not run; only an additive tokenizer function changed there.
- Claude models other than Sonnet have not been sent a real prompt.
- How much of the Claude Pro or ChatGPT limit one report uses.

## Findings

- Trial on 君は僕の後悔 1 (78,342 characters). Quick: Claude Sonnet 4 s, Codex default 8 s.
  Full: Claude 45 s and 218 words, Codex 149 s and 339 words. Definitions: Claude English
  30 s, Codex Japanese 170 s. Both tools followed the forced JSON format.
- Difficulty and genres largely agreed: 4–5 of 10; Romance, Drama, Coming of age.
- 8 and 17 suggestions were left out for not occurring in the book. The reading check
  flagged 1 of 557 words against JMdict, a real mistake (素っ頓狂 read as そっとんきょう).
- The four test books hold about 78,000–167,000 characters. Rough estimate:
  80,000–250,000 tokens each.
- Codex reports context limits of 272,000 or 500,000 tokens depending on the model.
  Long books may not fit; never cut text silently.
- Genre metadata is nearly absent: 9 of 367 sampled library books had a `dc:subject`
  value, and some were not genres (`my_rip`, `not_uploaded`). The sample came from the
  first 8,921 files listed, not the whole library. The app does not read this field.
- Forced JSON options: `--json-schema` for Claude Code (result in `structured_output`)
  and `--output-schema <file>` for Codex. They guarantee shape, not correctness.
- Claude reports its models through a prompt-free `initialize` handshake. Codex models
  come from `~/.codex/models_cache.json`, which only Codex refreshes.
- With effort on Default, newer Codex models use low, which may be too shallow for a book.

## Reports on the phone (2026-12-22)

- Requested: the whole shown report on the phone, readable offline. Example sentences are not
  needed there. The phone only reads; running, deleting and reordering stay on the PC.
- Built: `/v1/ai-reports`, `AiReportStorage.kt`, `apps/android/src/AiReport.tsx` and a genre filter.
- Checked with generated reports: Rust, screen tests and `scripts/Check-AndroidActivity.ps1` on the
  emulator (interruption, changes, deletions, older PC app). Not yet tried on the real phone.

## Problems met and dead ends

- A Full report failed with too few usable words while GPT-6.1-Sol at Low effort was
  selected. One repeat at that setting gave a difficulty outside 1–10 after 8 seconds.
  Low effort is the suspected cause, not proven. Medium was not tested to completion.
- An early attempt to build the whole report at once was stopped by the user. Keep steps
  small and confirm scope before building.
- Claude first failed with "Not logged in". The desktop app's login is not shared with
  the command-line tool; `claude auth login` fixed it. Sign-in ends about 2027-01-18.
- `claude` was not found after installation because its folder was not on PATH. The app
  now also searches the standard install folders.
- Claude's `--bare` mode is unsuitable: it ignores the subscription login.
- Fixed Claude model names were replaced by the dynamic list and remain only as fallback.
- An open app locks its executable during a build. Close it before rebuilding.

## Remaining

1. Commit the connection on a new branch. Not yet approved by the user.
2. Use reports on a few real books in the app and adjust the prompt and list length.
3. Genre management: rename, merge and remove genres, and correct a book's genres.
4. Bulk review of suggested details, grouping copies, and a metadata top-up for books
   whose report predates them. Single-book suggestions with accept and undo are built,
   but no real book has been sent with the new prompt yet. A book with an accepted series
   leaves its October proposal group, so a series can look split until all are accepted.
5. Later, started manually: quick mode over the library, in small batches that can be
   paused and resumed, only for books without any report.
6. Later idea: explain a selected sentence in the reader, as plain text.

The mock-up still shows the removed Add definitions button. It was updated on 2026-12-21 with genres, Add definitions, example sentences, report history
and the library quick run.

## Open questions

- How many words should the vocabulary list of a Full report hold? At most 300, adjustable in Settings.
  This is the length of the list, not the amount of text the AI reads.
