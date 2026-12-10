import type { ScriptDocument, ScriptToken } from "../ScriptModel/index.ts";
import type { TokenStatus } from "../ScriptTracking/index.ts";
import { indices, isEmpty } from "../Support/Range.ts";
import { HintLevel, MasterySnapshot, type FadeSettings, type HintRecord, type TokenOutcome, type Visibility } from "./Types.ts";

/** The fading rules: how each word looks given its mastery, how a take is graded, and how grades change mastery. */
export const FadeEngine = {
  visibility(document: ScriptDocument, mastery: MasterySnapshot, settings: FadeSettings): Visibility[] {
    const streaks = aligned(mastery, document).tokens.map((token) => token.cleanStreak);
    const result = document.tokens.map((token) => level(token, streaks[token.index]!, settings));
    for (const { tokenRange } of document.sentences) {
      if (isEmpty(tokenRange)) continue;
      const tokens = indices(tokenRange);
      if (settings.style === "wholeLines") {
        const weakest = tokens.reduce((minimum, index) => Math.min(minimum, streaks[index]!), Infinity);
        const shared = level(document.tokens[tokenRange.lowerBound]!, weakest, settings);
        for (const index of tokens) result[index] = shared;
      }
      if (settings.keepSentenceStarts && tokens.slice(1).some((index) => result[index] !== "hidden")) {
        result[tokenRange.lowerBound] = "shown";
      }
    }
    return result;
  },

  /** Grades one take. Tokens from `reachedTokenCount` on were never reached. */
  outcomes(statuses: readonly TokenStatus[], hints: readonly HintRecord[], reachedTokenCount: number): TokenOutcome[] {
    const strongestHint = new Map<number, HintLevel>();
    for (const hint of hints) {
      const previous = strongestHint.get(hint.tokenIndex);
      if (previous === undefined || hint.level > previous) strongestHint.set(hint.tokenIndex, hint.level);
    }
    return statuses.map((status, index) => {
      if (index >= reachedTokenCount) return "notReached";
      switch (status.kind) {
        case "correct":
        case "approximate":
          switch (strongestHint.get(index)) {
            case undefined: return "clean";
            case HintLevel.initial: return "hintedInitial";
            case HintLevel.full: return "hintedFull";
          }
        case "unclear": return "unclear";
        case "substituted":
        case "skipped":
        case "pending": return "missed";
      }
    });
  },

  applying(outcomes: readonly TokenOutcome[], mastery: MasterySnapshot, document: ScriptDocument, settings: FadeSettings): MasterySnapshot {
    const result = MasterySnapshot.make(aligned(mastery, document));
    for (const [index, outcome] of outcomes.entries()) {
      if (index >= result.tokens.length || outcome === "notReached") continue;
      const token = result.tokens[index]!;
      switch (outcome) {
        case "clean":
          token.cleanStreak += 1;
          token.cleanTotal += 1;
          break;
        case "hintedInitial":
        case "hintedFull":
        case "missed":
          token.cleanStreak = streakAfterSlip(token.cleanStreak, document.tokens[index]!, settings);
          if (outcome === "missed") token.missTotal += 1;
          else token.hintTotal += 1;
          break;
        case "unclear": break;
      }
      token.lastOutcome = outcome;
    }
    result.rounds += 1;
    return result;
  },

  /** Share of the script's words that are fully hidden, from 0 to 1. */
  memorised(document: ScriptDocument, mastery: MasterySnapshot, settings: FadeSettings): number {
    const visibility = FadeEngine.visibility(document, mastery, settings);
    return visibility.length === 0 ? 0 : visibility.filter((value) => value === "hidden").length / visibility.length;
  },
};

/** A word's own fade level, before sentence-wide rules (`wholeLines`, `keepSentenceStarts`). */
export function level(token: ScriptToken, streak: number, settings: FadeSettings): Visibility {
  const extra = extraRounds(token, settings);
  if (streak >= settings.cleanRoundsToHidden + extra) return "hidden";
  if (settings.style !== "wordsVanish" && streak >= settings.cleanRoundsToInitial + extra) return "initial";
  return "shown";
}

function extraRounds(token: ScriptToken, settings: FadeSettings): number {
  return settings.style === "keyWordsLast" && token.isContentWord ? 1 : 0;
}

function streakAfterSlip(streak: number, token: ScriptToken, settings: FadeSettings): number {
  switch (settings.onMiss) {
    case "showAgain": return 0;
    case "stepBack": {
      const wasHidden = level(token, streak, settings) === "hidden";
      const oneStepBack = Math.min(settings.cleanRoundsToInitial, settings.cleanRoundsToHidden - 1);
      return wasHidden ? Math.max(0, oneStepBack) + extraRounds(token, settings) : 0;
    }
  }
}

/** Mastery recorded for another revision says nothing about this text, so it counts as fresh. */
function aligned(mastery: MasterySnapshot, document: ScriptDocument): MasterySnapshot {
  if (mastery.revision !== document.revision || mastery.tokens.length !== document.tokens.length) return MasterySnapshot.fresh(document);
  return mastery;
}
