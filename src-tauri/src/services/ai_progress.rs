//! Live progress of one AI request. It keeps counts and our own wording only: the
//! streamed answer can hold spoilers and book text, so it is never kept or logged.
//! Only the reader's sentence analysis listens to the answer itself.

use std::{
    sync::{Mutex, MutexGuard},
    time::Instant,
};

use serde::Serialize;
use serde_json::Value;

use super::ai::Tool;

pub const RETRYING: &str = "Connection problem, trying again";
const THINKING: &str = "The AI is thinking";
const WRITING: &str = "The AI is writing its answer";
const WORD_KEY: &str = "\"word\":";

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
pub struct Step {
    seconds: u64,
    text: String,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Snapshot {
    steps: Vec<Step>,
    /// Size of the answer received so far.
    characters: usize,
    /// Vocabulary entries in it.
    words: usize,
    /// Time since the last sign of activity.
    quiet_seconds: u64,
}

/// Gets each piece of the answer; `None` means that a new answer starts.
type Listener = Box<dyn Fn(Option<&str>) + Send + Sync>;

pub struct Progress {
    listener: Option<Listener>,
    started: Instant,
    state: Mutex<State>,
}

struct State {
    steps: Vec<Step>,
    characters: usize,
    words: usize,
    /// End of the received text, in case a key is split over two pieces.
    tail: String,
    last: Instant,
}

impl Default for Progress {
    fn default() -> Self {
        let now = Instant::now();
        let state = State { steps: Vec::new(), characters: 0, words: 0, tail: String::new(), last: now };
        Self { listener: None, started: now, state: Mutex::new(state) }
    }
}

impl Progress {
    fn state(&self) -> MutexGuard<'_, State> {
        self.state.lock().unwrap_or_else(|poisoned| poisoned.into_inner())
    }

    pub fn with_listener(listener: impl Fn(Option<&str>) + Send + Sync + 'static) -> Self {
        Self { listener: Some(Box::new(listener)), ..Self::default() }
    }

    fn tell(&self, piece: Option<&str>) {
        if let Some(listener) = &self.listener {
            listener(piece);
        }
    }

    pub fn step(&self, text: impl Into<String>) {
        let text = text.into();
        let seconds = self.started.elapsed().as_secs();
        let mut state = self.state();
        state.last = Instant::now();
        if state.steps.last().is_none_or(|step| step.text != text) {
            state.steps.push(Step { seconds, text });
        }
    }

    /// A new request starts with an empty answer.
    pub fn sent(&self, text: String) {
        self.step(text);
        let mut state = self.state();
        state.characters = 0;
        state.words = 0;
        state.tail.clear();
    }

    pub(crate) fn received(&self, piece: &str) {
        self.step(WRITING);
        self.tell(Some(piece));
        let mut state = self.state();
        state.characters += piece.chars().count();
        state.tail.push_str(piece);
        state.words += state.tail.matches(WORD_KEY).count();
        // What stays is shorter than the key, so nothing is counted twice.
        let keep = state.tail.char_indices().rev().nth(WORD_KEY.len() - 2).map_or(0, |(at, _)| at);
        state.tail.drain(..keep);
    }

    pub fn snapshot(&self) -> Snapshot {
        let state = self.state();
        Snapshot {
            steps: state.steps.clone(),
            characters: state.characters,
            words: state.words,
            quiet_seconds: state.last.elapsed().as_secs(),
        }
    }

    /// Reads one line a tool printed. False means it was live output only, to be dropped.
    pub fn line(&self, tool: Tool, line: &str) -> bool {
        match tool {
            Tool::Claude => self.claude_line(line),
            Tool::Codex => self.codex_line(line),
        }
    }

    fn claude_line(&self, line: &str) -> bool {
        let Ok(message) = serde_json::from_str::<Value>(line) else {
            return true;
        };
        self.state().last = Instant::now();
        if message["type"] == "system" && message["subtype"] == "api_retry" {
            self.step(RETRYING);
        }
        if message["type"] != "stream_event" {
            return true;
        }
        let event = &message["event"];
        if event["content_block"]["type"] == "thinking" {
            self.step(THINKING);
        }
        // A repeated attempt starts a new call.
        if event["content_block"]["type"] == "tool_use" {
            self.tell(None);
        }
        // The forced format arrives as the input of one tool call.
        if let Some(piece) = event["delta"]["partial_json"].as_str() {
            self.received(piece);
        }
        false
    }

    /// Codex shows live events only in its diagnostic log on stderr.
    fn codex_line(&self, line: &str) -> bool {
        if line.contains("Reconnecting...") {
            self.step(RETRYING);
            return true;
        }
        let Some((_, entry)) = line.split_once(" TRACE ") else {
            return true;
        };
        let event = ["Received message ", "SSE event: "]
            .iter()
            .find_map(|marker| entry.split_once(marker))
            .and_then(|(_, json)| serde_json::from_str::<Value>(json).ok());
        if let Some(event) = event {
            self.state().last = Instant::now();
            if event["type"] == "response.output_item.added" && event["item"]["type"] == "reasoning" {
                self.step(THINKING);
            }
            if event["type"] == "response.output_item.added" && event["item"]["type"] == "message" {
                self.tell(None);
            }
            if event["type"] == "response.output_text.delta" {
                self.received(event["delta"].as_str().unwrap_or_default());
            }
        }
        false
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn texts(progress: &Progress) -> Vec<String> {
        progress.snapshot().steps.into_iter().map(|step| step.text).collect()
    }

    #[test]
    fn claude_events_become_counts() {
        let progress = Progress::default();
        let line = |text: &str| progress.line(Tool::Claude, text);
        assert!(!line(r#"{"type":"stream_event","event":{"type":"content_block_start","content_block":{"type":"thinking"}}}"#));
        for piece in [r#"{\"words\":[{\"wo"#, r#"rd\":\"灯台\"},{\"word\":"#, r#"\"船\"}]}"#] {
            assert!(!line(&format!(r#"{{"type":"stream_event","event":{{"type":"content_block_delta","delta":{{"type":"input_json_delta","partial_json":"{piece}"}}}}}}"#)));
        }
        assert!(line(r#"{"type":"system","subtype":"api_retry"}"#));
        assert!(line(r#"{"type":"result"}"#));
        assert!(line("plain error"));
        let shown = progress.snapshot();
        assert_eq!((shown.words, shown.characters), (2, 38));
        assert_eq!(texts(&progress), [THINKING, WRITING, RETRYING]);
        progress.sent("Sent".into());
        assert_eq!(progress.snapshot().characters, 0);
    }

    #[test]
    fn codex_events_come_from_both_connection_types_and_are_dropped() {
        let progress = Progress::default();
        let line = |text: &str| progress.line(Tool::Codex, text);
        assert!(!line(r#"2026-12-21T23:43:35Z TRACE tungstenite::protocol: Sending frame: Frame { 灯台"#));
        assert!(!line(r#"2026-12-21T23:43:35Z TRACE tungstenite::protocol: Received message {"type":"response.output_item.added","item":{"type":"reasoning"}}"#));
        assert!(!line(r#"2026-12-21T23:43:36Z TRACE tungstenite::protocol: Received message {"type":"response.output_text.delta","delta":"{\"word\":\"a\""}"#));
        assert!(!line(r#"2026-12-21T23:43:36Z TRACE codex_api::sse::responses: SSE event: {"type":"response.output_text.delta","delta":"bc"}"#));
        assert!(line("tokens used"));
        assert!(line("ERROR: Reconnecting... 1/5"));
        assert_eq!(texts(&progress), [THINKING, WRITING, RETRYING]);
        assert_eq!((progress.snapshot().words, progress.snapshot().characters), (1, 13));
    }

    #[test]
    fn a_listener_gets_the_answer_and_each_new_start() {
        let heard = std::sync::Arc::new(Mutex::new(Vec::new()));
        let copy = heard.clone();
        let progress = Progress::with_listener(move |piece| copy.lock().unwrap().push(piece.map(str::to_owned)));
        progress.line(Tool::Claude, r#"{"type":"stream_event","event":{"type":"content_block_start","content_block":{"type":"tool_use"}}}"#);
        progress.line(Tool::Claude, r#"{"type":"stream_event","event":{"delta":{"partial_json":"{\"a"}}}"#);
        progress.line(Tool::Codex, r#"T TRACE x: SSE event: {"type":"response.output_item.added","item":{"type":"message"}}"#);
        progress.line(Tool::Codex, r#"T TRACE x: SSE event: {"type":"response.output_text.delta","delta":"b"}"#);
        assert_eq!(*heard.lock().unwrap(), [None, Some("{\"a".to_owned()), None, Some("b".to_owned())]);
    }

    /// Replays output recorded from an installed tool: TMW_AI_TOOL and TMW_AI_RECORDING.
    #[test]
    #[ignore = "needs a recording"]
    fn recorded_output() {
        let variable = |name: &str| std::env::var(name).unwrap();
        let tool = Tool::parse(&variable("TMW_AI_TOOL")).unwrap();
        let text = std::fs::read_to_string(variable("TMW_AI_RECORDING")).unwrap();
        let progress = Progress::default();
        let kept = text.lines().filter(|line| progress.line(tool, line)).count();
        println!("kept {kept} of {} lines: {:?}", text.lines().count(), progress.snapshot());
    }
}
