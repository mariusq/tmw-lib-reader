import { useState, type ReactNode } from "react";
import type { Analysis } from "./useSentenceAnalysis";

function Part({ title, children }: { title: string; children: ReactNode }) {
  return <div><h3>{title}</h3>{children}</div>;
}

function Questions({ analysis, onAsk, onCancel }: { analysis: Analysis; onAsk: (question: string) => void; onCancel: () => void }) {
  const [question, setQuestion] = useState("");
  const { turns } = analysis;
  const waiting = turns.some(turn => turn.running);
  return (
    <div className="grid gap-4">
      {turns.map((turn, index) => (
        <div key={index} className="grid gap-2">
          <p className="sentence-question"><span className="sr-only">You asked: </span><span>{turn.question}</span></p>
          {turn.answer && <p className="whitespace-pre-wrap">{turn.answer}</p>}
          {turn.running && (
            <div className="flex items-center gap-3 text-sm">
              <span role="status">{turn.answer ? "Writing…" : "Asking the AI…"}</span>
              <button className="reader-control" onClick={onCancel}>Cancel</button>
            </div>
          )}
          {turn.error && (
            <div className="grid justify-items-start gap-2 text-sm">
              <p role="alert" className="whitespace-pre-wrap">{turn.error}</p>
              <button className="reader-control" onClick={() => onAsk(turn.question)}>Ask again</button>
            </div>
          )}
        </div>
      ))}
      <form className="flex items-center gap-2" onSubmit={(event) => {
        event.preventDefault();
        if (waiting || !question.trim()) return;
        onAsk(question.trim());
        setQuestion("");
      }}>
        <input className="dictionary-input flex-1" aria-label="Question about this passage" maxLength={1000}
          placeholder={turns.length ? "Ask something else…" : "Ask about this passage…"}
          value={question} onChange={(event) => setQuestion(event.target.value)} />
        <button className="reader-control" disabled={waiting || !question.trim()}>Ask</button>
      </form>
    </div>
  );
}

export function SentenceAnalysis({ analysis, onAsk, onCancel, onRetry }: {
  analysis: Analysis;
  onAsk: (question: string) => void;
  onCancel: () => void;
  onRetry: () => void;
}) {
  const { answer, running, error } = analysis;
  const { offset } = analysis.passage;
  const characters = [...analysis.passage.sentence];
  const end = offset + [...analysis.word].length;
  const word = answer.word;
  return (
    <section className="sentence-analysis" aria-label="AI sentence analysis" aria-busy={running}>
      <p lang="ja" className="text-lg">
        {characters.slice(0, offset).join("")}
        <strong className="underline underline-offset-4">{characters.slice(offset, end).join("")}</strong>
        {characters.slice(end).join("")}
      </p>
      {answer.translation && <p className="font-medium">{answer.translation}</p>}
      {answer.explanation && <p>{answer.explanation}</p>}
      {word?.form && (
        <Part title="Word">
          <p><span lang="ja" className="font-medium">{word.form}</span> <span lang="ja">{word.reading}</span> <span className="text-sm opacity-70">{word.type}</span></p>
          <p>{word.meaning}</p>
        </Part>
      )}
      {answer.context && <Part title="Context"><p>{answer.context}</p></Part>}
      {!!answer.breakdown?.length && (
        <Part title="Part by part">
          <dl>
            {answer.breakdown.map((part, index) => (
              <div key={index} className="contents">
                <dt lang="ja">{part.text}{part.reading && part.reading !== part.text && <span className="block text-xs opacity-70">{part.reading}</span>}</dt>
                <dd>{part.meaning}</dd>
              </div>
            ))}
          </dl>
        </Part>
      )}
      {!!answer.grammar?.length && (
        <Part title="Grammar">
          {answer.grammar.map((point, index) => (
            <p key={index} className="mt-1"><span lang="ja" className="font-medium">{point.pattern}</span> {point.explanation}</p>
          ))}
        </Part>
      )}
      {answer.nuance && <Part title="Nuance"><p>{answer.nuance}</p></Part>}
      {running && (
        <div className="flex items-center gap-3 text-sm">
          <span role="status">{answer.translation ? "Writing…" : "Asking the AI…"}</span>
          <button className="reader-control" onClick={onCancel}>Cancel</button>
        </div>
      )}
      {error && (
        <div className="grid justify-items-start gap-2 text-sm">
          <p role="alert" className="whitespace-pre-wrap">{error}</p>
          <button className="reader-control" onClick={onRetry}>Try again</button>
        </div>
      )}
      {!running && !error && <Questions analysis={analysis} onAsk={onAsk} onCancel={onCancel} />}
      {!running && !error && (
        <p className="text-xs opacity-60">
          {["AI answers can be wrong", analysis.model, analysis.tokens && `${analysis.tokens.toLocaleString()} tokens`].filter(Boolean).join(" · ")}
        </p>
      )}
    </section>
  );
}
