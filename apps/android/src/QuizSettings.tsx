import { useState } from "react";
import { QUIZ_COUNTS, QUIZ_OFFER_KEY, QUIZ_QUESTIONS_KEY, quizOffered, quizQuestions } from "./quizPreferences";

export default function QuizSettings() {
  const [offer, setOffer] = useState(quizOffered);
  const [questions, setQuestions] = useState(quizQuestions);
  return (
    <section className="rounded-xl border border-slate-700 p-4">
      <h2 className="font-semibold">Chapter quiz</h2>
      <label className="mt-3 flex min-h-12 items-center gap-3">
        <input type="checkbox" checked={offer} onChange={event => {
          localStorage.setItem(QUIZ_OFFER_KEY, String(event.target.checked));
          setOffer(event.target.checked);
        }} />
        Offer a quiz when a chapter ends
      </label>
      <label className="mt-2 flex items-center gap-3">
        Questions in a quiz
        <select className="control bg-slate-800" value={questions} onChange={event => {
          localStorage.setItem(QUIZ_QUESTIONS_KEY, event.target.value);
          setQuestions(Number(event.target.value));
        }}>
          {QUIZ_COUNTS.map(count => <option key={count} value={count}>{count}</option>)}
        </select>
      </label>
      <p className="mt-3 text-sm text-slate-400">
        Multiple-choice questions about what you have read, from easy to hard, without a score. Nothing is sent until you start a quiz.
        Your PC makes it with its own AI settings, so the PC app must be running. These two choices are for this phone.
      </p>
    </section>
  );
}
