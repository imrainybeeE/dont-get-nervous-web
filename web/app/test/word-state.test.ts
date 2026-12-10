import { describe, expect, it } from "vitest";
import { diffWordState, MISS_HOLD_MS, type WordDiff } from "../src/script/wordState.ts";
import { scriptBlocks } from "../src/script/ScriptView.tsx";
import { ScriptDocument } from "../../src/ScriptModel/index.ts";
import type { LiveToken } from "../../src/Rehearsal/index.ts";
import { TokenStatus } from "../../src/ScriptTracking/index.ts";

const token = (index: number, status = TokenStatus.pending, extra: Partial<LiveToken> = {}): LiveToken =>
  ({ index, status, visibility: "shown", ...extra });
const diff = (old: WordDiff | undefined, tokens: LiveToken[], cursor = 0, now = 0, finished = false) =>
  diffWordState(old?.words ?? new Map(), tokens, cursor, now, finished);

describe("script word events", () => {
  it("lands said, approximate and unclear words and updates the live cursor without replaying unchanged words", () => {
    const start = diff(undefined, [token(0), token(1), token(2), token(3)]);
    expect(start.events.find(e => e.kind === "live")?.word.index).toBe(0);
    const tokens = [token(0, TokenStatus.correct), token(1, TokenStatus.approximate), token(2, TokenStatus.unclear), token(3)];
    const next = diff(start, tokens, 3);
    expect(next.events.filter(e => e.fresh).map(e => e.kind)).toEqual(["said", "close", "unclear"]);
    expect(next.events.filter(e => e.kind === "live").map(e => [e.word.index, e.word.live])).toEqual([[0, false], [3, true]]);
    expect(diff(next, tokens, 3, 50).events).toEqual([]);
  });
  it("holds a substitution until 700ms, preserving the latest heard text", () => {
    const start = diff(undefined, [token(0, TokenStatus.substituted("afternoon"))], 1, 10);
    expect(start.words.get(0)?.kind).toBe("held");
    expect(start.nextDeadline).toBe(10 + MISS_HOLD_MS);
    const held = diff(start, [token(0, TokenStatus.substituted("evening"))], 1, 709);
    expect(held.events).toEqual([]);
    const red = diff(held, [token(0, TokenStatus.substituted("evening"))], 1, 710);
    expect(red.events.map(e => [e.kind, e.word.heard])).toEqual([["substituted", "evening"]]);
    expect(red.nextDeadline).toBeUndefined();
  });
  it("flips a previously held skip when a later word lands, but holds simultaneous new misses", () => {
    const start = diff(undefined, [token(0, TokenStatus.skipped), token(1), token(2)], 1);
    const next = diff(start, [token(0, TokenStatus.skipped), token(1, TokenStatus.substituted("x")), token(2, TokenStatus.correct)], 3, 20);
    expect(next.events.find(e => e.kind === "skipped")?.word.index).toBe(0);
    expect(next.words.get(1)?.kind).toBe("held");
    expect(next.nextDeadline).toBe(720);
  });
  it("heals a held or red error, retracts to pending and starts a new hold after restart", () => {
    const a = diff(undefined, [token(0, TokenStatus.skipped)], 1);
    const b = diff(a, [token(0, TokenStatus.correct)], 1, 100);
    expect(b.events.find(e => e.kind === "said")?.healed).toBe(true);
    const c = diff(b, [token(0)], 0, 200);
    expect(c.events.some(e => e.kind === "back-to-pending")).toBe(true);
    const d = diff(c, [token(0, TokenStatus.skipped)], 1, 300);
    expect(diff(d, [token(0, TokenStatus.skipped)], 1, 700).words.get(0)?.kind).toBe("held");
    const red = diff(d, [token(0, TokenStatus.skipped)], 1, 1000);
    expect(diff(red, [token(0, TokenStatus.correct)], 1, 1001).events[0]?.healed).toBe(true);
  });
  it("uses actual hint visibility, retracts hints, and flushes the last hold on finish", () => {
    const a = diff(undefined, [token(0, TokenStatus.pending, { visibility: "hidden" }), token(1)]);
    const b = diff(a, [token(0, TokenStatus.pending, { visibility: "hidden", hint: 1 }), token(1)]);
    expect(b.events.find(e => e.kind === "hint")?.word.display).toBe("initial");
    const c = diff(b, [token(0, TokenStatus.pending, { visibility: "hidden", hint: 2 }), token(1)]);
    expect(c.events.find(e => e.kind === "hint")?.word.display).toBe("shown");
    const d = diff(c, [token(0, TokenStatus.pending, { visibility: "hidden" }), token(1, TokenStatus.skipped)], 2);
    expect(d.events.find(e => e.kind === "hint")?.word.hinted).toBe(false);
    expect(diff(d, [token(0), token(1, TokenStatus.skipped)], 2, 10, true).words.get(1)?.kind).toBe("skipped");
  });
  it.each([["en", "# Opening\n“Good morning,” (pause) judges. $12.50"], ["ms", "Selamat pagi [jeda] semua."], ["zh", "大家好！（停顿）欢迎。"] ] as const)(
    "preserves %s text and uses exact backend token indices", (language, body) => {
      const document = new ScriptDocument(body, language);
      const paragraphs = scriptBlocks(document).filter(b => b.kind === "paragraph");
      expect(paragraphs.flatMap(p => p.parts.filter(part => part.kind === "word").map(part => part.index))).toEqual(document.tokens.map(t => t.index));
      for (const p of paragraphs) expect(p.parts.map(part => part.text).join("")).toBe(p.text);
      expect(paragraphs.flatMap(p => p.parts).some(p => p.kind === "cue")).toBe(true);
    });
});
