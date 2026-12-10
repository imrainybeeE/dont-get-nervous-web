import { useMemo, useRef, useState } from "react";
import type { RehearsalSession } from "../../../../src/Rehearsal/index.ts";
import { ScriptDocument, type Script } from "../../../../src/ScriptModel/index.ts";
import { Button } from "../../components/Button.tsx";
import { Blackout, useBlackoutKey, type BlackoutOutcome, type SheetMark } from "../Blackout.tsx";
import { createDemoSession } from "./demoSession.ts";
import "./demo.css";

type Block = { kind: "heading"; text: string } | { kind: "paragraph"; parts: (string | { index: number; text: string })[] };

/** The script as headings and paragraphs, each word a span the take's marks can find by token index. */
function blocks(document: ScriptDocument): Block[] {
  const text = document.body, tokens = document.tokens;
  const result: Block[] = [];
  let offset = 0, next = 0;
  for (const raw of text.split("\n")) {
    const start = offset, end = offset + raw.length;
    offset = end + 1;
    const trimmed = raw.trim();
    if (!trimmed) continue;
    if (trimmed.startsWith("#")) { result.push({ kind: "heading", text: trimmed.replace(/^#+\s*/, "") }); continue; }
    const parts: Block & { kind: "paragraph" } = { kind: "paragraph", parts: [] };
    let cursor = start;
    while (next < tokens.length && tokens[next]!.utf16Range.lowerBound < end) {
      const range = tokens[next]!.utf16Range;
      if (range.lowerBound >= start) {
        parts.parts.push(text.slice(cursor, range.lowerBound), { index: next, text: text.slice(range.lowerBound, range.upperBound) });
        cursor = range.upperBound;
      }
      next++;
    }
    parts.parts.push(text.slice(cursor, end));
    result.push(parts);
  }
  return result;
}

function summaryOf({ result, fromMemory, wordCount }: BlackoutOutcome): string {
  const { restarts, hintsUsed } = result.report;
  const parts = [`${fromMemory} of ${wordCount} words from memory`];
  if (restarts) parts.push(`${restarts} ${restarts === 1 ? "restart" : "restarts"}`);
  if (hintsUsed) parts.push(`${hintsUsed} ${hintsUsed === 1 ? "hint" : "hints"}`);
  return `Last take: ${parts.join(", ")}`;
}

declare global { interface Window { startDemo?: () => void; blackout?: { readonly session: RehearsalSession | undefined } } }

/** The sheet the light returns to, with a Blackout button: shows the component on a demo take, no microphone. */
export function BlackoutDemo({ script, speed, sparks, hints }: { script: Script; speed: number; sparks: boolean; hints: boolean }) {
  const document = useMemo(() => new ScriptDocument(script), [script]);
  const content = useMemo(() => blocks(document), [document]);
  const [session, setSession] = useState<RehearsalSession | undefined>(undefined);
  const [light, setLight] = useState<HTMLElement | null>(null);
  const [marks, setMarks] = useState<ReadonlyMap<number, { mark: SheetMark; order: number }>>(new Map());
  const [summary, setSummary] = useState<string | undefined>(undefined);
  const button = useRef<HTMLButtonElement>(null);

  // The marks clear while the room is dark, so the next take's marks draw in again as the light returns.
  const enter = () => { if (!session) { if (light) delete light.dataset.recovering; setMarks(new Map()); setSession(createDemoSession(script, { speed, hints })); } };
  useBlackoutKey(enter, !session);
  window.startDemo = enter;
  window.blackout = { session };

  const finish = (outcome: BlackoutOutcome) => {
    setMarks(new Map(outcome.marks.map((mark, order) => [mark.index, { mark, order }])));
    setSummary(summaryOf(outcome));
  };

  return (
    <>
      <main ref={setLight} className="bo-demo">
        <header className="bo-demo-bar">
          <span className="bo-demo-title">{script.title}</span>
          <Button ref={button} variant="primary" aria-keyshortcuts="B" onClick={enter}>Blackout<kbd className="bo-demo-kbd">B</kbd></Button>
        </header>
        <article className="bo-demo-sheet" lang={script.language === "zh" ? "zh-Hans" : script.language}>
          {summary && <p className="bo-demo-summary">{summary}</p>}
          {content.map((block, i) => block.kind === "heading" ? <h2 key={i}>{block.text}</h2> : (
            <p key={i}>{block.parts.map((part, j) => {
              if (typeof part === "string") return part;
              const marked = marks.get(part.index);
              return <span key={j} className={`bo-demo-tok${marked ? ` ${marked.mark.kind}` : ""}`}
                style={marked ? { transitionDelay: `${marked.order * 30}ms` } : undefined}
                title={marked?.mark.heard ? `You said "${marked.mark.heard}"` : undefined}>{part.text}</span>;
            })}</p>
          ))}
        </article>
      </main>
      {session && <Blackout session={session} recede={light} sparks={sparks} onFinish={finish}
        onRecoverStart={() => { if (light) light.dataset.recovering = "true"; }}
        onExit={() => { button.current?.focus(); setSession(undefined); }} onStartOver={() => setSession(createDemoSession(script, { speed, hints }))} />}
    </>
  );
}
