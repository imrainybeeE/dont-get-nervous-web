import type { TakeReport } from "../../../src/RehearsalAnalysis/index.ts";

/** How the buddy answers a finished take (ui-plan 2.6 and 4.6): a happy squish for a clean run, jitters when the
 * student stumbled, and a gentle wobble for everything in between. */
export type TakeReaction = "clean" | "stumble" | "wobble";

export function reactionForTake(report: Pick<TakeReport, "reached" | "accuracy" | "restarts" | "skips">): TakeReaction {
  if (report.reached >= 0.98 && report.accuracy >= 0.95 && report.restarts === 0 && report.skips === 0) return "clean";
  if (report.restarts > 0 || report.skips > 1 || report.accuracy < 0.8) return "stumble";
  return "wobble";
}
