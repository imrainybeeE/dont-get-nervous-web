// Pure presentation diff: timestamps are supplied by the caller, so the hold
// can be advanced by a timer, a session update or a final snapshot.
import { LiveToken } from "../../../src/Rehearsal/index.ts";
import type { Visibility } from "../../../src/Memorise/index.ts";

export const MISS_HOLD_MS = 700;
export type WordKind = "pending" | "said" | "close" | "unclear" | "held" | "substituted" | "skipped";
export interface WordState {
  readonly index: number;
  readonly kind: WordKind;
  readonly target: "substituted" | "skipped" | undefined;
  readonly heard: string | undefined;
  readonly deadline: number | undefined;
  readonly display: Visibility;
  readonly hinted: boolean;
  readonly live: boolean;
}
export interface WordEvent {
  readonly kind: WordKind | "back-to-pending" | "live" | "hint";
  readonly word: WordState;
  readonly fresh: boolean;
  readonly healed: boolean;
}
export interface WordDiff {
  readonly words: ReadonlyMap<number, WordState>;
  readonly events: readonly WordEvent[];
  readonly nextDeadline: number | undefined;
}

function verdict(token: LiveToken): Exclude<WordKind, "held"> {
  switch (token.status.kind) {
    case "correct": return "said";
    case "approximate": return "close";
    default: return token.status.kind;
  }
}

export function diffWordState(previous: ReadonlyMap<number, WordState>, tokens: readonly LiveToken[],
  liveCursor: number, now: number, finished = false): WordDiff {
  const words = new Map<number, WordState>();
  const events: WordEvent[] = [];
  const ordered = [...tokens].sort((a, b) => a.index - b.index);
  const newest = ordered.reduce((max, token) => token.status.kind !== "pending" &&
    (previous.get(token.index)?.kind ?? "pending") === "pending" ? Math.max(max, token.index) : max, -1);
  let nextDeadline: number | undefined;
  for (const token of ordered) {
    const old = previous.get(token.index);
    const raw = verdict(token);
    const target = raw === "substituted" || raw === "skipped" ? raw : undefined;
    const heard = token.status.kind === "substituted" ? token.status.heard : undefined;
    let kind: WordKind = raw;
    let deadline: number | undefined;
    if (target && !finished) {
      if (old?.kind === "held") {
        if (now < (old.deadline ?? now) && newest <= token.index) {
          kind = "held";
          deadline = old.deadline;
        }
      } else if (old?.kind !== "substituted" && old?.kind !== "skipped") {
        kind = "held";
        deadline = now + MISS_HOLD_MS;
      }
    }
    if (deadline !== undefined) nextDeadline = Math.min(nextDeadline ?? deadline, deadline);
    const word: WordState = {
      index: token.index, kind, target, heard, deadline,
      display: LiveToken.display(token), hinted: token.hint !== undefined,
      live: !finished && token.index === liveCursor,
    };
    words.set(token.index, word);
    const fresh = kind !== "pending" && (old?.kind ?? "pending") === "pending";
    const healed = (old?.kind === "held" || old?.kind === "substituted" || old?.kind === "skipped") &&
      (kind === "said" || kind === "close" || kind === "unclear");
    if (!old || old.kind !== kind || old.heard !== heard && kind !== "held") {
      events.push({ kind: kind === "pending" && old ? "back-to-pending" : kind, word, fresh, healed });
    }
    if (old?.live !== word.live && (old || word.live)) events.push({ kind: "live", word, fresh: false, healed: false });
    if (old?.display !== word.display || old?.hinted !== word.hinted) {
      events.push({ kind: "hint", word, fresh: false, healed: false });
    }
  }
  for (const old of previous.values()) {
    if (!words.has(old.index)) events.push({
      kind: "back-to-pending", word: { ...old, kind: "pending", target: undefined, heard: undefined,
        deadline: undefined, live: false, hinted: false, display: "shown" }, fresh: false, healed: false,
    });
  }
  return { words, events, nextDeadline };
}
