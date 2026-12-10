import { describe, expect, test } from "vitest";
import { ScriptDocument, type ScriptLanguage } from "../../src/ScriptModel/index.ts";
import { HeardWord, type ScriptTracker, ScriptTrackers, TokenStatus, type TrackerEvent } from "../../src/ScriptTracking/index.ts";
import { Stem } from "../../src/ScriptTracking/MeaningTracker.ts";
import { rangesEqual } from "../../src/Support/Range.ts";

const pitch = `Today I want to tell you about a problem every student has. Most of us are terrified of public speaking.

Our app listens while you rehearse and quietly fades the words you already know.`;

function run(body: string, phrases: string[], language: ScriptLanguage = "en"): [ScriptTracker, TrackerEvent[]] {
  const tracker = ScriptTrackers.make(new ScriptDocument(body, language), "meaning");
  const events: TrackerEvent[] = [];
  let clock = 0;
  for (const phrase of phrases) {
    const words = phrase.split(" ").filter(Boolean).map((text) => {
      const word = HeardWord.make(text, clock, clock + 0.25, 0.9);
      clock += 0.3;
      return word;
    });
    events.push(...tracker.ingest({ kind: "final", words, at: clock }));
  }
  events.push(...tracker.ingest({ kind: "ended", at: clock }));
  return [tracker, events];
}

describe("MeaningTracker", () => {
  test("own words cover each sentence", () => {
    const [tracker, events] = run(pitch, [
      "so today I'd like to tell you about a problem students all have",
      "honestly most people are terrified when speaking in public",
      "the app listens as you rehearse and fades out words you know",
    ]);
    const document = new ScriptDocument(pitch, "en");
    expect(tracker.snapshot.committedStatuses.every((status) => status.kind === "correct" || status.kind === "approximate")).toBe(true);
    expect(tracker.snapshot.cursor).toBe(document.tokens.length);
    expect(events.some((event) => event.kind === "reachedEnd")).toBe(true);
  });

  test("skipping a point marks it missed", () => {
    const [tracker, events] = run(pitch, [
      "today I want to tell you about a problem every student has",
      "our app listens while you rehearse and fades the words you know",
    ]);
    const document = new ScriptDocument(pitch, "en");
    const second = document.sentences[1]!.tokenRange;
    expect(tracker.snapshot.committedStatuses.slice(second.lowerBound, second.upperBound).every((status) => status.kind === "skipped")).toBe(true);
    expect(events.some((event) => event.kind === "skip" && rangesEqual(event.tokens, second))).toBe(true);
  });

  test("live marker sits on the next key word", () => {
    const document = new ScriptDocument(pitch, "en");
    const tracker = ScriptTrackers.make(document, "meaning");
    tracker.ingest({ kind: "volatile", words: [HeardWord.make("today"), HeardWord.make("I")], at: 1 });
    expect(document.tokens[tracker.snapshot.liveCursor]!.text).toBe("want");
    expect(tracker.snapshot.cursor).toBe(0);
  });

  test("fillers are counted", () => {
    const [tracker] = run(pitch, ["um today uh I want to tell you about a problem every student has"]);
    expect(tracker.snapshot.extraWords.map((extra) => extra.word.text)).toEqual(["um", "uh"]);
  });

  test("a filler word the script says is not a filler", () => {
    const body = "Public speaking scares most students. So I built a coach that listens.";
    const [tracker] = run(body, ["public speaking scares most students", "so um I built a coach that listens"]);
    expect(tracker.snapshot.extraWords.map((extra) => extra.word.text)).toEqual(["um"]);
  });

  test("Mandarin points", () => {
    const body = "今天我想谈谈学生的问题。很多人害怕公开演讲。";
    const [tracker] = run(body, ["我今天 想 讲讲 学生 的 问题", "很多 同学 害怕 公开 演讲"], "zh");
    expect(tracker.snapshot.cursor).toBe(new ScriptDocument(body, "zh").tokens.length);
  });

  test("stems meet", () => {
    expect(Stem.english("talks")).toBe(Stem.english("talk"));
    expect(Stem.english("talking")).toBe("talk");
    expect(Stem.english("stories")).toBe("story");
    expect(Stem.english("class")).toBe("class");
  });

  // "waste" said once covers one of the three "waste"s, not all of them: 2 of 6 key words stays under the bar.
  test("one heard word covers one repeat of a key word", () => {
    const [tracker] = run("Reduce waste, reuse waste, recycle waste.", ["reduce waste"]);
    expect(tracker.snapshot.committedStatuses).toEqual([
      TokenStatus.correct, TokenStatus.correct, TokenStatus.pending, TokenStatus.pending, TokenStatus.pending, TokenStatus.pending,
    ]);
  });

  // Malay's recogniser gives no word timings; silence must still close a sentence held open for its last key words.
  test("silence closes a held open sentence without word timings", () => {
    const document = new ScriptDocument("Sampah plastik mencemarkan lautan dan membunuh hidupan laut.", "ms");
    const tracker = ScriptTrackers.make(document, "meaning");
    const words = "Sampah plastik mencemarkan lautan membunuh".split(" ").map((word) => HeardWord.make(word, undefined, undefined, 0.9));
    tracker.ingest({ kind: "final", words, at: 2 });
    expect(tracker.snapshot.cursor).toBeLessThan(document.tokens.length);
    tracker.ingest({ kind: "audioLevel", level: 0.01, at: 10 });
    expect(tracker.snapshot.cursor).toBe(document.tokens.length);
  });

  // A full run in meaning mode that goes back to the beginning reports it, as word-for-word mode does.
  test("going back to the start is a restart", () => {
    const [tracker, events] = run(pitch, [
      "today I want to tell you about a problem every student has",
      "most of us are",
      "today I want to tell you about a problem every student has",
    ]);
    expect(events.some((event) => event.kind === "restart" && event.toToken === 0)).toBe(true);
    expect(tracker.snapshot.cursor).toBeGreaterThan(0);
  });

  test("copy isolates live coverage, confirmed coverage and fillers", () => {
    const tracker = ScriptTrackers.make(new ScriptDocument("Plant trees today. Save clean water tomorrow.", "en"), "meaning");
    tracker.ingest({ kind: "final", words: [HeardWord.make("um"), HeardWord.make("plant"), HeardWord.make("trees")], at: 1 });
    tracker.ingest({ kind: "volatile", words: [HeardWord.make("today")], at: 2 });
    const before = tracker.snapshot;
    expect(before.liveCursor).not.toBe(before.cursor);
    const fork = tracker.copy();
    expect(fork.snapshot).toStrictEqual(before);
    fork.ingest({ kind: "final", words: [HeardWord.make("uh"), HeardWord.make("today")], at: 3 });
    expect(fork.snapshot.extraWords.map((extra) => extra.word.text)).toEqual(["um", "uh"]);
    expect(tracker.snapshot).toStrictEqual(before);
    const after = fork.snapshot;
    tracker.reposition(0, 4);
    expect(fork.snapshot).toStrictEqual(after);
  });
});
