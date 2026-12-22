//! Asks a few questions about a chapter the reader has finished. Nothing is saved, and
//! there is no score.

use std::{path::Path, sync::{atomic::AtomicBool, Arc}, time::Duration};

use serde::{Deserialize, Serialize};

use super::{
    ai::{self, Reply, StructuredRequest, Tool},
    ai_progress::Progress,
    ai_sentence::{self, list_of, object, Options, MAX_QUIZ_QUESTIONS},
    book_text::visible_characters,
};

const TIMEOUT: Duration = Duration::from_secs(10 * 60);
/// The reader does not offer a quiz for less than this either (`chapterText.ts`).
const MIN_CHARACTERS: usize = 300;
/// The reader can choose everything up to the current page.
const MAX_CHARACTERS: usize = 400_000;
const WRONG_ANSWERS: usize = 3;

/// The text the reader has read, without furigana. It never goes past the current page.
#[derive(Debug, Deserialize)]
pub struct Chapter {
    pub label: String,
    pub text: String,
    /// Chosen for this quiz; otherwise the setting counts.
    pub questions: Option<usize>,
}

impl Chapter {
    fn count(&self, options: &Options) -> usize {
        self.questions.unwrap_or(options.quiz_questions).clamp(1, MAX_QUIZ_QUESTIONS)
    }
}

#[derive(Debug, Default, Serialize, Deserialize)]
#[serde(default)]
pub struct Quiz {
    pub questions: Vec<Question>,
}

/// The app mixes the answers, because an AI tends to prefer the same place for the right one.
#[derive(Debug, Default, Serialize, Deserialize)]
#[serde(default)]
pub struct Question {
    pub question: String,
    pub answer: String,
    pub wrong: Vec<String>,
    pub explanation: String,
    /// Copied from the chapter; empty when it was not.
    pub quote: String,
}

fn schema() -> String {
    let text = r#"{"type":"string"}"#.to_owned();
    object(&[(
        "questions",
        list_of(object(&[
            ("question", text.clone()),
            ("answer", text.clone()),
            ("wrong", list_of(text.clone())),
            ("explanation", text.clone()),
            ("quote", text),
        ])),
    )])
}

fn prompt(title: &str, author: &str, chapter: &Chapter, options: &Options) -> String {
    let mut prompt = format!(
        "Someone learning Japanese has just read the text below: a chapter of a book, a part of one, or several chapters. Write a short multiple-choice quiz that shows them whether they understood it. Write questions and answers in {}.

Write exactly {} questions, ordered from easy to hard:
- The first can be answered by anyone who followed the main events: who, where, what happened.
- Those in the middle ask how things are connected: why someone did something, what a remark refers to, what changed.
- The last ones need real understanding: what is implied but not said, someone's motives or feelings, or a passage that is easily misread. They must still have one answer that the text clearly supports.
Spread them over the whole text, and when it is long, ask about what matters most for following the rest. Always test understanding of the content, not vocabulary, grammar or trivia such as exact numbers. For non-fiction, ask about the points it makes.

Use only this text. If you know the book, do not mention or hint at anything that comes later. No question may give away the answer to another.

Each question has these fields, in this order:
- question: one clear question that makes sense without looking at the text again.
- answer: the correct answer, short.
- wrong: exactly {WRONG_ANSWERS} wrong answers. They must be clearly wrong according to the text, but believable to someone who misunderstood it, and similar to the correct answer in length, detail and style. Do not use answers like \"all of the above\" or \"I don't know\".
- explanation: one to three sentences on why the answer is right. Mention the likely misunderstanding when there is one. Do not refer to answers by letter or number.
- quote: the one sentence or phrase of the text that best supports the answer, copied exactly, at most 100 characters.
",
        ai_sentence::language_name(options),
        chapter.count(options),
    );
    if !options.notes.is_empty() {
        prompt.push_str(&format!("\nThe reader's own wishes:\n{}\n", options.notes));
    }
    prompt.push_str(&format!("\nBook: {title}"));
    if !author.is_empty() {
        prompt.push_str(&format!(" by {author}"));
    }
    let label: String = chapter.label.trim().chars().take(200).collect();
    if !label.is_empty() {
        prompt.push_str(&format!("\nPart of the book: {label}"));
    }
    prompt.push_str(&format!("\n\n<chapter>\n{}\n</chapter>\n", chapter.text.trim()));
    prompt
}

/// Drops questions that cannot be shown. `usable` in `useChapterQuiz.ts` has the same rules,
/// because questions appear there before the whole answer is checked here.
fn check(answer: &str, text: &str, count: usize) -> Result<Quiz, String> {
    let mut quiz: Quiz = serde_json::from_str(answer).map_err(|_| "The AI did not answer in the expected format. Try again.")?;
    quiz.questions.retain(|question| {
        let mut answers: Vec<&str> = question.wrong.iter().chain([&question.answer]).map(|answer| answer.trim()).collect();
        answers.sort_unstable();
        answers.dedup();
        !question.question.trim().is_empty() && answers.len() == WRONG_ANSWERS + 1 && answers.iter().all(|answer| !answer.is_empty())
    });
    quiz.questions.truncate(count);
    if quiz.questions.is_empty() {
        return Err("The AI's answer was incomplete. Try again.".into());
    }
    let plain = |text: &str| text.split_whitespace().collect::<String>();
    let text = plain(text);
    for question in &mut quiz.questions {
        let quote = plain(&question.quote);
        if quote.is_empty() || !text.contains(&quote) {
            question.quote.clear();
        }
    }
    Ok(quiz)
}

#[allow(clippy::too_many_arguments)]
pub fn write(
    tool: Tool,
    options: &Options,
    title: &str,
    author: &str,
    chapter: &Chapter,
    cancel: &AtomicBool,
    progress: &Arc<Progress>,
    work_dir: &Path,
) -> Result<(Quiz, Reply), String> {
    let characters = visible_characters(&chapter.text);
    if characters < MIN_CHARACTERS {
        return Err("There is too little text here for a quiz. Nothing was sent.".into());
    }
    if characters > MAX_CHARACTERS {
        return Err("This part is too long for a quiz. Choose a shorter one. Nothing was sent.".into());
    }
    let reply = ai::ask_structured(
        &StructuredRequest {
            tool,
            model: &options.model,
            effort: &options.effort,
            prompt: &prompt(title, author, chapter, options),
            images: &[],
            schema: &schema(),
            timeout: TIMEOUT,
            cancel,
            progress,
        },
        work_dir,
    )?;
    Ok((check(&reply.text, &chapter.text, chapter.count(options))?, reply))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_prompt_follows_the_settings_and_short_chapters_are_not_sent() {
        let options = Options::load(Tool::Claude, |key| match key {
            "ai_reader_quiz_questions" => Some("7".into()),
            "ai_reader_language" => Some("no".into()),
            _ => None,
        });
        let chapter = Chapter { label: "第一章".into(), text: "本文。".into(), questions: None };
        let text = prompt("灯台", "", &chapter, &options);
        assert!(text.contains("exactly 7 questions") && text.contains("Norwegian") && text.contains("Part of the book: 第一章"));
        assert!(prompt("", "", &Chapter { questions: Some(900), ..chapter }, &options).contains("exactly 20 questions"));
        assert!(text.ends_with("<chapter>\n本文。\n</chapter>\n"));
        serde_json::from_str::<serde_json::Value>(&schema()).unwrap();
        let folder = tempfile::tempdir().unwrap();
        let send = |text: String| {
            write(Tool::Claude, &options, "", "", &Chapter { label: String::new(), text, questions: None }, &AtomicBool::new(false), &Arc::default(), folder.path()).unwrap_err()
        };
        assert!(send("短い。".into()).contains("too little"));
        assert!(send("長".repeat(MAX_CHARACTERS + 1)).contains("too long"));
    }

    #[test]
    fn unusable_questions_and_invented_quotes_are_dropped() {
        let question = |answer: &str, wrong: &str, quote: &str| {
            format!(r#"{{"question":"Who?","answer":"{answer}","wrong":[{wrong}],"explanation":"x","quote":"{quote}"}}"#)
        };
        let good = question("Mio", r#""Ken","Aoi","Rin""#, "澪は 走った。");
        let answer = format!(
            r#"{{"questions":[{},{},{good},{good}]}}"#,
            question("Mio", r#""Mio","Ken","Rin""#, ""),
            question("Mio", r#""Ken","Aoi","Rin""#, "健は走った。"),
        );
        let quiz = check(&answer, "朝。\n澪は走った。", 2).unwrap();
        assert_eq!(quiz.questions.iter().map(|question| question.quote.as_str()).collect::<Vec<_>>(), ["", "澪は 走った。"]);
        assert!(check(r#"{"questions":[]}"#, "", 5).is_err());
        assert!(check("no", "", 5).is_err());
    }

    /// Sends an invented story to the signed-in account. Set TMW_AI_TOOL.
    #[test]
    #[ignore = "sends a real prompt"]
    fn live_quiz() {
        let tool = Tool::parse(&std::env::var("TMW_AI_TOOL").unwrap()).unwrap();
        let text = "澪は海辺の町に引っ越してきた。灯台の明かりは三日前から消えている。隣に住む健太は、誰も直しに来ないと言った。町には、灯台守が幽霊を見たという噂があった。澪は笑ったが、健太は笑わなかった。彼は灯台のほうを見ようともしなかった。
翌朝、澪は一人で灯台へ向かった。扉には鍵がかかっていたが、中から足音が聞こえた。澪は急いで健太を呼びに戻った。健太の家には誰もいなかった。机の上には、錆びた鍵の跡だけが埃の中に残っていた。
澪が灯台に戻ると、扉は開いていた。螺旋階段の上で、健太が老人の肩を支えていた。「祖父なんです」と健太は言った。老人は灯台守だった。三日前に階段で足を痛めたが、町を追い出されるのを恐れて、誰にも言わないでくれと孫に頼んだのだ。幽霊の噂を流したのも健太だった。人が近づかなければ、祖父のことは知られない。
「でも、船は困っています」と澪は静かに言った。老人はしばらく黙っていたが、やがて油の缶を指さした。「重いぞ」。その夜、三人で明かりをともした。沖で汽笛が一度鳴った。老人は返事をするように帽子を取り、それから長いあいだ顔を上げなかった。";
        let folder = tempfile::tempdir().unwrap();
        let started = std::time::Instant::now();
        let chapter = Chapter { label: "第一章".into(), text: text.into(), questions: None };
        let (quiz, reply) = write(tool, &Options::load(tool, |_| None), "古い灯台", "", &chapter, &AtomicBool::new(false), &Arc::default(), folder.path()).unwrap();
        println!("{:.1?} {:?} {:?}", started.elapsed(), reply.model, reply.tokens);
        println!("{}", serde_json::to_string_pretty(&quiz).unwrap());
        assert_eq!(quiz.questions.len(), 5);
    }
}
