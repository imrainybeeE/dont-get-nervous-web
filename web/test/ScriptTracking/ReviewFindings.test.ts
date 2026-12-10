import { describe, expect, test } from "vitest";
import { ScriptDocument, type ScriptLanguage, Unitizer } from "../../src/ScriptModel/index.ts";
import { HeardWord, type ScriptTracker, ScriptTrackers, TokenStatus, type TrackingSnapshot } from "../../src/ScriptTracking/index.ts";

function words(text: string, start: number, confidence = 0.95): HeardWord[] {
  return text.split(" ").filter(Boolean).map((word, offset) => {
    const begin = start + offset * 0.4;
    return HeardWord.make(word, begin, begin + 0.3, confidence);
  });
}

function verbatim(body: string, language: ScriptLanguage = "en"): [ScriptTracker, ScriptDocument] {
  const document = new ScriptDocument(body, language);
  return [ScriptTrackers.make(document, "verbatim"), document];
}

function status(tracker: ScriptTracker, document: ScriptDocument, word: string): TokenStatus {
  return tracker.snapshot.committedStatuses[document.tokens.find((token) => token.text === word)!.index]!;
}

function meaningRun(body: string, said: string[]): [TrackingSnapshot, ScriptDocument] {
  const document = new ScriptDocument(body, "en");
  const tracker = ScriptTrackers.make(document, "meaning");
  let time = 0;
  for (const line of said) {
    const heard = words(line, time);
    time = heard.at(-1)!.end! + 0.5;
    tracker.ingest({ kind: "final", words: heard, at: time });
  }
  tracker.ingest({ kind: "ended", at: time });
  return [tracker.snapshot, document];
}

/** Regression tests for bugs found in review. Each builds the exact sequence that went wrong. */
describe("ReviewFindings", () => {
  // Meaning mode

  test("meaning mode does not stall when a key word is a filler", () => {
    const body = "I like dogs. Cats are wonderful animals indeed. Birds sing beautiful songs every morning.";
    const document = new ScriptDocument(body, "en");
    const tracker = ScriptTrackers.make(document, "meaning");
    tracker.ingest({ kind: "final", words: words("I like dogs", 0), at: 1.2 });
    tracker.ingest({ kind: "final", words: words("cats are wonderful animals indeed", 1.5), at: 3.5 });
    tracker.ingest({ kind: "final", words: words("birds sing beautiful songs every morning", 4), at: 6.5 });
    tracker.ingest({ kind: "ended", at: 7 });
    expect(tracker.snapshot.cursor).toBe(document.tokens.length);
    expect(tracker.snapshot.committedStatuses.some((status) => status.kind === "skipped")).toBe(false);
  });

  test("meaning mode moves on after a partly said sentence", () => {
    const body = "Climate change threatens coastal cities worldwide today. Governments must invest in stronger sea walls. Families deserve safe homes near the water.";
    const document = new ScriptDocument(body, "en");
    const tracker = ScriptTrackers.make(document, "meaning");
    tracker.ingest({ kind: "final", words: words("climate change threatens cities", 0), at: 1.6 });
    tracker.ingest({ kind: "final", words: words("governments must invest in stronger sea walls", 2), at: 5 });
    tracker.ingest({ kind: "final", words: words("families deserve safe homes near the water", 5.5), at: 8.5 });
    tracker.ingest({ kind: "ended", at: 9 });
    expect(tracker.snapshot.cursor).toBe(document.tokens.length);
    const second = document.sentences[1]!.tokenRange;
    expect(tracker.snapshot.committedStatuses.slice(second.lowerBound, second.upperBound).every(TokenStatus.isSaid)).toBe(true);
  });

  // From a real take: "time" alone matched the one-word sentence "Time?" two sentences ahead.
  test("meaning mode does not jump ahead on one word", () => {
    const [snapshot, document] = meaningRun(`I also learned that three things limit us: the body, the mind, and time
Your body, you can train. Your mind, you can refine.
Time? That's the one you can't rewind.`, [
      "I also learn that 3 things can limit us.", "Your body, mind, and time.",
      "Your body, you can train your mind, you can refine.", "Time, that's the one you can't rewind.",
    ]);
    expect(snapshot.cursor).toBe(document.tokens.length);
    expect(snapshot.committedStatuses.some((status) => status.kind === "skipped")).toBe(false);
  });

  // From a real take: a long, partly said sentence lost its evidence to the word window, and the sentence after
  // it was skipped over although most of its key words were heard.
  test("meaning mode credits long and skipped over sentences that were said", () => {
    const [snapshot] = meaningRun(`Another story was in the Global Perspectives subject, we were given a group assignment.
My group and I shared one topic, and we have to work together in completing the slideshow.
I cared and shared too much, and I trusted no one else except myself,
So I took on every task alone, because none of us were prepared.`, [
      "Another topic was in the global perspective subject.", "We were given a group assignment.",
      "My group members and I shared one topic and that was all we said.", "I care too much.",
      "One said too much, and I trusted nobody except myself.",
      "So I took on every task alone because none of us were prepared.",
    ]);
    expect(snapshot.committedStatuses.some((status) => status.kind === "skipped")).toBe(false);
  });

  test("a closing one word sentence counts when the take ends", () => {
    const [snapshot, document] = meaningRun(
      "We built a coach that listens closely. It grades every single word you say. Thank you.",
      ["We built a coach that listens closely", "Thank you"],
    );
    expect(snapshot.cursor).toBe(document.tokens.length);
    expect(snapshot.committedStatuses[document.tokens.find((token) => token.text === "Thank")!.index]).toEqual(TokenStatus.correct);
  });

  // Either/or words

  test("either word counts when the plain word also appears", () => {
    const [tracker, document] = verbatim("Every morning I wake up early. Good morning/afternoon judges.");
    tracker.ingest({ kind: "final", words: words("Every morning I wake up early good afternoon judges", 0), at: 4 });
    tracker.ingest({ kind: "ended", at: 4 });
    expect(status(tracker, document, "morning/afternoon")).toEqual(TokenStatus.correct);
    expect(status(tracker, document, "morning")).toEqual(TokenStatus.correct);
  });

  test("an alternative that is several words expects the first option", () => {
    const [tracker] = verbatim("You can/can't win this.");
    tracker.ingest({ kind: "final", words: words("You can win this", 0), at: 2 });
    tracker.ingest({ kind: "ended", at: 2 });
    expect(tracker.snapshot.committedStatuses.some((status) => status.kind === "skipped")).toBe(false);
  });

  // Numbers

  test("a digit before a scale word is one number", () => {
    expect(Unitizer.units(["3", "million"], "en").map((unit) => unit.key)).toEqual(["#3000000"]);
    expect(Unitizer.units(["2.5", "billion"], "en").map((unit) => unit.key)).toEqual(["#2500000000"]);
    expect(Unitizer.units(["40", "ribu"], "ms").map((unit) => unit.key)).toEqual(["#40000"]);
    const [tracker] = verbatim("About 3 million people live here.");
    tracker.ingest({ kind: "final", words: words("about three million people live here", 0), at: 3 });
    tracker.ingest({ kind: "ended", at: 3 });
    expect(tracker.snapshot.committedStatuses.every((status) => status.kind === "correct")).toBe(true);
  });

  test("spoken one and second match written digits", () => {
    const [tracker, document] = verbatim("1 in 5 students feel nervous on their 2nd try.");
    tracker.ingest({ kind: "final", words: words("one in five students feel nervous on their second try", 0), at: 4 });
    tracker.ingest({ kind: "ended", at: 4 });
    expect(status(tracker, document, "1")).toEqual(TokenStatus.correct);
    expect(status(tracker, document, "2nd")).toEqual(TokenStatus.correct);
  });

  test("Chinese hundreds without a digit and digits before wan", () => {
    expect(Unitizer.units(["百分之百"], "zh").map((unit) => unit.key)).toEqual(["<pct>", "#100"]);
    expect(Unitizer.units(["3万"], "zh").map((unit) => unit.key)).toEqual(["#30000"]);
    expect(Unitizer.units(["三万"], "zh").map((unit) => unit.key)).toEqual(["#30000"]);
    expect(Unitizer.units(["千"], "zh").map((unit) => unit.key)).toEqual(["#1000"]);
  });

  test("a number split across two finals still matches", () => {
    const [tracker] = verbatim("I have twenty one apples and two pears.");
    tracker.ingest({ kind: "final", words: words("I have twenty", 0), at: 1.2 });
    tracker.ingest({ kind: "final", words: words("one apples and two pears", 1.3), at: 3.3 });
    tracker.ingest({ kind: "ended", at: 3.5 });
    expect(tracker.snapshot.committedStatuses.every((status) => status.kind === "correct")).toBe(true);
    expect(tracker.snapshot.extraWords).toEqual([]);
  });

  // Statuses

  test("dropping the not of a contraction is a mistake", () => {
    const [tracker, document] = verbatim("I don't like it here at all.");
    tracker.ingest({ kind: "final", words: words("I do like it here at all", 0), at: 3 });
    tracker.ingest({ kind: "ended", at: 3 });
    expect(status(tracker, document, "don't")).toEqual(TokenStatus.skipped);
  });

  test("a dropped small word at a phrase boundary is forgiven too", () => {
    const body = "Good morning judges. Today I want to tell you about a problem every student has.";
    const [tracker, document] = verbatim(body);
    const events = tracker.ingest({ kind: "final", words: words("Good morning judges Today I want to tell you about", 0), at: 4 })
      .concat(tracker.ingest({ kind: "final", words: words("problem every student has", 4.5), at: 6.5 }))
      .concat(tracker.ingest({ kind: "ended", at: 7 }));
    expect(status(tracker, document, "a")).toEqual(TokenStatus.unclear);
    expect(events.some((event) => event.kind === "skip")).toBe(false);
  });

  // Repositioning

  test("tapping a word keeps what was already said", () => {
    const body = "Good morning judges. Today I want to tell you about a problem.";
    const [tracker] = verbatim(body);
    tracker.ingest({ kind: "final", words: words("Good morning judges Today I want um", 0), at: 3 });
    tracker.reposition(7, 3.1);
    expect(tracker.snapshot.committedStatuses.slice(0, 6).every((status) => status.kind === "correct")).toBe(true);
  });

  test("a late final for speech before a tap is not a restart", () => {
    const body = "Good morning judges. Today I want to tell you about a problem.";
    const [tracker] = verbatim(body);
    const events = tracker.ingest({ kind: "final", words: words("Good morning judges", 0), at: 1.2 });
    events.push(...tracker.ingest({ kind: "volatile", words: [HeardWord.make("Today"), HeardWord.make("I"), HeardWord.make("want")], at: 2.4 }));
    tracker.reposition(7, 2.6);
    events.push(...tracker.ingest({ kind: "final", words: words("Today I want", 1.3), at: 2.5 }));
    events.push(...tracker.ingest({ kind: "final", words: words("tell you about a problem", 3), at: 5 }));
    events.push(...tracker.ingest({ kind: "ended", at: 5.5 }));
    expect(events.some((event) => event.kind === "restart")).toBe(false);
    expect(events.some((event) => event.kind === "skip")).toBe(false);
  });

  // Live marker

  test("a final does not pull the live marker back", () => {
    const body = "Good morning judges. Today I want to tell you about a problem.";
    const [tracker] = verbatim(body);
    tracker.ingest({ kind: "final", words: words("Good morning judges", 0), at: 1.2 });
    const liveWords = "Today I want to tell you".split(" ").map((word) => HeardWord.make(word));
    tracker.ingest({ kind: "volatile", words: liveWords, at: 3.0 });
    expect(tracker.snapshot.liveCursor).toBe(9);
    const progressBefore = tracker.snapshot.lastProgressAt;
    tracker.ingest({ kind: "final", words: words("Today I want", 1.3), at: 3.1 });
    expect(tracker.snapshot.liveCursor).toBe(9);
    expect(tracker.snapshot.lastProgressAt).toBe(progressBefore);
  });

  test("tapping an earlier word keeps meaning mode grades", () => {
    const body = "Good morning judges. We built a coach. It listens closely.";
    const document = new ScriptDocument(body, "en");
    const tracker = ScriptTrackers.make(document, "meaning");
    tracker.ingest({ kind: "final", words: words("good morning judges we built a coach it listens closely", 0), at: 4 });
    tracker.reposition(0, 4.5);
    tracker.ingest({ kind: "ended", at: 5 });
    expect(tracker.snapshot.committedStatuses.every(TokenStatus.isSaid)).toBe(true);
    expect(tracker.snapshot.cursor).toBe(0);
  });
});
