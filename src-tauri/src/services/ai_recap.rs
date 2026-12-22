//! Retells a story up to the page the reader is on. Nothing is saved.

use std::{path::Path, sync::{atomic::AtomicBool, Arc}, time::Duration};

use serde::{Deserialize, Serialize};

use super::{
    ai::{self, Reply, StructuredRequest, Tool},
    ai_progress::Progress,
    ai_sentence::{self, list_of, object, texts, Options},
    book_text::{visible_characters, BookText},
};

/// The whole book can be sent, so this takes longer than one sentence.
const TIMEOUT: Duration = Duration::from_secs(10 * 60);
const MIN_CHARACTERS: usize = 500;

/// Where the current page starts.
#[derive(Debug, Deserialize)]
pub struct Place {
    /// Position of the chapter file in the EPUB's reading order.
    pub spine: usize,
    /// Text of that file before the page, without furigana.
    pub text: String,
}

#[derive(Debug, Default, Serialize, Deserialize)]
#[serde(default)]
pub struct Recap {
    pub recent: String,
    pub story: Vec<String>,
    pub people: Vec<Person>,
    pub open: Vec<String>,
}

#[derive(Debug, Serialize, Deserialize)]
pub struct Person {
    pub name: String,
    pub reading: String,
    pub description: String,
}

/// Only what comes before the page. Later text never leaves this function.
pub fn text_so_far(book: &BookText, place: &Place) -> Result<String, String> {
    if book.is_manga() {
        return Err("The pages of this book are images, so there is no text to retell. Nothing was sent.".into());
    }
    let mut parts = book.chapters_before(place.spine);
    parts.push(place.text.trim());
    let text = parts.join("\n\n").trim().to_owned();
    if visible_characters(&text) < MIN_CHARACTERS {
        return Err("There is too little text before this page to retell. Nothing was sent.".into());
    }
    Ok(text)
}

/// Written in the order in which the answer is shown.
fn schema() -> String {
    let text = r#"{"type":"string"}"#.to_owned();
    object(&[
        ("recent", text.clone()),
        ("story", list_of(text.clone())),
        ("people", list_of(texts(&["name", "reading", "description"]))),
        ("open", list_of(text)),
    ])
}

fn prompt(title: &str, author: &str, text: &str, options: &Options) -> String {
    let mut prompt = format!(
        "Someone learning Japanese is reading a book and returns to it after a break. Remind them what has happened so far. Write in {}, clearly and concretely.

You get the text only up to the page they are on. Use nothing else: if you know this book, do not mention or hint at anything that comes later, and do not guess how the story goes on. When something is still unclear at this point, say so.

Answer with these fields, in this order:
- recent: what was happening right before the current page: where they are, who is there and what is going on. Two to four sentences.
- story: the story so far in order, as 2 to 8 short paragraphs, fewer when little has happened. Keep what matters for following the rest; leave out minor details. For non-fiction, retell the main points instead.
- people: the people who matter so far, at most 12, most important first. name is written as in the book, reading is in hiragana (empty if the text does not make it clear), description says who they are and how they relate to the others, as known at this point.
- open: questions or plans that are still open at this point, at most 5, each in one sentence. An empty list is fine.
",
        ai_sentence::language_name(options)
    );
    if !options.notes.is_empty() {
        prompt.push_str(&format!("\nThe reader's own wishes:\n{}\n", options.notes));
    }
    prompt.push_str(&format!("\nBook: {title}"));
    if !author.is_empty() {
        prompt.push_str(&format!(" by {author}"));
    }
    prompt.push_str(&format!("\n\n<book_so_far>\n{text}\n</book_so_far>\n"));
    prompt
}

fn check(answer: &str) -> Result<Recap, String> {
    let mut recap: Recap = serde_json::from_str(answer).map_err(|_| "The AI did not answer in the expected format. Try again.")?;
    recap.story.retain(|part| !part.trim().is_empty());
    recap.open.retain(|part| !part.trim().is_empty());
    recap.people.retain(|person| !person.name.trim().is_empty());
    if recap.story.is_empty() {
        return Err("The AI's answer was incomplete. Try again.".into());
    }
    Ok(recap)
}

#[allow(clippy::too_many_arguments)]
pub fn retell(
    tool: Tool,
    options: &Options,
    title: &str,
    author: &str,
    text: &str,
    cancel: &AtomicBool,
    progress: &Arc<Progress>,
    work_dir: &Path,
) -> Result<(Recap, Reply), String> {
    let reply = ai::ask_structured(
        &StructuredRequest {
            tool,
            model: &options.model,
            effort: &options.effort,
            prompt: &prompt(title, author, text, options),
            images: &[],
            schema: &schema(),
            timeout: TIMEOUT,
            cancel,
            progress,
        },
        work_dir,
    )?;
    Ok((check(&reply.text)?, reply))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::services::book_text::{extract, tests::epub};

    #[test]
    fn only_text_before_the_page_is_sent() {
        let folder = tempfile::tempdir().unwrap();
        let chapter = |name: &str| format!("<p>{}</p>", name.repeat(300));
        // An empty page keeps its place in the reading order, and so does the contents page.
        let path = epub(folder.path(), &[&chapter("一章"), "<p> </p>", &chapter("二章"), &chapter("三章")]);
        let book = extract(&path).unwrap();
        let so_far = |spine, text: &str| text_so_far(&book, &Place { spine, text: text.into() });
        let text = so_far(3, "ここまで。").unwrap();
        assert!(text.contains("一章") && text.ends_with("ここまで。"));
        assert!(!text.contains("二章") && !text.contains("三章"));
        assert!(so_far(4, "").unwrap().contains("二章"));
        assert!(so_far(1, "まだ。").unwrap_err().contains("too little"));
        assert!(text_so_far(&BookText { images: vec!["1.jpg".into()], ..Default::default() }, &Place { spine: 9, text: String::new() }).unwrap_err().contains("images"));
    }

    #[test]
    fn answers_are_asked_for_in_display_order_and_checked() {
        let schema = schema();
        assert!(schema.find("\"recent\"") < schema.find("\"story\"") && schema.find("\"story\"") < schema.find("\"people\""));
        serde_json::from_str::<serde_json::Value>(&schema).unwrap();
        let options = Options::load(Tool::Claude, |key| (key == "ai_reader_language").then(|| "no".into()));
        let text = prompt("灯台", "", "本文", &options);
        assert!(text.contains("Norwegian") && text.contains("<book_so_far>\n本文\n</book_so_far>"));
        let recap = check(r#"{"recent":"x","story":["a"," "],"people":[{"name":"","reading":"","description":""}],"open":[]}"#).unwrap();
        assert_eq!((recap.story.len(), recap.people.len()), (1, 0));
        assert!(check(r#"{"recent":"x"}"#).is_err());
    }

    /// Sends an invented story to the signed-in account. Set TMW_AI_TOOL.
    #[test]
    #[ignore = "sends a real prompt"]
    fn live_recap() {
        let tool = Tool::parse(&std::env::var("TMW_AI_TOOL").unwrap()).unwrap();
        let text = "澪は海辺の町に引っ越してきた。灯台の明かりは三日前から消えている。隣に住む健太は、誰も直しに来ないと言った。町には、灯台守が幽霊を見たという噂があった。\n翌朝、澪は一人で灯台へ向かった。扉には鍵がかかっていたが、中から足音が聞こえた。澪は急いで健太を呼びに戻った。\n";
        let folder = tempfile::tempdir().unwrap();
        let started = std::time::Instant::now();
        let (recap, reply) = retell(tool, &Options::load(tool, |_| None), "古い灯台", "", text, &AtomicBool::new(false), &Arc::default(), folder.path()).unwrap();
        println!("{:.1?} {:?} {:?}", started.elapsed(), reply.model, reply.tokens);
        println!("{}", serde_json::to_string_pretty(&recap).unwrap());
    }
}
