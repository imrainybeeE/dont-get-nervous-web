import { HintLevel, type MasterySnapshot, type Visibility } from "../Memorise/index.ts";
import type { DrillPass, TakeDetail, TakeReport } from "../RehearsalAnalysis/index.ts";
import { TokenStatus } from "../ScriptTracking/index.ts";
import type { Range } from "../Support/Range.ts";

export type RehearsalPhase = "ready" | "listening" | "paused" | "finished";

export interface LiveToken {
  readonly index: number;
  readonly status: TokenStatus;
  /** How the word looked when the take started. */
  readonly visibility: Visibility;
  /** The strongest hint given for this word (in a drill: in the current pass). */
  readonly hint?: HintLevel | undefined;
}

export const LiveToken = {
  id(token: LiveToken): number {
    return token.index;
  },
  /** What to draw: the starting visibility, opened up by any hint. */
  display(token: LiveToken): Visibility {
    switch (token.hint) {
      case HintLevel.full:
        return "shown";
      case HintLevel.initial:
        return token.visibility === "hidden" ? "initial" : token.visibility;
      case undefined:
        return token.visibility;
    }
  },
  /** Value equality. */
  equals(a: LiveToken, b: LiveToken): boolean {
    return a.index === b.index && TokenStatus.equals(a.status, b.status) && a.visibility === b.visibility && a.hint === b.hint;
  },
};

/** Timed runs: how the speaker is doing against the target duration. */
export interface PaceStatus {
  readonly target: number;
  /** When a speaker exactly on target would reach the live cursor: target × share of characters before it. */
  readonly expectedElapsed: number;
  /** Expected minus actual elapsed time. Positive means ahead of time. */
  readonly aheadBy: number;
  /** Elapsed time ÷ share of characters said: the finish time at the current speed. Undefined before the first word. */
  readonly projectedTotal?: number | undefined;
}

/** Drills: the passes through the range so far. */
export interface DrillProgress {
  readonly range: Range;
  readonly needed: number;
  readonly passes: readonly DrillPass[];
  readonly cleanStreak: number;
  /** True from the first time the clean streak reaches `needed`; later passes don't undo it. */
  readonly isComplete: boolean;
}

export const DrillProgress = {
  make(range: Range, needed: number): DrillProgress {
    return { range, needed, passes: [], cleanStreak: 0, isComplete: false };
  },
  /** Records a drill pass, returning a new value. Only the session records passes. */
  record(progress: DrillProgress, pass: DrillPass): DrillProgress {
    const cleanStreak = pass.clean ? progress.cleanStreak + 1 : 0;
    return {
      range: progress.range,
      needed: progress.needed,
      passes: [...progress.passes, pass],
      cleanStreak,
      isComplete: progress.isComplete || cleanStreak >= progress.needed,
    };
  },
};

export interface RehearsalResult {
  take: TakeDetail;
  report: TakeReport;
  /** Updated for full and timed runs; the mastery the session started with for drills. */
  mastery: MasterySnapshot;
  /** The take's audio, one recording per stretch between pauses, in order. Join them (`TakeAudio.join`) into the take's
   *  audio, `take.audioFileName`. A browser has no files, so these are the recordings. */
  recordingSegments: Blob[];
}
