import { expect, test } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import type { ReportEvidence, TrendEvidence } from "../src/data/report.ts";
import { Evidence, TroubleSpots } from "../src/report/Evidence.tsx";
import { Trends, trendEnds } from "../src/report/Trends.tsx";
import { actionCounts, dateLabel, drillText, durationText, evidenceHeadline, fillerCounts, paceText, persistentRows, targetText, troubleRows, troubleText } from "../src/report/evidence.ts";

const position = { sentence: 2, tokenRange: { lowerBound: 8, upperBound: 12 }, text: "The third sentence." };
const report: ReportEvidence["report"] = {
  fromMemory: 61 / 64, accuracy: .956, reached: 1, duration: 192, pace: 128, targetDelta: 18,
  paragraphs: [], troubleSpots: [{ sentence: 2, missedWords: 2, hints: 1, restarts: 1 }],
  restarts: 2, skips: 1, hintsUsed: 3, fillers: { like: 2, um: 4, er: 1 }, longPauses: [{ afterToken: 2, seconds: 5, atSentenceEnd: false }],
};
const evidence: ReportEvidence = {
  takeID: "test", demo: false, matchesScript: true, report, memoryWords: { said: 61, total: 64 },
  paceUnit: "wordsPerMinute", troublePositions: [position], drill: undefined, speech: [],
};

test("headline, whole-percent figures, duration, pace and nonzero counts use the saved evidence", () => {
  expect(evidenceHeadline(evidence)).toBe("You said 61 of 64 words from memory");
  expect(evidenceHeadline({ ...evidence, memoryWords: { said: 0, total: 0 } })).toBe("You said 0 of 0 words from memory");
  expect(evidenceHeadline({ ...evidence, memoryWords: { said: 30, total: 41, unit: "characters" } })).toBe("You said 30 of 41 characters from memory");
  expect(paceText(evidence)).toBe("3 minutes 12 seconds, 128 words a minute");
  expect(paceText({ ...evidence, paceUnit: "charactersPerMinute", report: { ...report, duration: 48 } })).toBe("48 seconds, 128 characters a minute");
  expect(paceText({ ...evidence, report: { ...report, pace: undefined } })).toBe("3 minutes 12 seconds");
  expect(paceText({ ...evidence, report: { ...report, duration: 1, pace: 300 } }), "a second's pace is a guess").toBe("1 second");
  expect(paceText({ ...evidence, report: { ...report, duration: 0, pace: undefined } }), "no time, no line").toBe("");
  expect(durationText(61)).toBe("1 minute 1 second");
  expect(targetText(18)).toBe("18 seconds over your target");
  expect(targetText(-12)).toBe("12 seconds under your target");
  expect(targetText(undefined)).toBeUndefined();
  expect(targetText(-27, 0.07)).toBe("Stopped before the end, so no time against your target");
  expect(targetText(-3, 0.95)).toBe("3 seconds under your target");
  expect(actionCounts(report)).toBe("2 restarts, 1 skip, 3 hints");
  expect(actionCounts({ ...report, restarts: 0, skips: 0, hintsUsed: 0 })).toBe("");
  expect(fillerCounts(report)).toEqual({ total: 7, top: "um 4, like 2" });
  expect(fillerCounts({ ...report, fillers: {} })).toEqual({ total: 0, top: "" });
  const html = renderToStaticMarkup(<Evidence evidence={evidence}/>);
  expect(html).toContain("96%");
  expect(html).toContain("100%");
  expect(html).toContain("Long pauses");
  expect(html).toContain("um 4, like 2");
  expect(html, "Reached says what it measures").toMatch(/Reached<\/dt><dd>100%<\/dd><dd class="report-small">of the script</);
});

test("trouble text is ranked and linked only to the matching revision; historical evidence never uses new text", () => {
  expect(troubleText(report.troubleSpots[0]!)).toBe("2 missed words, 1 hint, 1 restart");
  expect(troubleText({ sentence: 0, missedWords: 1, hints: 0, restarts: 0 })).toBe("1 missed word");
  expect(troubleRows(evidence)).toEqual([{ sentence: 2, text: position.text, detail: "2 missed words, 1 hint, 1 restart", position }]);
  const linked = renderToStaticMarkup(<TroubleSpots evidence={evidence} onShowSentence={() => {}}/>);
  expect(linked).toContain("<button");
  expect(linked).toContain(position.text);
  const edited = { ...evidence, matchesScript: false, memoryWords: undefined, paceUnit: undefined };
  expect(evidenceHeadline(edited)).toBe("This take was before your last edit");
  expect(paceText(edited)).toBe("3 minutes 12 seconds");
  expect(troubleRows(edited)[0]).toMatchObject({ text: "Sentence 3", position: undefined });
  const html = renderToStaticMarkup(<TroubleSpots evidence={edited} onShowSentence={() => {}}/>);
  expect(html).not.toContain(position.text);
  expect(html).not.toContain("<button");
  expect(html).toContain("The script changed since this take");
  const empty = { ...evidence, report: { ...report, troubleSpots: [] } };
  expect(renderToStaticMarkup(<TroubleSpots evidence={empty}/>)).toContain("No sentence stood out. Nice and even.");
  expect(renderToStaticMarkup(<TroubleSpots evidence={{ ...empty, report: { ...empty.report, reached: 0.2 } }}/>), "a stopped take isn't praised")
    .toContain("No sentence stood out in what you said.");
});

test("trends need two eligible points and report the recent trouble window, with calendar labels", () => {
  const points = Array.from({ length: 7 }, (_, index) => ({ takeID: String(index), date: new Date(2026, 11, index + 10), fromMemory: .8, accuracy: .9, duration: 48 }));
  const trends: TrendEvidence = { paceUnit: "wordsPerMinute", troublePositions: [position], trend: { points, persistentTrouble: [{ sentence: 2, takes: 3 }] } };
  expect(persistentRows(trends)).toEqual([{ sentence: 2, text: position.text, detail: "Trouble in 3 of the last 5 takes" }]);
  expect(persistentRows({ ...trends, trend: { ...trends.trend, points: points.slice(0, 4) } })[0]?.detail).toBe("Trouble in 3 of the last 4 takes");
  expect(renderToStaticMarkup(<Trends trends={{ ...trends, trend: { ...trends.trend, points: points.slice(0, 1) } }}/>)).toBe("");
  expect(renderToStaticMarkup(<Trends trends={trends}/>)).toContain("Trouble in 3 of the last 5 takes");
  const today = new Date(2026, 11, 13, 14);
  expect(dateLabel(new Date(2026, 11, 13, 2), today)).toBe("Today");
  expect(dateLabel(new Date(2026, 11, 12), today)).toBe("Yesterday");
  expect(dateLabel(new Date(2026, 11, 11), today)).toBe("11 Dec");
  expect(trendEnds(points, today)).toEqual(["10 Dec", "16 Dec"]);
  const sameDay = [10, 11, 12].map(hour => ({ date: new Date(2026, 11, 13, hour) }));
  expect(trendEnds(sameDay, today)).toEqual(["Take 1", "Take 3"]);
  // A drill between two runs is numbered in Takes but not plotted: the ends keep the takes' own numbers.
  const runs = [{ takeID: "run1", date: new Date(2026, 11, 13, 10) }, { takeID: "run2", date: new Date(2026, 11, 13, 11) }];
  expect(trendEnds(runs, today, id => ({ run1: 1, drill: 2, run2: 3 })[id])).toEqual(["Take 1", "Take 3"]);
  // The chart follows full runs only, so a drill's report says so; Mandarin counts characters, like its pace.
  expect(renderToStaticMarkup(<Trends trends={trends}/>)).toContain("Words from memory in full runs");
  expect(renderToStaticMarkup(<Trends trends={{ ...trends, paceUnit: "charactersPerMinute" }}/>)).toContain("Characters from memory in full runs");
});

test("a drill's report says what the drill came to", () => {
  expect(drillText({ passes: 3, streak: 3, needed: 3 })).toBe("Drilled this part: 3 clean runs in a row.");
  expect(drillText({ passes: 5, streak: 1, needed: 3 })).toBe("Drilled this part: 1 of 3 clean in a row, over 5 tries.");
  expect(drillText({ passes: 0, streak: 0, needed: 3 })).toBe("Drilled this part: stopped before a try was finished.");
  expect(drillText({ passes: 1, streak: 0, needed: 2 })).toBe("Drilled this part: 0 of 2 clean in a row, over 1 try.");
});
