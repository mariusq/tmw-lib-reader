import { useState } from "react";
import type { QuizScopes, ReadChapter } from "./chapterText";
import type { useChapterQuiz } from "./useChapterQuiz";

const nameOf = (chapter: ReadChapter) => chapter.label || "this section";

/** Shown when a chapter ends. Nothing is sent before the click. */
export function QuizOffer({ chapter, onAccept, onDismiss }: { chapter: ReadChapter; onAccept: () => void; onDismiss: () => void }) {
  return (
    <div role="status" className="quiz-offer">
      <span>Finished <bdi>{nameOf(chapter)}</bdi>. Check what you understood?</span>
      <button className="reader-control" onClick={onAccept}>✦ Take a quick quiz</button>
      <button className="reader-control" onClick={onDismiss}>Not now</button>
    </div>
  );
}

const COUNTS = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 15, 20];

/** Chooses what the quiz covers. Everything offered here has been read. */
function QuizSetup({ scopes, questions, onStart }: {
  scopes: QuizScopes;
  questions: number;
  onStart: (chapter: ReadChapter, questions: number) => void;
}) {
  const { current, previous, chapters } = scopes;
  const [scope, setScope] = useState(current?.complete || !previous ? "current" : "previous");
  const [from, setFrom] = useState(0);
  const [count, setCount] = useState(questions);
  const several = !!current && chapters.length > 1;
  const chosen = scope === "current" ? current : scope === "previous" ? previous : scopes.upToHere(scope === "all" ? 0 : from);
  const choice = (id: string, title: string, detail?: string) => (
    <label className="quiz-scope">
      <input type="radio" name="quiz-scope" checked={scope === id} onChange={() => setScope(id)} />
      <span>{title}{detail && <span className="quiz-scope-detail"><bdi>{detail}</bdi></span>}</span>
    </label>
  );
  return (
    <form className="quiz-setup" onSubmit={event => { event.preventDefault(); if (chosen) onStart(chosen, count); }}>
      <fieldset>
        <legend>What to ask about</legend>
        {current && choice("current", current.complete ? "This chapter" : "This chapter, up to this page", current.label)}
        {previous && choice("previous", "The previous chapter", previous.label)}
        {several && choice("all", "Everything up to this page")}
        {several && chapters.length > 2 && choice("from", "From a chapter up to this page")}
        {scope === "from" && (
          <select className="reader-control" aria-label="Start from" value={from} onChange={event => setFrom(Number(event.target.value))}>
            {chapters.map(chapter => <option key={chapter.index} value={chapter.index}>{chapter.label || `Section ${chapter.index + 1}`}</option>)}
          </select>
        )}
      </fieldset>
      <label className="quiz-count">
        Questions
        <select className="reader-control" value={count} onChange={event => setCount(Number(event.target.value))}>
          {[...new Set([...COUNTS, questions])].sort((a, b) => a - b).map(value => <option key={value} value={value}>{value}</option>)}
        </select>
      </label>
      {(scope === "all" || scope === "from") && <p className="text-xs opacity-70">A long part uses more of your plan, and the answer takes longer.</p>}
      <button type="submit" className="reader-control" disabled={!chosen}>✦ Start quiz</button>
    </form>
  );
}

export function ChapterQuiz({ quiz: { state, start, cancel, pick, show }, scopes, questions }: {
  quiz: ReturnType<typeof useChapterQuiz>;
  /** What can be asked about from the current page; undefined while it is looked up. */
  scopes: QuizScopes | null | undefined;
  /** How many questions the settings ask for. */
  questions: number;
}) {
  const question = state?.questions[state.at];
  const answered = !!state && state.at in state.picks;
  const picked = state?.picks[state.at];
  const last = !!state && !state.running && state.at === state.questions.length - 1;
  return (
    <section aria-label="Chapter quiz" aria-busy={state?.running ?? false}>
      <h2 className="text-lg font-semibold">Chapter quiz</h2>
      {state && <p className="mt-1 text-sm opacity-70"><bdi>{nameOf(state.chapter)}</bdi>{!state.chapter.complete && ", up to the page you were on"}</p>}
      {!state && <p className="mt-2 text-sm opacity-70">
        A few multiple-choice questions, from easy to hard, to check whether you understood what you read. There is no score.
        The AI gets the part you choose and nothing after the page you are on.
      </p>}
      {state?.error && <p role="alert" className="mt-3 whitespace-pre-wrap text-sm">{state.error}</p>}
      {state?.running && (
        <div className="mt-4 flex items-center gap-3 text-sm">
          <span role="status">{state.questions.length ? "Writing more questions…" : "The AI is reading…"}</span>
          <button className="reader-control" onClick={cancel}>Cancel</button>
        </div>
      )}
      {question && (
        <div className="quiz-question">
          <p className="text-xs opacity-70">Question {state.at + 1}{!state.running && ` of ${state.questions.length}`}</p>
          <h3>{question.question}</h3>
          <div className="quiz-options" role="group" aria-label="Answers">
            {[...question.options, null].map(option => {
              const right = answered && option === question.answer;
              const wrong = answered && option !== null && option === picked && !right;
              return (
                <button key={option ?? ""} type="button" disabled={answered} aria-pressed={answered ? option === picked : undefined}
                  className={`quiz-option ${right ? "quiz-right" : wrong ? "quiz-wrong" : ""} ${option === null ? "quiz-unknown" : ""}`}
                  onClick={() => pick(option)}>
                  <span>{option ?? "I don't know"}</span>
                  {right && <span className="quiz-mark">✓ Correct answer</span>}
                  {wrong && <span className="quiz-mark">✗ Your answer</span>}
                </button>
              );
            })}
          </div>
          {answered && (
            <div role="status" className="quiz-explanation">
              <p className="font-semibold">{picked === question.answer ? "That's right." : picked === null ? "Here is the answer." : "Not quite."}</p>
              {question.explanation && <p>{question.explanation}</p>}
              {question.quote && <blockquote lang="ja">{question.quote}</blockquote>}
            </div>
          )}
          <div className="mt-4 flex flex-wrap gap-2">
            {state.at > 0 && <button className="reader-control" onClick={() => show(state.at - 1)}>Previous question</button>}
            {answered && !last && <button className="reader-control" disabled={!state.questions[state.at + 1]} onClick={() => show(state.at + 1)}>
              {state.questions[state.at + 1] ? "Next question" : "Next question is being written…"}
            </button>}
          </div>
          {answered && last && <p className="mt-4 text-sm">That was the last question.</p>}
        </div>
      )}
      {!state?.running && scopes && (state?.questions.length ? (
        <details className="mt-5">
          <summary className="reader-control">New quiz</summary>
          <QuizSetup scopes={scopes} questions={questions} onStart={(chapter, count) => void start(chapter, count)} />
        </details>
      ) : <QuizSetup scopes={scopes} questions={questions} onStart={(chapter, count) => void start(chapter, count)} />)}
      {!state?.running && scopes === null && <p className="mt-4 text-sm">Your place in the book could not be read. Turn a page and open the quiz again.</p>}
      {!!state?.questions.length && !state.running && (
        <p className="mt-4 text-xs opacity-60">
          {["AI questions can be wrong", state.model, state.tokens && `${state.tokens.toLocaleString()} tokens`].filter(Boolean).join(" · ")}
        </p>
      )}
    </section>
  );
}
