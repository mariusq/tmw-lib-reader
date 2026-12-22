import type { Recap, RecapState } from "./useStorySoFar";

export function StorySoFar({ state, onStart, onCancel }: { state: RecapState | null; onStart: () => void; onCancel: () => void }) {
  const { recap, running, error } = state ?? { recap: {} as Recap, running: false, error: undefined };
  const started = !!(recap.recent || recap.story?.length);
  return (
    <section aria-label="Story so far" aria-busy={running}>
      <h2 className="text-lg font-semibold">Story so far</h2>
      <p className="mt-2 text-sm opacity-70">
        A reminder of what has happened, up to the page you are on. The AI gets the whole text before this page and nothing after it.
        Far into a long book that uses about as much of your plan as a Full report.
      </p>
      {running ? (
        <div className="mt-4 flex items-center gap-3 text-sm">
          <span role="status">{started ? "Writing…" : "The AI is reading. This can take a minute or more…"}</span>
          <button className="reader-control" onClick={onCancel}>Cancel</button>
        </div>
      ) : (
        <button className="reader-control mt-4" onClick={onStart}>✦ {error ? "Try again" : state ? "Write again for this page" : "Write recap"}</button>
      )}
      {error && <p role="alert" className="mt-3 whitespace-pre-wrap text-sm">{error}</p>}
      {started && (
        <div className="sentence-analysis">
          {recap.recent && <div><h3>Just before this page{state?.percent != null && ` (≈ ${state.percent.toFixed(1)}%)`}</h3><p>{recap.recent}</p></div>}
          {!!recap.story?.length && <div><h3>The story</h3>{recap.story.map((part, index) => <p key={index} className="mb-2">{part}</p>)}</div>}
          {!!recap.people?.length && (
            <div>
              <h3>People</h3>
              <dl>
                {recap.people.map((person, index) => (
                  <div key={index} className="contents">
                    <dt lang="ja">{person.name}{person.reading && person.reading !== person.name && <span className="block text-xs opacity-70">{person.reading}</span>}</dt>
                    <dd>{person.description}</dd>
                  </div>
                ))}
              </dl>
            </div>
          )}
          {!!recap.open?.length && <div><h3>Still open</h3><ul className="list-disc pl-5">{recap.open.map((item, index) => <li key={index}>{item}</li>)}</ul></div>}
          {!running && (
            <p className="text-xs opacity-60">
              {["AI answers can be wrong", state?.model, state?.tokens && `${state.tokens.toLocaleString()} tokens`].filter(Boolean).join(" · ")}
            </p>
          )}
        </div>
      )}
    </section>
  );
}
