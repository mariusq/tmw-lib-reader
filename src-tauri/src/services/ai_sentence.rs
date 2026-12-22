//! Explains one sentence, and the word clicked in it, while reading, and answers questions
//! about it. Nothing is saved.

use std::{path::Path, sync::{atomic::AtomicBool, Arc}, time::Duration};

use serde::{Deserialize, Serialize};
use serde_json::{json, Value};

use super::{
    ai::{self, Reply, StructuredRequest, Tool},
    ai_progress::Progress,
    ai_report::Language,
};

const TIMEOUT: Duration = Duration::from_secs(3 * 60);
pub const MAX_BEFORE: usize = 50;
pub const MAX_AFTER: usize = 10;
pub(super) const MAX_QUIZ_QUESTIONS: usize = 20;
const MAX_SENTENCE: usize = 2_000;
const MAX_CONTEXT: usize = 20_000;
const MAX_NOTES: usize = 1_000;
const MAX_QUESTION: usize = 1_000;
const MAX_EXPLAINED: usize = 8_000;
/// Earlier questions sent along, so that a follow-up makes sense.
const MAX_TURNS: usize = 10;
/// Optional parts of the answer; the sentence and the word are always explained.
const SECTIONS: [&str; 4] = ["context", "breakdown", "grammar", "nuance"];

/// The reader's own choices. This is the only place that defines their defaults.
#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
pub struct Options {
    pub model: String,
    pub effort: String,
    /// Sentences sent before and after the clicked one.
    pub before: usize,
    pub after: usize,
    pub language: String,
    pub sections: Vec<String>,
    /// The user's own wishes, such as their level.
    pub notes: String,
    pub quiz_questions: usize,
    /// Whether the reader offers a quiz when a chapter ends. It never sends one by itself.
    pub quiz_offer: bool,
}

impl Options {
    /// Reads the `ai_reader_*` settings. An empty model or effort means the tool's default.
    pub fn load(tool: Tool, setting: impl Fn(&str) -> Option<String>) -> Self {
        let number = |key: &str, default: usize, limit: usize| {
            setting(key).and_then(|value| value.parse().ok()).unwrap_or(default).min(limit)
        };
        // A quick model and little thinking, because the reader is waiting.
        let model = match tool {
            Tool::Claude => "sonnet",
            Tool::Codex => "",
        };
        Self {
            model: setting(&format!("ai_reader_model_{}", tool.id())).unwrap_or_else(|| model.into()),
            effort: setting(&format!("ai_reader_effort_{}", tool.id())).unwrap_or_else(|| "low".into()),
            before: number("ai_reader_before", 10, MAX_BEFORE),
            after: number("ai_reader_after", 2, MAX_AFTER),
            language: setting("ai_reader_language").filter(|id| Language::parse(id).is_ok()).unwrap_or_else(|| "en".into()),
            sections: match setting("ai_reader_sections") {
                Some(saved) => SECTIONS.iter().filter(|id| saved.split(',').any(|given| given == **id)).map(|id| id.to_string()).collect(),
                None => SECTIONS.map(String::from).to_vec(),
            },
            notes: shorten(&setting("ai_reader_notes").unwrap_or_default(), MAX_NOTES),
            quiz_questions: number("ai_reader_quiz_questions", 5, MAX_QUIZ_QUESTIONS).max(1),
            quiz_offer: setting("ai_reader_quiz_offer").as_deref() != Some("false"),
        }
    }

    fn wants(&self, section: &str) -> bool {
        self.sections.iter().any(|id| id == section)
    }
}

/// The text around the click, collected by the reader without furigana.
#[derive(Debug, Clone, Deserialize)]
pub struct Passage {
    pub before: Vec<String>,
    pub sentence: String,
    pub after: Vec<String>,
    /// Where the clicked word starts in the sentence, in Unicode characters.
    pub offset: usize,
    /// The book's own readings as "漢字=かんじ".
    pub furigana: Vec<String>,
}

pub struct Source<'a> {
    pub title: &'a str,
    pub author: &'a str,
    /// Names from an earlier book report that occur in the passage.
    pub names: &'a [String],
    pub word: &'a str,
    pub passage: &'a Passage,
}

#[derive(Debug, Default, Serialize, Deserialize)]
#[serde(default)]
pub struct Analysis {
    pub translation: String,
    pub explanation: String,
    pub word: Word,
    pub context: String,
    pub breakdown: Vec<Part>,
    pub grammar: Vec<Grammar>,
    pub nuance: String,
}

#[derive(Debug, Default, Serialize, Deserialize)]
#[serde(default)]
pub struct Word {
    pub form: String,
    pub reading: String,
    #[serde(rename = "type")]
    pub kind: String,
    pub meaning: String,
}

#[derive(Debug, Serialize, Deserialize)]
pub struct Part {
    pub text: String,
    pub reading: String,
    pub meaning: String,
}

#[derive(Debug, Serialize, Deserialize)]
pub struct Grammar {
    pub pattern: String,
    pub explanation: String,
}

fn shorten(text: &str, limit: usize) -> String {
    text.trim().chars().take(limit).collect()
}

/// An earlier question with its answer.
#[derive(Debug, Deserialize)]
pub struct Turn {
    pub question: String,
    pub answer: String,
}

/// What the reader asks, and what the AI told them before.
pub struct Question<'a> {
    /// The analysis on screen, as JSON.
    pub explained: &'a str,
    pub turns: &'a [Turn],
    pub question: &'a str,
}

/// Written as text, because the answer follows this order and is shown while it arrives:
/// what matters most has to come first, and `serde_json` would sort the fields.
pub(super) fn object(fields: &[(&str, String)]) -> String {
    let properties: Vec<String> = fields.iter().map(|(name, kind)| format!("\"{name}\":{kind}")).collect();
    let required: Vec<String> = fields.iter().map(|(name, _)| format!("\"{name}\"")).collect();
    format!(
        "{{\"type\":\"object\",\"properties\":{{{}}},\"required\":[{}],\"additionalProperties\":false}}",
        properties.join(","),
        required.join(",")
    )
}

pub(super) fn texts(names: &[&str]) -> String {
    object(&names.iter().map(|name| (*name, json!({"type": "string"}).to_string())).collect::<Vec<_>>())
}

pub(super) fn list_of(items: String) -> String {
    format!("{{\"type\":\"array\",\"items\":{items}}}")
}

fn schema(options: &Options) -> String {
    let text = json!({"type": "string"}).to_string();
    let mut fields = vec![
        ("translation", text.clone()),
        ("explanation", text.clone()),
        ("word", texts(&["form", "reading", "type", "meaning"])),
    ];
    for section in SECTIONS.into_iter().filter(|section| options.wants(section)) {
        fields.push((
            section,
            match section {
                "breakdown" => list_of(texts(&["text", "reading", "meaning"])),
                "grammar" => list_of(texts(&["pattern", "explanation"])),
                _ => text.clone(),
            },
        ));
    }
    object(&fields)
}

pub(super) fn language_name(options: &Options) -> &'static str {
    match options.language.as_str() {
        "ja" => "simple Japanese",
        "no" => "Norwegian Bokmål",
        _ => "English",
    }
}

fn prompt(source: &Source, options: &Options) -> String {
    let language = language_name(options);
    let mut text = format!(
        "Someone learning Japanese is reading a novel and stopped at one sentence. Help them understand that sentence, and the word they clicked in it. Write all explanations in {language}, short and concrete, about this sentence rather than Japanese in general. The surrounding sentences are context only; do not explain them. Do not reveal later events of the story.

Answer with these fields, in this order:
- translation: a natural translation of the whole sentence{}.
- explanation: one to three sentences on what the sentence as a whole says here and how its parts work together to say it. Do not repeat the translation.
- word: the clicked word. When it is part of a set phrase or compound, take the whole expression. word.form is its dictionary form as normally written; word.reading is the reading of word.form in hiragana; word.type is a short part of speech; word.meaning is what it means in this sentence, and its usual meaning if that differs.
",
        if options.language == "ja" { ", as a paraphrase in simple modern Japanese" } else { "" }
    );
    for (section, wanted) in [
        ("context", "what is going on at this point: who speaks or acts, who or what left-out subjects, objects and pronouns refer to, and how the sentence follows from the ones before. Say so when the passage does not make it clear."),
        ("breakdown", "the whole sentence split in order into short meaningful chunks. text is copied exactly from the sentence, reading is the chunk in hiragana (empty if it has no kanji), meaning is what it contributes, including the job of its particle."),
        ("grammar", "the grammar points a learner needs for this sentence, at most 4, most important first. pattern is written as in a grammar reference (〜てしまう); explanation says what it does here. Skip the very basic ones; an empty list is fine."),
        ("nuance", "tone, politeness, character voice, idiom or cultural background that a translation loses, and how the clicked word differs from a close synonym the author could have used. Two or three sentences."),
    ] {
        if options.wants(section) {
            text.push_str(&format!("- {section}: {wanted}\n"));
        }
    }
    text.push_str("\nReadings must fit this passage. Prefer the book's own furigana.\n");
    text.push_str(&material(source, options));
    text
}

/// The passage with everything known about it, for an analysis and for questions.
fn material(source: &Source, options: &Options) -> String {
    let mut text = String::new();
    if !options.notes.is_empty() {
        text.push_str(&format!("\nThe reader's own wishes:\n{}\n", options.notes));
    }
    text.push_str(&format!("\nBook: {}", source.title));
    if !source.author.is_empty() {
        text.push_str(&format!(" by {}", source.author));
    }
    text.push('\n');
    if !source.names.is_empty() {
        text.push_str(&format!("Names in this passage:\n{}\n", source.names.join("\n")));
    }
    let passage = source.passage;
    if !passage.furigana.is_empty() {
        text.push_str(&format!("Furigana in the book: {}\n", passage.furigana.join("、")));
    }
    if !passage.before.is_empty() {
        text.push_str(&format!("\nSentences before it:\n{}\n", passage.before.join("\n")));
    }
    text.push_str(&format!("\nThe sentence to explain:\n{}\n", passage.sentence));
    if !passage.after.is_empty() {
        text.push_str(&format!("\nSentences after it:\n{}\n", passage.after.join("\n")));
    }
    // The same word can occur twice, so its place is shown too.
    let split = passage.sentence.char_indices().nth(passage.offset).map_or(passage.sentence.len(), |(at, _)| at);
    let (start, rest) = passage.sentence.split_at(split);
    text.push_str(&format!("\nThe clicked word: {}\nIt starts at the mark ▶: {start}▶{rest}\n", source.word));
    text
}

fn question_prompt(source: &Source, question: &Question, options: &Options) -> String {
    let mut text = format!(
        "Someone learning Japanese is reading a novel. You explained one sentence to them, and now they have a question about it. Answer in {}, directly and concretely, usually in one to five sentences; take more room only when the question needs it. Write plain text without Markdown; short Japanese examples are welcome when they help. When the passage does not settle the answer, say so instead of guessing. If the question rests on a misunderstanding, say that kindly. Do not reveal later events of the story, also when you know the book.

Answer with one field, answer.
",
        language_name(options)
    );
    text.push_str(&material(source, options));
    text.push_str(&format!("\nYour explanation so far:\n{}\n", shorten(question.explained, MAX_EXPLAINED)));
    for turn in &question.turns[question.turns.len().saturating_sub(MAX_TURNS)..] {
        text.push_str(&format!("\nEarlier question: {}\nYour answer: {}\n", shorten(&turn.question, MAX_QUESTION), shorten(&turn.answer, MAX_EXPLAINED)));
    }
    text.push_str(&format!("\nThe reader's question:\n{}\n", shorten(question.question, MAX_QUESTION)));
    text
}

impl Passage {
    /// Keeps the request small, whatever the page contained. The nearest text matters most.
    pub fn limited(mut self, options: &Options) -> Result<Self, String> {
        self.sentence = self.sentence.chars().take(MAX_SENTENCE).collect();
        if self.sentence.trim().is_empty() {
            return Err("There is no sentence to analyze here.".into());
        }
        let mut room = MAX_CONTEXT;
        let mut near = |sentences: &mut dyn Iterator<Item = String>| -> Vec<String> {
            sentences
                .take_while(|sentence| {
                    let size = sentence.chars().count();
                    let fits = size <= room;
                    room = if fits { room - size } else { 0 };
                    fits
                })
                .collect()
        };
        self.after = near(&mut self.after.into_iter().take(options.after));
        self.before = near(&mut self.before.into_iter().rev().take(options.before));
        self.before.reverse();
        self.furigana.truncate(60);
        self.furigana.retain(|pair| pair.chars().count() <= 60);
        Ok(self)
    }
}

/// Reads the answer and drops what does not belong to the sentence.
fn check(answer: &str, sentence: &str) -> Result<Analysis, String> {
    let mut analysis: Analysis = serde_json::from_str::<Value>(answer)
        .and_then(serde_json::from_value)
        .map_err(|_| "The AI did not answer in the expected format. Try again.")?;
    if analysis.translation.trim().is_empty() || analysis.word.meaning.trim().is_empty() {
        return Err("The AI's answer was incomplete. Try again.".into());
    }
    analysis.breakdown.retain(|part| part.text.contains(char::is_alphanumeric) && sentence.contains(part.text.trim()));
    Ok(analysis)
}

pub fn analyze(
    tool: Tool,
    options: &Options,
    source: &Source,
    cancel: &AtomicBool,
    progress: &Arc<Progress>,
    work_dir: &Path,
) -> Result<(Analysis, Reply), String> {
    let reply = ai::ask_structured(
        &StructuredRequest {
            tool,
            model: &options.model,
            effort: &options.effort,
            prompt: &prompt(source, options),
            images: &[],
            schema: &schema(options),
            timeout: TIMEOUT,
            cancel,
            progress,
        },
        work_dir,
    )?;
    Ok((check(&reply.text, &source.passage.sentence)?, reply))
}

/// Answers one question about a passage that was explained before.
pub fn answer(
    tool: Tool,
    options: &Options,
    source: &Source,
    question: &Question,
    cancel: &AtomicBool,
    progress: &Arc<Progress>,
    work_dir: &Path,
) -> Result<(String, Reply), String> {
    if question.question.trim().is_empty() {
        return Err("Type a question first.".into());
    }
    let reply = ai::ask_structured(
        &StructuredRequest {
            tool,
            model: &options.model,
            effort: &options.effort,
            prompt: &question_prompt(source, question, options),
            images: &[],
            schema: &texts(&["answer"]),
            timeout: TIMEOUT,
            cancel,
            progress,
        },
        work_dir,
    )?;
    let answer = serde_json::from_str::<Value>(&reply.text)
        .ok()
        .and_then(|value| Some(value["answer"].as_str()?.trim().to_owned()))
        .filter(|answer| !answer.is_empty())
        .ok_or("The AI did not answer in the expected format. Try again.")?;
    Ok((answer, reply))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn passage() -> Passage {
        Passage {
            before: vec!["一。".into(), "二。".into(), "三。".into()],
            sentence: "船は船だ。".into(),
            after: vec!["四。".into()],
            offset: 2,
            furigana: vec!["船=ふね".into()],
        }
    }

    fn options(settings: &[(&str, &str)]) -> Options {
        Options::load(Tool::Claude, |key| settings.iter().find(|(name, _)| *name == key).map(|(_, value)| value.to_string()))
    }

    #[test]
    fn settings_have_defaults_and_limits() {
        let standard = options(&[]);
        assert_eq!((standard.model.as_str(), standard.effort.as_str()), ("sonnet", "low"));
        assert_eq!((standard.before, standard.after, standard.sections.len()), (10, 2, 4));
        assert_eq!((standard.quiz_questions, standard.quiz_offer), (5, true));
        let quiz = options(&[("ai_reader_quiz_questions", "99"), ("ai_reader_quiz_offer", "false")]);
        assert_eq!((quiz.quiz_questions, quiz.quiz_offer), (MAX_QUIZ_QUESTIONS, false));
        let own = options(&[
            ("ai_reader_model_claude", ""), ("ai_reader_before", "900"), ("ai_reader_after", "x"),
            ("ai_reader_sections", "nuance,context,other"), ("ai_reader_language", "xx"),
        ]);
        assert_eq!((own.model.as_str(), own.before, own.after, own.language.as_str()), ("", MAX_BEFORE, 2, "en"));
        assert_eq!(own.sections, ["context", "nuance"]);
        assert!(options(&[("ai_reader_sections", "")]).sections.is_empty());
    }

    #[test]
    fn the_nearest_context_and_the_clicked_place_are_sent() {
        let options = options(&[("ai_reader_before", "2"), ("ai_reader_after", "0"), ("ai_reader_sections", "grammar"), ("ai_reader_notes", "I am at N2.")]);
        let passage = passage().limited(&options).unwrap();
        assert_eq!(passage.before, ["二。", "三。"]);
        assert!(passage.after.is_empty());
        let text = prompt(&Source { title: "灯台", author: "", names: &[], word: "船", passage: &passage }, &options);
        assert!(text.contains("船は▶船だ。") && text.contains("I am at N2.") && text.contains("船=ふね"));
        assert!(text.contains("- grammar:") && !text.contains("- breakdown:") && !text.contains("一。"));
        let schema = schema(&options);
        assert!(schema.find("translation") < schema.find("explanation") && schema.find("explanation") < schema.find("\"word\""));
        let schema: Value = serde_json::from_str(&schema).unwrap();
        assert_eq!(schema["required"], json!(["translation", "explanation", "word", "grammar"]));
        assert!(Passage { sentence: " ".into(), ..passage }.limited(&options).is_err());
    }

    #[test]
    fn a_question_carries_the_passage_and_the_latest_answers() {
        let options = options(&[("ai_reader_language", "no")]);
        let passage = passage().limited(&options).unwrap();
        let source = Source { title: "灯台", author: "", names: &[], word: "船", passage: &passage };
        let turns: Vec<Turn> = (0..12).map(|at| Turn { question: format!("q{at}?"), answer: format!("a{at}.") }).collect();
        let question = Question { explained: "{\"translation\":\"A ship\"}", turns: &turns, question: " Why は? " };
        let text = question_prompt(&source, &question, &options);
        assert!(text.contains("Norwegian") && text.contains("船は▶船だ。") && text.contains("A ship"));
        assert!(!text.contains("q1?") && text.contains("q2?") && text.contains("a11."));
        assert!(text.ends_with("The reader's question:\nWhy は?\n"));
    }

    #[test]
    fn answers_are_checked_against_the_sentence() {
        let answer = r#"{"translation":"A ship is a ship.","explanation":"x","word":{"form":"船","reading":"ふね","type":"noun","meaning":"ship"},
            "breakdown":[{"text":"船は","reading":"ふねは","meaning":"as for the ship"},{"text":"。","reading":"","meaning":"end"},{"text":"灯台","reading":"","meaning":"lighthouse"}]}"#;
        let analysis = check(answer, "船は船だ。").unwrap();
        assert_eq!(analysis.breakdown.len(), 1);
        assert_eq!(analysis.word.kind, "noun");
        assert!(check(r#"{"translation":"x"}"#, "船").is_err());
        assert!(check("not json", "船").is_err());
    }

    /// Sends an invented passage to the signed-in account. Set TMW_AI_TOOL, optionally
    /// TMW_AI_MODEL and TMW_AI_EFFORT.
    #[test]
    #[ignore = "sends a real prompt"]
    fn live_sentence() {
        let variable = |name: &str| std::env::var(name).ok();
        let tool = Tool::parse(&variable("TMW_AI_TOOL").unwrap()).unwrap();
        let mut options = Options::load(tool, |_| None);
        options.model = variable("TMW_AI_MODEL").unwrap_or(options.model);
        options.effort = variable("TMW_AI_EFFORT").unwrap_or(options.effort);
        let passage = Passage {
            before: ["灯台の明かりが消えてから、もう三日になる。", "「誰も直しに来ないのかしら」", "澪は窓の外を見たまま言った。", "健太は答えに困って、湯呑みを置いた。"].map(String::from).to_vec(),
            sentence: "「来るわけないだろ、あんな噂が立っちまったんだから」".into(),
            after: vec!["言ってから、しまったと思った。".into()],
            offset: 13,
            furigana: vec!["澪=みお".into()],
        };
        let started = std::time::Instant::now();
        let progress = Arc::new(Progress::with_listener(move |piece| {
            if piece.is_none() { println!("answer starts after {:.1?}", started.elapsed()); }
        }));
        let folder = tempfile::tempdir().unwrap();
        let source = Source { title: "古い灯台", author: "", names: &[], word: "噂", passage: &passage };
        let (analysis, reply) = analyze(tool, &options, &source, &AtomicBool::new(false), &progress, folder.path()).unwrap();
        println!("{:.1?} {:?} {:?}", started.elapsed(), reply.model, reply.tokens);
        println!("{}", serde_json::to_string_pretty(&analysis).unwrap());
        let explained = serde_json::to_string(&analysis).unwrap();
        let question = Question { explained: &explained, turns: &[], question: "Why 立っちまった and not 立った?" };
        println!("{}", answer(tool, &options, &source, &question, &AtomicBool::new(false), &Arc::default(), folder.path()).unwrap().0);
    }
}
