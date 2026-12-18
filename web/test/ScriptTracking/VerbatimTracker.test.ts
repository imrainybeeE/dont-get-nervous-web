import { describe, expect, test } from "vitest";
import { ScriptDocument, type ScriptLanguage } from "../../src/ScriptModel/index.ts";
import { HeardWord, type ScriptTracker, ScriptTrackers, TokenStatus, type TrackerEvent } from "../../src/ScriptTracking/index.ts";
import { range, rangesEqual } from "../../src/Support/Range.ts";

const speech = `Good morning, judges. Today I want to tell you about a problem every student has, but nobody talks about.

In 2026, forty two percent of us said public speaking was our biggest fear.`;

class Feeder {
  tracker: ScriptTracker;
  clock = 0;
  events: TrackerEvent[] = [];

  constructor(body: string, language: ScriptLanguage = "en") {
    this.tracker = ScriptTrackers.make(new ScriptDocument(body, language), "verbatim");
  }

  final(text: string, confidence = 0.95): void {
    const words: HeardWord[] = [];
    for (const word of text.split(" ").filter(Boolean)) {
      words.push(HeardWord.make(word, this.clock, this.clock + 0.3, confidence));
      this.clock += 0.35;
    }
    this.events.push(...this.tracker.ingest({ kind: "final", words, at: this.clock }));
  }

  finalWords(words: [string, number][]): void {
    const heard = words.map(([text, confidence]) => {
      const word = HeardWord.make(text, this.clock, this.clock + 0.3, confidence);
      this.clock += 0.35;
      return word;
    });
    this.events.push(...this.tracker.ingest({ kind: "final", words: heard, at: this.clock }));
  }

  volatile(text: string): void {
    this.clock += 0.2;
    const words = text.split(" ").filter(Boolean).map((word) => HeardWord.make(word));
    this.events.push(...this.tracker.ingest({ kind: "volatile", words, at: this.clock }));
  }

  end(): void {
    this.events.push(...this.tracker.ingest({ kind: "ended", at: this.clock }));
  }

  get statuses(): TokenStatus[] { return this.tracker.snapshot.committedStatuses; }
}

function tokenIndex(body: string, word: string, occurrence = 0, language: ScriptLanguage = "en"): number {
  return new ScriptDocument(body, language).tokens.filter((token) => token.text === word)[occurrence]!.index;
}

describe("VerbatimTracker", () => {
  test("a heard word spells a dotted abbreviation: PM is p.m., US is U.S.", () => {
    const body = "We meet at 11:30 p.m. in the U.S. office.";
    const feeder = new Feeder(body);
    feeder.final("we meet at 11:30 PM in the US office");
    feeder.end();
    expect(feeder.statuses.map(status => status.kind)).toEqual(feeder.statuses.map(() => "correct"));
  });

  test("clean reading in phrases", () => {
    const feeder = new Feeder(speech);
    feeder.final("Good morning judges");
    feeder.final("Today I want to tell you about a problem");
    feeder.final("every student has but nobody talks about");
    feeder.final("In 2026 42% of us said public speaking was our biggest fear");
    feeder.end();
    expect(feeder.statuses.every((status) => status.kind === "correct")).toBe(true);
    expect(feeder.tracker.snapshot.cursor).toBe(feeder.statuses.length);
    expect(feeder.events.some((event) => event.kind === "reachedEnd")).toBe(true);
    expect(feeder.events.some((event) => event.kind === "skip")).toBe(false);
    expect(feeder.tracker.snapshot.tokenTimes.every((time) => time !== undefined)).toBe(true);
  });

  test("spoken numbers match written ones", () => {
    const feeder = new Feeder("We grew by 42% in 2026.");
    feeder.final("we grew by forty two percent in twenty twenty six");
    feeder.end();
    expect(feeder.statuses.every((status) => status.kind === "correct")).toBe(true);
  });

  test("skipped words are flagged", () => {
    const feeder = new Feeder(speech);
    feeder.final("Good morning judges Today I want to");
    feeder.final("about a problem every student has");
    feeder.end();
    const tell = tokenIndex(speech, "tell");
    expect(feeder.statuses[tell]).toEqual(TokenStatus.skipped);
    expect(feeder.statuses[tell + 1]).toEqual(TokenStatus.skipped);
    expect(feeder.statuses[tell + 2]).toEqual(TokenStatus.correct);
    expect(feeder.events.some((event) => event.kind === "skip" && rangesEqual(event.tokens, range(tell, tell + 2)))).toBe(true);
  });

  test("restart is recorded not penalised", () => {
    const feeder = new Feeder(speech);
    feeder.final("Good morning judges Today I");
    feeder.final("Today I want to tell you about a problem");
    feeder.end();
    const today = tokenIndex(speech, "Today");
    expect(feeder.events.some((event) => event.kind === "restart" && event.toToken === today && event.fromToken > today)).toBe(true);
    expect(feeder.statuses.slice(today, today + 9).every((status) => status.kind === "correct")).toBe(true);
    expect(feeder.events.some((event) => event.kind === "skip")).toBe(false);
  });

  test("stutter is an extra word not a restart", () => {
    const feeder = new Feeder(speech);
    feeder.final("Good morning judges Today I I want to tell");
    feeder.end();
    expect(feeder.events.some((event) => event.kind === "restart")).toBe(false);
    expect(feeder.tracker.snapshot.extraWords.map((extra) => extra.word.text)).toEqual(["I"]);
  });

  test("fillers are extra words", () => {
    const feeder = new Feeder(speech);
    feeder.final("Good morning um judges Today uh I want to");
    feeder.end();
    const extras = feeder.tracker.snapshot.extraWords;
    expect(extras.map((extra) => extra.word.text)).toEqual(["um", "uh"]);
    expect(extras.every((extra) => extra.isFiller)).toBe(true);
    expect(feeder.statuses.slice(0, 7).every((status) => status.kind === "correct")).toBe(true);
  });

  test("wrong word is substituted but unsure word is unclear", () => {
    const feeder = new Feeder(speech);
    feeder.finalWords([["Good", 0.9], ["morning", 0.9], ["judges", 0.9], ["Today", 0.9], ["I", 0.9], ["need", 0.9], ["to", 0.9], ["tell", 0.9], ["you", 0.9]]);
    feeder.end();
    const want = tokenIndex(speech, "want");
    expect(feeder.statuses[want]).toEqual(TokenStatus.substituted("need"));

    const unsure = new Feeder(speech);
    unsure.finalWords([["Good", 0.9], ["morning", 0.9], ["judges", 0.9], ["Today", 0.9], ["I", 0.9], ["need", 0.3], ["to", 0.9], ["tell", 0.9], ["you", 0.9]]);
    unsure.end();
    expect(unsure.statuses[want]).toEqual(TokenStatus.unclear);
  });

  test("live speech moves the marker before it is confirmed", () => {
    const feeder = new Feeder(speech);
    feeder.final("Good morning judges");
    feeder.volatile("Today I want");
    const snapshot = feeder.tracker.snapshot;
    expect(snapshot.cursor).toBe(3);
    expect(snapshot.liveCursor).toBe(6);
    expect(snapshot.statuses[4]).toEqual(TokenStatus.correct);
    expect(snapshot.committedStatuses[4]).toEqual(TokenStatus.pending);
    expect(snapshot.lastProgressAt).toBe(feeder.clock);
    feeder.final("Today I want to");
    expect(feeder.tracker.snapshot.cursor).toBe(7);
  });

  test("ambiguous single word waits for context", () => {
    const feeder = new Feeder(speech);
    feeder.final("Good morning judges Today I want to");
    feeder.final("a");
    expect(feeder.tracker.snapshot.cursor).toBe(7);
    feeder.final("tell you about a problem");
    feeder.end();
    expect(feeder.tracker.snapshot.extraWords.map((extra) => extra.word.text)).toEqual(["a"]);
    expect(feeder.events.some((event) => event.kind === "skip")).toBe(false);
  });

  test("long skip jumps to the right place", () => {
    const feeder = new Feeder(speech);
    feeder.final("Good morning judges");
    feeder.final("In 2026 42% of us said public speaking was our biggest fear");
    feeder.end();
    const inToken = tokenIndex(speech, "In");
    expect(feeder.statuses.slice(3, inToken).every((status) => status.kind === "skipped")).toBe(true);
    expect(feeder.statuses.slice(inToken).every((status) => status.kind === "correct")).toBe(true);
  });

  test("ad libs do not derail tracking", () => {
    const feeder = new Feeder(speech);
    feeder.final("Good morning judges");
    feeder.final("so basically you know what I mean");
    feeder.final("Today I want to tell you about a problem");
    feeder.end();
    const today = tokenIndex(speech, "Today");
    expect(feeder.statuses.slice(0, today + 9).every((status) => status.kind === "correct")).toBe(true);
    expect(feeder.events.some((event) => event.kind === "skip")).toBe(false);
  });

  test("reposition starts a fresh pass over the same words", () => {
    const feeder = new Feeder(speech);
    feeder.final("Good morning judges Today I want to tell you");
    feeder.tracker.reposition(3, feeder.clock);
    expect(feeder.tracker.snapshot.cursor).toBe(3);
    feeder.final("Today I need to tell you");
    feeder.end();
    const want = tokenIndex(speech, "want");
    expect(feeder.statuses[want]).toEqual(TokenStatus.substituted("need"));
    expect(feeder.statuses[0]).toEqual(TokenStatus.correct);
  });

  test("Mandarin with homophones and numbers", () => {
    const body = "各位评委好。今天我想谈谈百分之四十二的学生都有的问题。";
    const feeder = new Feeder(body, "zh");
    feeder.final("各位 评为 好");
    feeder.final("今天 我想 谈谈 42% 的 学生 都有 的 问题");
    feeder.end();
    const statuses = feeder.statuses;
    expect(statuses.some(TokenStatus.isError)).toBe(false);
    expect(statuses.some((status) => status.kind === "approximate")).toBe(true);
    expect(feeder.tracker.snapshot.cursor).toBe(statuses.length);
  });

  test("ten minute script stays fast", () => {
    const sentence = "Every student deserves a fair chance to speak with confidence in front of the class today.";
    const body = Array.from({ length: 100 }, (_, index) => `Paragraph ${index}. ${sentence}`).join("\n\n");
    const feeder = new Feeder(body);
    const words = body.replaceAll(".", "").split(/[ \n]+/u).filter(Boolean);
    const started = performance.now();
    for (let index = 0; index < words.length; index += 6) {
      const chunk = words.slice(index, index + 6);
      feeder.volatile(chunk.slice(0, 3).join(" "));
      feeder.final(chunk.join(" "));
    }
    feeder.end();
    const elapsed = (performance.now() - started) / 1000;
    expect(feeder.statuses.every((status) => status.kind === "correct")).toBe(true);
    expect(elapsed, `took ${elapsed} s for ${words.length} words`).toBeLessThan(20);
  }, 25_000);

  test("copy keeps pending finals, volatile speech and committed state independent", () => {
    const feeder = new Feeder(speech);
    feeder.final("Good morning judges Today I want to");
    feeder.final("a");
    feeder.volatile("tell");
    const before = feeder.tracker.snapshot;
    expect(before.cursor).toBe(7);
    const fork = feeder.tracker.copy();
    expect(fork.snapshot).toStrictEqual(before);
    feeder.final("tell you about a problem");
    feeder.end();
    expect(fork.snapshot).toStrictEqual(before);
    const after = feeder.tracker.snapshot;
    fork.ingest({ kind: "ended", at: feeder.clock });
    expect(fork.snapshot).not.toStrictEqual(after);
    expect(feeder.tracker.snapshot).toStrictEqual(after);
  });
});

describe("RecogniserForgiveness", () => {
  test("a dropped small word is not a mistake", () => {
    const feeder = new Feeder(speech);
    feeder.final("Good morning judges Today I want to tell you about problem every student has");
    feeder.end();
    const article = tokenIndex(speech, "a");
    expect(feeder.statuses[article]).toEqual(TokenStatus.unclear);
    expect(feeder.events.some((event) => event.kind === "skip")).toBe(false);
  });

  test("a dropped content word is still a mistake", () => {
    const feeder = new Feeder(speech);
    feeder.final("Good morning judges Today I want to tell you about a every student has");
    feeder.end();
    expect(feeder.statuses[tokenIndex(speech, "problem")]).toEqual(TokenStatus.skipped);
  });

  test("starting from the second paragraph", () => {
    const feeder = new Feeder(speech);
    feeder.final("In 2026 42% of us said public speaking was our biggest fear");
    feeder.end();
    const inToken = tokenIndex(speech, "In");
    expect(feeder.statuses.slice(0, inToken).every((status) => status.kind === "skipped")).toBe(true);
    expect(feeder.statuses.slice(inToken).every((status) => status.kind === "correct")).toBe(true);
  });
});

describe("SmallWordSwap", () => {
  test("swapped small words are unclear", () => {
    const feeder = new Feeder(speech);
    feeder.final("Good morning judges Today I want to tell you about a problem every student has but nobody talks about");
    feeder.final("In 2026 42% of a said public speaking was our biggest fear");
    feeder.end();
    expect(feeder.statuses[tokenIndex(speech, "us")]).toEqual(TokenStatus.unclear);
  });

  test("swapping a content word is still wrong", () => {
    const feeder = new Feeder(speech);
    feeder.final("Good morning judges Today I want to tell you about a problem every teacher has");
    feeder.end();
    expect(feeder.statuses[tokenIndex(speech, "student")]).toEqual(TokenStatus.substituted("teacher"));
  });
});
