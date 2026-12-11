import type { ReportEvidence } from "../data/report.ts";
import { TrendBuilder } from "../../../src/RehearsalAnalysis/index.ts";
import type { TrendEvidence } from "../data/report.ts";

export function countText(count: number, noun: string, plural = noun + "s"): string {
  return count + " " + (count === 1 ? noun : plural);
}
export function durationText(seconds: number): string {
  const whole = Math.round(Math.abs(seconds));
  const minutes = Math.floor(whole / 60);
  return [minutes ? countText(minutes, "minute") : "", whole % 60 || !minutes ? countText(whole % 60, "second") : ""].filter(Boolean).join(" ");
}
/** "61 of 64 words from memory" when every word was hidden, "9 of 99 words" when none was,
 *  and "16 of 16 words, 5 from memory" when the script had only partly faded. */
export function wordsText(words: NonNullable<ReportEvidence["memoryWords"]>): string {
  const { said, total, hidden, spoken } = words, unit = words.unit ?? "words";
  if (spoken === undefined || hidden === undefined || hidden === total) return `${said} of ${total} ${unit} from memory`;
  return hidden === 0 ? `${spoken} of ${total} ${unit}` : `${spoken} of ${total} ${unit}, ${said} from memory`;
}
export function evidenceHeadline(evidence: ReportEvidence): string {
  const words = evidence.memoryWords;
  return words ? `You said ${wordsText(words)}` : "This take was before your last edit";
}
/** What a drill came to: the clean runs in a row it ended on, against those it asked for. */
export function drillText(drill: NonNullable<ReportEvidence["drill"]>): string {
  const runs = (n: number) => `${n} clean ${n === 1 ? "run" : "runs"} in a row`;
  if (drill.streak >= drill.needed) return `Drilled this part: ${runs(drill.streak)}.`;
  // Stopped before the first try through the part had ended: there is nothing yet to count.
  if (drill.passes === 0) return `Drilled this part: stopped before a try was finished.`;
  const tries = drill.passes === 1 ? "1 try" : `${drill.passes} tries`;
  return `Drilled this part: ${drill.streak} of ${drill.needed} clean in a row, over ${tries}.`;
}
/** Shorter than this, a take's pace is a guess from a few words. */
const shortestPaced = 5;
export function paceText(evidence: ReportEvidence): string {
  const { report, paceUnit } = evidence;
  // A take recovered after the page closed may have no time of its own; "0 seconds" would be wrong.
  if (report.duration < 1) return "";
  const pace = report.duration >= shortestPaced ? report.pace : undefined;
  return durationText(report.duration) + (pace !== undefined && paceUnit !== undefined
    ? `, ${Math.round(pace)} ${paceUnit === "charactersPerMinute" ? "characters" : "words"} a minute` : "");
}
/** The take's time against the tab's target. A take stopped well before the end says so instead: its time means nothing yet. */
export function targetText(delta: number | undefined, reached = 1): string | undefined {
  if (delta === undefined) return undefined;
  if (reached < 0.9) return "Stopped before the end, so no time against your target";
  return delta === 0 ? "On your target" : `${durationText(delta)} ${delta > 0 ? "over" : "under"} your target`;
}
export function troubleText(spot: ReportEvidence["report"]["troubleSpots"][number]): string {
  return [[spot.missedWords, "missed word"], [spot.hints, "hint"], [spot.restarts, "restart"]]
    .flatMap(([count, noun]) => typeof count === "number" && count > 0 ? [countText(count, String(noun))] : []).join(", ");
}
export function troubleRows(evidence: ReportEvidence) {
  return evidence.report.troubleSpots.slice(0, 5).map(spot => {
    const position = evidence.matchesScript ? evidence.troublePositions.find(item => item.sentence === spot.sentence) : undefined;
    return { sentence: spot.sentence, text: position?.text ?? `Sentence ${spot.sentence + 1}`, detail: troubleText(spot), position };
  });
}
export function persistentRows(trends: TrendEvidence) {
  const k = Math.min(TrendBuilder.recentTakes, trends.trend.points.length);
  return trends.trend.persistentTrouble.slice(0, 3).flatMap(spot => {
    const position = trends.troublePositions.find(item => item.sentence === spot.sentence);
    return position ? [{ sentence: spot.sentence, text: position.text, detail: `Trouble in ${spot.takes} of the last ${k} takes` }] : [];
  });
}
export function actionCounts(report: ReportEvidence["report"]): string {
  return [[report.restarts, "restart"], [report.skips, "skip"], [report.hintsUsed, "hint"]]
    .flatMap(([count, noun]) => typeof count === "number" && count > 0 ? [countText(count, String(noun))] : []).join(", ");
}
export function fillerCounts(report: ReportEvidence["report"]) {
  const entries = Object.entries(report.fillers).filter(([, count]) => count > 0).sort((a,b) => b[1] - a[1]);
  return { total: entries.reduce((sum, [, count]) => sum + count, 0), top: entries.slice(0, 2).map(([word, count]) => word + " " + count).join(", ") };
}
export function dateLabel(date: Date, now = new Date()): string {
  const yesterday = new Date(now);
  yesterday.setDate(yesterday.getDate() - 1);
  if (date.toDateString() === now.toDateString()) return "Today";
  if (date.toDateString() === yesterday.toDateString()) return "Yesterday";
  return new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "short" }).format(date);
}
