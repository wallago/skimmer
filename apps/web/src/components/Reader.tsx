import { type PointerEvent, useEffect, useRef, useState } from "react";
import { type Briefing, titleOf } from "../api";
import { swipeAction } from "../swipe";

/** How long the slide out takes: matches `.reader`'s transition in `index.css`. */
const SLIDE_OUT_MS = 200;

/**
 * One briefing, full page. Reaching its end calls `onFinished` once, which
 * marks it finished. Swiping right slides it away and calls `onBack`.
 */
export function Reader({
  briefing,
  onBack,
  onFinished,
}: {
  briefing: Briefing;
  onBack: () => void;
  onFinished: () => void;
}) {
  const end = useRef<HTMLDivElement>(null);
  const finished = briefing.status === "finished";

  useEffect(() => {
    const node = end.current;
    if (finished || !node || typeof IntersectionObserver === "undefined") return;
    const observer = new IntersectionObserver((entries) => {
      if (entries.some((entry) => entry.isIntersecting)) {
        observer.disconnect();
        onFinished();
      }
    });
    observer.observe(node);
    return () => observer.disconnect();
  }, [finished, onFinished]);

  // The swipe back: the page follows the finger right, then slides out or snaps back.
  const start = useRef<{ x: number; y: number } | null>(null);
  const [dx, setDx] = useState(0);
  const [leaving, setLeaving] = useState(false);

  useEffect(() => {
    if (!leaving) return;
    const timer = setTimeout(onBack, SLIDE_OUT_MS);
    return () => clearTimeout(timer);
  }, [leaving, onBack]);

  const down = (event: PointerEvent) => {
    if (!leaving) start.current = { x: event.clientX, y: event.clientY };
  };
  const move = (event: PointerEvent) => {
    const from = start.current;
    if (!from) return;
    const moveX = event.clientX - from.x;
    // Mostly vertical is a scroll: leave the page where it is. It never goes left.
    if (Math.abs(moveX) > 2 * Math.abs(event.clientY - from.y)) setDx(Math.max(0, moveX));
  };
  const up = (event: PointerEvent) => {
    const from = start.current;
    start.current = null;
    if (from && swipeAction(event.clientX - from.x, event.clientY - from.y) === "read") {
      setLeaving(true);
    }
    setDx(0);
  };

  const source = (id: number) => briefing.sources.find((s) => s.id === id);
  // An empty digest would show as an empty box.
  const paragraphs = briefing.digest.split("\n\n").filter((p) => p.trim());

  return (
    <article
      className={dx ? "reader dragging" : "reader"}
      style={{
        transform: leaving ? "translateX(100%)" : dx ? `translateX(${dx}px)` : undefined,
      }}
      onPointerDown={down}
      onPointerMove={move}
      onPointerUp={up}
      onPointerCancel={() => {
        start.current = null;
        setDx(0);
      }}
    >
      <button type="button" className="back" onClick={onBack}>
        ‹ Back
      </button>
      <p className="topic">
        {briefing.topic} · {briefing.day}
      </p>
      <h1>{titleOf(briefing)}</h1>
      {briefing.summary && <p className="lede">{briefing.summary}</p>}
      {paragraphs.map((paragraph) => (
        <p className="digest" key={paragraph}>
          {paragraph}
        </p>
      ))}
      {briefing.highlights.length > 0 && <h2>Highlights</h2>}
      <ul>
        {briefing.highlights.map((h) => (
          <li className="hl" key={h.headline}>
            <b>{h.headline}</b>
            <p>{h.detail}</p>
            <span className="meta">
              {h.entry_ids.map((id) => {
                const s = source(id);
                return s ? (
                  <a className="tag" key={id} href={s.url} target="_blank" rel="noreferrer">
                    {s.feed}
                  </a>
                ) : null;
              })}
            </span>
          </li>
        ))}
      </ul>
      <details>
        <summary>Sources: {briefing.scanned} entries</summary>
        <ul>
          {briefing.sources.map((s) => (
            <li key={s.id}>
              <a href={s.url} target="_blank" rel="noreferrer">
                {s.title}
              </a>{" "}
              <span className="muted">{s.feed}</span>
            </li>
          ))}
        </ul>
      </details>
      <div ref={end} className={finished ? "end done" : "end"}>
        {finished ? "✓ Finished" : "Scroll to the end to finish"}
      </div>
    </article>
  );
}
