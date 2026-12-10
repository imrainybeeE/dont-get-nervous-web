import { useLayoutEffect, useMemo, useRef } from "react";
import type { ScriptDocument } from "../../../src/ScriptModel/index.ts";
import type { LiveToken, RehearsalPhase } from "../../../src/Rehearsal/index.ts";
import { graphemes } from "../../../src/Support/Text.ts";
import { diffWordState, type WordState } from "./wordState.ts";
import { createWordMotion } from "./wordMotion.ts";
import "./words.css";

export interface ScriptSession {
  readonly tokens: readonly LiveToken[];
  readonly liveCursor: number;
  readonly phase?: RehearsalPhase;
  /** A drill: the words being practised; the rest of the script is dimmed. */
  readonly focus?: { readonly lowerBound: number; readonly upperBound: number } | undefined;
  subscribe(listener: () => void): () => void;
}
export interface ScriptViewProps {
  document: ScriptDocument;
  /** Supply the live session in rehearsal; omit it for ordinary reading. */
  session?: ScriptSession | undefined;
  onWordTap?: ((index: number) => void) | undefined;
}

type Part = { kind: "text"; text: string; start: number } |
  { kind: "cue"; text: string; start: number } |
  { kind: "word"; text: string; start: number; index: number; spoken: string };
type Block = { kind: "heading"; key: string; text: string } |
  { kind: "paragraph"; key: string; text: string; parts: Part[] };

/** Use the backend's UTF-16 ranges, not another tokenizer: cues, Chinese,
 *  contractions, punctuation and numbers must keep the same token identities. */
export function scriptBlocks(document: ScriptDocument): Block[] {
  const blocks: Block[] = [];
  const body = document.body;
  for (const section of document.sections) {
    if (section.title !== undefined) blocks.push({ kind: "heading", key: "h" + section.index, text: section.title });
    for (const paragraph of document.paragraphs.slice(section.paragraphRange.lowerBound, section.paragraphRange.upperBound)) {
      const parts: Part[] = [];
      let cursor = paragraph.utf16Range.lowerBound;
      const end = paragraph.utf16Range.upperBound;
      const cues = document.cues.filter(c => c.lowerBound < end && c.upperBound > cursor);
      const tokens = document.tokens.slice(paragraph.tokenRange.lowerBound, paragraph.tokenRange.upperBound);
      function plain(stop: number) {
        for (const cue of cues) {
          if (cue.upperBound <= cursor || cue.lowerBound >= stop) continue;
          const start = Math.max(cursor, cue.lowerBound);
          if (start > cursor) parts.push({ kind: "text", start: cursor, text: body.slice(cursor, start) });
          const finish = Math.min(stop, cue.upperBound);
          parts.push({ kind: "cue", start, text: body.slice(start, finish) });
          cursor = finish;
        }
        if (stop > cursor) parts.push({ kind: "text", start: cursor, text: body.slice(cursor, stop) });
        cursor = stop;
      }
      for (let i = 0; i < tokens.length; i++) {
        const token = tokens[i]!;
        const range = token.utf16Range;
        const opening = /[“‘"'(\[「『]/u;
        let start = range.lowerBound, stop = range.upperBound;
        const priorCue = cues.filter(c => c.upperBound <= start).at(-1);
        const lower = Math.max(cursor, priorCue?.upperBound ?? cursor);
        while (start > lower && opening.test(body[start - 1]!)) start--;
        const next = tokens[i + 1]?.utf16Range.lowerBound ?? end;
        const nextCue = cues.find(c => c.lowerBound >= stop);
        let limit = Math.min(next, nextCue?.lowerBound ?? end);
        if (i < tokens.length - 1) while (limit > stop && opening.test(body[limit - 1]!)) limit--;
        for (const char of graphemes(body.slice(stop, limit))) {
          if (/^[\s\p{L}\p{N}]/u.test(char)) break;
          stop += char.length;
        }
        plain(start);
        parts.push({ kind: "word", start, index: token.index, spoken: token.text, text: body.slice(start, stop) });
        cursor = stop;
      }
      plain(end);
      blocks.push({ kind: "paragraph", key: "p" + paragraph.index, text: document.text(paragraph.utf16Range), parts });
    }
  }
  return blocks;
}

export function ScriptView({ document, session, onWordTap }: ScriptViewProps) {
  const col = useRef<HTMLDivElement>(null);
  const blocks = useMemo(() => scriptBlocks(document), [document]);
  const rehearsing = session !== undefined;
  const focus = session?.focus;
  useLayoutEffect(() => {
    const element = col.current;
    if (!element || !session) return;
    const motion = createWordMotion(element);
    let previous: ReadonlyMap<number, WordState> = new Map();
    let timer: ReturnType<typeof setTimeout> | undefined;
    let active = true;
    const update = () => {
      if (!active) return;
      clearTimeout(timer);
      const now = performance.now();
      const diff = diffWordState(previous, session.tokens, session.liveCursor, now, session.phase === "finished");
      previous = diff.words;
      motion.apply(diff.events, session.phase === "finished");
      if (diff.nextDeadline !== undefined) timer = setTimeout(update, Math.max(0, diff.nextDeadline - now));
    };
    const unsubscribe = session.subscribe(update);
    update();
    return () => {
      active = false;
      unsubscribe();
      clearTimeout(timer);
      motion.stop();
    };
  }, [blocks, session]);
  return <div ref={col} id="col" className="col" lang={document.language}
    data-mode={rehearsing ? "rehearse" : "read"}>
    {blocks.map(block => block.kind === "heading" ? <h3 key={block.key}>{block.text}</h3> :
      <p key={block.key}>{!rehearsing ? block.text : block.parts.map(part => {
        if (part.kind === "cue") return <span className="word-cue" key={part.start}>{part.text}</span>;
        if (part.kind === "text") return part.text;
        const outside = focus && (part.index < focus.lowerBound || part.index >= focus.upperBound);
        return <span className={outside ? "w pending w-outside" : "w pending"} key={part.start} data-word-index={part.index} data-spoken={part.spoken}
          onClick={onWordTap ? () => onWordTap(part.index) : undefined}>
          {graphemes(part.text).map((letter, i) => <span className="l" key={i} aria-hidden="true">{letter}</span>)}
          <span className="word-accessible">{part.text}</span>
        </span>;
      })}</p>)}
    {rehearsing && <span className="caret" aria-hidden="true" />}
  </div>;
}
