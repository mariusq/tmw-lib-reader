//! AI requests from the paired phone. This PC does the work with its own AI tool and settings;
//! the phone sends what was clicked and fetches the answer while it is written.

use std::{
    collections::HashMap,
    path::Path,
    sync::{
        atomic::{AtomicBool, Ordering},
        Arc, Condvar, Mutex, MutexGuard,
    },
    time::{Duration, Instant},
};

use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use tauri::Manager;

use crate::{
    ai_commands::{self, AiJobs},
    ai_sentence_commands::{explain, quiz, reply_to, retell, Asked, Explained, Work},
    db::Database,
    services::{
        ai_progress::Progress,
        ai_quiz::Chapter,
        ai_recap::Place,
        ai_report::{Kind, Language},
        ai_sentence::Passage,
    },
};

/// How long a phone waits for more text before it gets an answer without any.
const WAIT: Duration = Duration::from_secs(3);
/// A finished answer stays this long for a phone that was locked or offline.
const KEEP: Duration = Duration::from_secs(15 * 60);

#[derive(Deserialize)]
#[serde(tag = "action", rename_all = "camelCase", rename_all_fields = "camelCase", deny_unknown_fields)]
enum Request {
    Sentence { book_id: String, word: String, passage: Passage },
    Question { book_id: String, word: String, passage: Passage, asked: Asked },
    /// `version` is the phone's copy, because another file could have the story in other places.
    Recap { book_id: String, version: String, place: Place },
    Quiz { book_id: String, chapter: Chapter },
    /// `seen` is the state the phone already has.
    Read { job: String, seen: u64 },
    Cancel { job: String },
    Report { book_id: String, kind: String, language: String },
    ReportStatus { book_id: String },
    CancelReport { book_id: String },
}

/// Sentences, recaps and quizzes have a place of their own per phone, so neither ends the other or
/// anything that runs on the PC.
#[derive(Default)]
pub struct PhoneJobs(Mutex<HashMap<(String, Slot), PhoneJob>>);

#[derive(Clone, Copy, PartialEq, Eq, Hash)]
enum Slot {
    Sentence,
    Recap,
    Quiz,
}

struct PhoneJob {
    id: String,
    cancel: Arc<AtomicBool>,
    answer: Arc<Answer>,
}

/// The answer as far as it is written. Held in memory only.
#[derive(Default)]
struct Answer {
    state: Mutex<Written>,
    changed: Condvar,
}

#[derive(Default)]
struct Written {
    /// Counts the changes.
    version: u64,
    text: String,
    result: Option<Result<Value, String>>,
    finished: Option<Instant>,
}

impl Answer {
    fn state(&self) -> MutexGuard<'_, Written> {
        self.state.lock().unwrap_or_else(|poisoned| poisoned.into_inner())
    }

    fn change(&self, change: impl FnOnce(&mut Written)) {
        let mut state = self.state();
        change(&mut state);
        state.version += 1;
        self.changed.notify_all();
    }

    /// Returns at once when there is something the phone has not seen.
    fn read(&self, seen: u64, wait: Duration) -> Value {
        let (state, _) = self
            .changed
            .wait_timeout_while(self.state(), wait, |state| state.version == seen && state.result.is_none())
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        match &state.result {
            Some(Ok(result)) => json!({"done": true, "result": result}),
            Some(Err(message)) => json!({"done": true, "error": message}),
            None => json!({"done": false, "seen": state.version, "text": state.text}),
        }
    }
}

impl PhoneJobs {
    fn jobs(&self) -> MutexGuard<'_, HashMap<(String, Slot), PhoneJob>> {
        self.0.lock().unwrap_or_else(|poisoned| poisoned.into_inner())
    }

    /// Starts the work in the background and returns the name of the job.
    fn start<T: Serialize>(
        &self,
        device: &str,
        slot: Slot,
        work: impl FnOnce(&AtomicBool, Arc<Progress>) -> Result<Explained<T>, String> + Send + 'static,
    ) -> String {
        let job = PhoneJob { id: uuid::Uuid::new_v4().simple().to_string(), cancel: Arc::default(), answer: Arc::default() };
        let (id, cancel, answer) = (job.id.clone(), job.cancel.clone(), job.answer.clone());
        {
            let mut jobs = self.jobs();
            jobs.retain(|_, job| job.answer.state().finished.is_none_or(|at| at.elapsed() < KEEP));
            if let Some(previous) = jobs.insert((device.to_owned(), slot), job) {
                previous.cancel.store(true, Ordering::Relaxed);
            }
        }
        std::thread::spawn(move || {
            let written = answer.clone();
            let progress = Arc::new(Progress::with_listener(move |piece| {
                written.change(|state| match piece {
                    Some(piece) => state.text.push_str(piece),
                    None => state.text.clear(),
                });
            }));
            let result = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| work(&cancel, progress)))
                .unwrap_or_else(|_| Err("The PC app could not finish this request.".into()))
                .and_then(|explained| serde_json::to_value(explained).map_err(|error| error.to_string()));
            answer.change(|state| {
                state.text.clear();
                state.result = Some(result);
                state.finished = Some(Instant::now());
            });
        });
        id
    }

    fn find<T>(&self, device: &str, id: &str, found: impl FnOnce(&PhoneJob) -> T) -> Option<T> {
        self.jobs().iter().find(|((owner, _), job)| owner == device && job.id == id).map(|(_, job)| found(job))
    }
}

pub fn answer(app: &tauri::AppHandle, device: &str, body: &[u8]) -> Value {
    let mut answer = serde_json::from_slice(body)
        // The text of the error could quote the book.
        .map_err(|_| "The PC app did not understand this request. Update the PC and phone apps.".to_owned())
        .and_then(|request| respond(app, device, request))
        .unwrap_or_else(|message| json!({"error": message}));
    answer["protocolVersion"] = json!(1);
    answer
}

fn respond(app: &tauri::AppHandle, device: &str, request: Request) -> Result<Value, String> {
    let database = app.state::<Database>();
    let book = |public: &str| -> Result<i64, String> {
        database
            .private_id(public)
            .map_err(|error| error.to_string())?
            .ok_or_else(|| "This book is no longer in the PC's catalog.".into())
    };
    let jobs = app.state::<PhoneJobs>();
    let owned = app.clone();
    let started = |job: String| Ok(json!({"job": job}));
    match request {
        Request::Sentence { book_id, word, passage } => {
            let book_id = book(&book_id)?;
            started(jobs.start(device, Slot::Sentence, move |cancel, progress| {
                explain(&Work { app: &owned, book_id, cancel, progress }, word, passage)
            }))
        }
        Request::Question { book_id, word, passage, asked } => {
            let book_id = book(&book_id)?;
            started(jobs.start(device, Slot::Sentence, move |cancel, progress| {
                reply_to(&Work { app: &owned, book_id, cancel, progress }, word, passage, &asked)
            }))
        }
        Request::Recap { book_id, version, place } => {
            let book_id = book(&book_id)?;
            started(jobs.start(device, Slot::Recap, move |cancel, progress| {
                retell(&Work { app: &owned, book_id, cancel, progress }, &place, |path| same_file(path, &version))
            }))
        }
        Request::Quiz { book_id, chapter } => {
            let book_id = book(&book_id)?;
            started(jobs.start(device, Slot::Quiz, move |cancel, progress| {
                quiz(&Work { app: &owned, book_id, cancel, progress }, &chapter)
            }))
        }
        Request::Read { job, seen } => {
            let answer = jobs.find(device, &job, |job| job.answer.clone());
            let answer = answer.ok_or("The PC app was restarted or the answer is too old. Ask again.")?;
            Ok(answer.read(seen, WAIT))
        }
        Request::Cancel { job } => {
            jobs.find(device, &job, |job| job.cancel.store(true, Ordering::Relaxed));
            Ok(json!({}))
        }
        Request::Report { book_id, kind, language } => {
            let book_id = book(&book_id)?;
            let (kind, language) = (Kind::parse(&kind)?, Language::parse(&language)?);
            // Answers when the job is running or was refused. The phone then follows it with
            // `reportStatus`, as the PC does.
            let (tell, running) = std::sync::mpsc::channel();
            std::thread::spawn(move || {
                let started = tell.clone();
                let result = ai_commands::report_for_phone(&owned, book_id, kind, language, move || {
                    let _ = started.send(Ok(()));
                });
                if let Err(message) = result {
                    let _ = tell.send(Err(message));
                }
            });
            running.recv().unwrap_or_else(|_| Err("The report could not be started.".into()))?;
            Ok(json!({}))
        }
        Request::ReportStatus { book_id } => {
            let book_id = book(&book_id)?;
            let status = app.state::<AiJobs>().status(book_id);
            let running = status.running.map(|job| json!({
                "thisBook": job.book_id == book_id,
                "kind": job.action,
                "seconds": (crate::db::unix_timestamp() - job.started_at).max(0),
            }));
            let failed = status.failed.filter(|failed| failed.book_id == book_id).map(|failed| failed.message);
            Ok(json!({"running": running, "progress": status.progress, "failed": failed}))
        }
        Request::CancelReport { book_id } => {
            app.state::<AiJobs>().cancel_book(book(&book_id)?);
            Ok(json!({}))
        }
    }
}

/// The place in the phone's copy means nothing in another file, and could give away the story.
fn same_file(path: &Path, version: &str) -> Result<(), String> {
    let mut digest = Sha256::new();
    std::fs::File::open(path)
        .and_then(|mut file| std::io::copy(&mut file, &mut digest))
        .map_err(|_| "The book's file could not be read on the PC. Nothing was sent.")?;
    if format!("sha256-{:x}", digest.finalize()) != version {
        return Err("The book on the PC has changed since it was downloaded. Download it again. Nothing was sent.".into());
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn done(jobs: &PhoneJobs, job: &str) -> Value {
        let answer = jobs.find("phone", job, |job| job.answer.clone()).unwrap();
        let mut seen = 0;
        loop {
            let state = answer.read(seen, Duration::from_secs(10));
            if state["done"] == true {
                return state;
            }
            assert_ne!(state["seen"], seen, "the job is stuck");
            seen = state["seen"].as_u64().unwrap();
        }
    }

    #[test]
    fn an_answer_is_readable_while_it_is_written_and_afterwards() {
        let jobs = PhoneJobs::default();
        let (go_on, wait) = std::sync::mpsc::channel::<()>();
        let job = jobs.start("phone", Slot::Sentence, move |_, progress| {
            // As a tool reports it: first an attempt that is replaced, then the answer.
            progress.sent("Sending".into());
            progress.received("灯台");
            wait.recv().unwrap();
            Ok(Explained::new("灯台は古い".to_owned()))
        });
        let answer = jobs.find("phone", &job, |job| job.answer.clone()).unwrap();
        let mut seen = 0;
        let text = loop {
            let state = answer.read(seen, Duration::from_secs(10));
            seen = state["seen"].as_u64().unwrap();
            if state["text"] != "" {
                break state["text"].clone();
            }
        };
        assert_eq!(text, "灯台");
        // Nothing new: the phone gets the same state after the wait.
        assert_eq!(answer.read(seen, Duration::from_millis(1))["seen"], seen);
        go_on.send(()).unwrap();
        assert_eq!(done(&jobs, &job)["result"]["analysis"], "灯台は古い");
        assert_eq!(done(&jobs, &job)["result"]["analysis"], "灯台は古い");
        // Another device cannot read it.
        assert!(jobs.find("other", &job, |_| ()).is_none());
    }

    #[test]
    fn a_new_request_replaces_only_its_own_kind_and_a_crash_is_reported() {
        let jobs = PhoneJobs::default();
        let endless = |cancel: &AtomicBool, _: Arc<Progress>| -> Result<Explained<()>, String> {
            while !cancel.load(Ordering::Relaxed) {
                std::thread::sleep(Duration::from_millis(1));
            }
            Err("Cancelled.".into())
        };
        let recap = jobs.start("phone", Slot::Recap, endless);
        let first = jobs.jobs().get(&("phone".into(), Slot::Recap)).unwrap().cancel.clone();
        let crash = jobs.start("phone", Slot::Sentence, |_, _| -> Result<Explained<()>, String> { panic!("fixture") });
        assert!(done(&jobs, &crash)["error"].as_str().unwrap().contains("could not finish"));
        assert!(!first.load(Ordering::Relaxed));
        jobs.find("phone", &recap, |job| job.cancel.store(true, Ordering::Relaxed)).unwrap();
        assert_eq!(done(&jobs, &recap)["error"], "Cancelled.");
        jobs.start("phone", Slot::Recap, endless);
        assert!(jobs.find("phone", &recap, |_| ()).is_none());
        for job in jobs.jobs().values() {
            job.cancel.store(true, Ordering::Relaxed);
        }
    }

    #[test]
    fn a_recap_needs_the_same_file_as_on_the_phone() {
        let temp = tempfile::tempdir().unwrap();
        let path = temp.path().join("fixture.epub");
        std::fs::write(&path, "text").unwrap();
        let version = format!("sha256-{:x}", Sha256::digest("text"));
        assert!(same_file(&path, &version).is_ok());
        std::fs::write(&path, "other").unwrap();
        assert!(same_file(&path, &version).unwrap_err().contains("Nothing was sent"));
    }

    #[test]
    fn requests_from_the_phone_are_understood() {
        let passage = json!({"before":[],"sentence":"猫。","after":[],"offset":0,"furigana":[]});
        for request in [
            json!({"action":"sentence","bookId":"a","word":"猫","passage":passage}),
            json!({"action":"question","bookId":"a","word":"猫","passage":passage,"asked":{"explained":"{}","turns":[{"question":"q","answer":"a"}],"question":"why"}}),
            json!({"action":"recap","bookId":"a","version":"v","place":{"spine":1,"text":""}}),
            json!({"action":"quiz","bookId":"a","chapter":{"label":"一","text":"猫。"}}),
            json!({"action":"quiz","bookId":"a","chapter":{"label":"一","text":"猫。","questions":3}}),
            json!({"action":"read","job":"a","seen":0}),
            json!({"action":"cancel","job":"a"}),
            json!({"action":"report","bookId":"a","kind":"quick","language":"en"}),
            json!({"action":"reportStatus","bookId":"a"}),
            json!({"action":"cancelReport","bookId":"a"}),
        ] {
            assert!(serde_json::from_value::<Request>(request.clone()).is_ok(), "{request}");
        }
        assert!(serde_json::from_value::<Request>(json!({"action":"cancel","job":"a","path":"x"})).is_err());
    }
}
