import { describe, expect, test } from "vitest";
import { FadeSettings, HintSettings, MasterySnapshot } from "../../src/Memorise/index.ts";
import { RehearsalSession } from "../../src/Rehearsal/RehearsalSession.ts";
import { ManualSessionClock } from "../../src/Rehearsal/SessionClock.ts";
import { TakeMode } from "../../src/RehearsalAnalysis/index.ts";
import { Script, ScriptDocument, type Strictness } from "../../src/ScriptModel/index.ts";
import type { HeardWord, RecognitionRequest, SpeechSource, TranscriptEvent } from "../../src/ScriptTracking/index.ts";
import { AsyncStream, type Continuation } from "../../src/Support/AsyncStream.ts";
import { range, type Range } from "../../src/Support/Range.ts";
import { FakeSpeech, yieldOnce } from "./Fakes.ts";

/** A speech source whose `start` can be held open, like a microphone still connecting. */
class GatedSpeech implements SpeechSource {
  #gate: (() => void) | undefined;
  #continuation: Continuation<TranscriptEvent> | undefined;
  holdNextStart = false;
  stops = 0;

  get isHeld(): boolean {
    return this.#gate !== undefined;
  }

  async start(_request: RecognitionRequest): Promise<AsyncStream<TranscriptEvent>> {
    if (this.holdNextStart) {
      await new Promise<void>((resolve) => {
        this.#gate = resolve;
      });
    }
    const stream = new AsyncStream<TranscriptEvent>();
    this.#continuation = stream.continuation;
    return stream;
  }

  release(): void {
    const held = this.#gate;
    this.#gate = undefined;
    this.holdNextStart = false;
    held?.();
  }

  async stop(): Promise<void> {
    this.stops += 1;
    const continuation = this.#continuation;
    continuation?.yield({ kind: "ended", at: 0 });
    continuation?.finish();
  }
}

function session(script: Script, mode: TakeMode, speech: SpeechSource): RehearsalSession {
  const document = new ScriptDocument(script);
  return new RehearsalSession({
    script, document, mode, mastery: MasterySnapshot.fresh(document),
    fade: FadeSettings.default, hints: HintSettings.default, speech, recordingFileName: undefined, contextualStrings: [],
    clock: new ManualSessionClock(),
  });
}

function heard(text: string, start: number): HeardWord[] {
  return text.split(" ").filter((word) => word.length > 0).map((word, offset) => ({
    text: word, start: start + offset * 0.4, end: start + offset * 0.4 + 0.3, confidence: 0.95,
  }));
}

async function drillSession(
  tokens: Range,
  { passes = 2, body = "Good morning judges. We built a coach.", strictness = "verbatim" as Strictness } = {},
): Promise<RehearsalSession> {
  const script = Script.make({ title: "Pitch", body, language: "en", strictness });
  const drill = session(script, TakeMode.drill(tokens, passes), new FakeSpeech());
  await drill.start();
  return drill;
}

function live(drill: RehearsalSession, text: string, at: number): void {
  drill.handle({ kind: "volatile", words: text.split(" ").filter((word) => word.length > 0).map((word) => ({ text: word })), at });
}

/** Feeds each word as its own confirmed result, preceded by a live update, like a real microphone. */
function say(drill: RehearsalSession, text: string, start: number): void {
  for (const word of heard(text, start)) {
    live(drill, word.text, word.start!);
    drill.handle({ kind: "final", words: [word], at: word.end! });
  }
}

const cleanPasses = (drill: RehearsalSession) => drill.drill?.passes.map((pass) => pass.clean);

describe("SessionReviewFindings", () => {
  test("a meaning mode drill keeps its last clean pass", async () => {
    const script = Script.make({ title: "Pitch", body: "Good morning judges. We built a coach.", language: "en", strictness: "meaning" });
    const drill = session(script, TakeMode.drill(range(0, 3), 1), new FakeSpeech());
    await drill.start();
    const words = ["Good", "morning", "judges"].map((word, offset) => ({
      text: word, start: offset * 0.4, end: offset * 0.4 + 0.3, confidence: 0.95,
    }));
    drill.handle({ kind: "final", words, at: 1.2 });
    expect(drill.drill?.passes.at(-1)?.clean).toBe(true);
    const result = await drill.finish();
    expect(result.take.outcomes.slice(0, 3).every((outcome) => outcome === "clean")).toBe(true);
    expect(result.report.accuracy).toBe(1);
  });

  test("pausing while the microphone connects is not lost", async () => {
    const script = Script.make({ title: "Pitch", body: "Good morning judges.", language: "en" });
    const speech = new GatedSpeech();
    const take = session(script, TakeMode.fullRun, speech);
    await take.start();
    await take.pause();
    speech.holdNextStart = true;
    const resuming = take.resume();
    while (!speech.isHeld) await yieldOnce();
    await take.pause();
    speech.release();
    await resuming;
    expect(take.phase).toBe("paused");
    expect(speech.stops).toBe(2);
  });

  test("two drill passes in one recognised result count twice", async () => {
    const script = Script.make({ title: "Pitch", body: "Good morning judges. We built a coach.", language: "en" });
    const drill = session(script, TakeMode.drill(range(0, 3), 2), new FakeSpeech());
    await drill.start();
    drill.handle({ kind: "final", words: heard("Good morning judges Good morning judges", 0), at: 2.4 });
    expect(drill.drill?.passes.length).toBe(2);
    expect(drill.drill?.isComplete).toBe(true);
  });

  test("a pass completed by finishing is recorded", async () => {
    const script = Script.make({ title: "Pitch", body: "Good morning judges. We built a coach.", language: "en" });
    const drill = session(script, TakeMode.drill(range(0, 3), 2), new FakeSpeech());
    await drill.start();
    drill.handle({ kind: "final", words: heard("Good morning lemons", 0), at: 1.2 });
    const result = await drill.finish();
    expect(result.take.drillPasses.length).toBe(1);
    expect(result.take.drillPasses[0]?.clean).toBe(false);
  });

  test("finishing wins over a pause waiting for the microphone", async () => {
    const script = Script.make({ title: "Pitch", body: "Good morning judges.", language: "en" });
    const speech = new GatedSpeech();
    const take = session(script, TakeMode.fullRun, speech);
    await take.start();
    await take.pause();
    speech.holdNextStart = true;
    const resuming = take.resume();
    while (!speech.isHeld) await yieldOnce();
    await take.pause();
    await take.finish();
    speech.release();
    await resuming;
    expect(take.phase).toBe("finished");
    await take.resume();
    expect(take.phase).toBe("finished");
  });

  /** Live updates arrive before each confirmed result, as from a real microphone. The first pass has an "um",
   *  so its end is only confirmed by the live words of the second pass. */
  test("a pass confirmed by live words keeps the next pass whole", async () => {
    const script = Script.make({ title: "Pitch", body: "Good morning judges. We built a coach.", language: "en" });
    const drill = session(script, TakeMode.drill(range(0, 3), 2), new FakeSpeech());
    await drill.start();
    live(drill, "Good morning", 0.8);
    live(drill, "Good morning um judges", 1.6);
    drill.handle({ kind: "final", words: heard("Good morning um judges", 0), at: 1.6 });
    live(drill, "Good morning", 2.8);
    drill.handle({ kind: "final", words: heard("Good morning judges", 2.0), at: 3.2 });
    expect(cleanPasses(drill)).toEqual([true, true]);
  });

  test("a filler before the last word still ends the pass", async () => {
    const drill = await drillSession(range(0, 3));
    drill.handle({ kind: "final", words: heard("Good morning um judges", 0), at: 1.6 });
    drill.handle({ kind: "final", words: heard("Good morning judges", 2.0), at: 3.2 });
    expect(cleanPasses(drill)).toEqual([true, true]);
  });

  test("a wrong last word is a failed pass not a clean one", async () => {
    const drill = await drillSession(range(0, 3));
    drill.handle({ kind: "final", words: heard("Good morning folks", 0), at: 1.2 });
    drill.handle({ kind: "final", words: heard("Good morning judges", 2.0), at: 3.2 });
    expect(cleanPasses(drill)).toEqual([false, true]);
  });

  test("live words before the next confirmed word do not merge passes", async () => {
    const drill = await drillSession(range(0, 3));
    drill.handle({ kind: "final", words: heard("Good morning um judges", 0), at: 1.6 });
    live(drill, "Good", 2.2);
    drill.handle({ kind: "final", words: heard("Good morning judges", 2.0), at: 3.2 });
    expect(cleanPasses(drill)).toEqual([true, true]);
  });

  test("a two word range fed live word by word", async () => {
    const drill = await drillSession(range(0, 2));
    live(drill, "Good", 0.3);
    live(drill, "Good um", 0.7);
    live(drill, "Good um morning", 1.1);
    drill.handle({ kind: "final", words: heard("Good um morning", 0), at: 1.1 });
    live(drill, "Good", 1.9);
    live(drill, "Good morning", 2.3);
    drill.handle({ kind: "final", words: heard("Good morning", 1.6), at: 2.3 });
    expect(cleanPasses(drill)).toEqual([true, true]);
    const result = await drill.finish();
    expect(result.take.outcomes.slice(0, 2).every((outcome) => outcome === "clean")).toBe(true);
  });

  test("a live update holding the whole pass does not drop the next pass", async () => {
    const drill = await drillSession(range(0, 3));
    live(drill, "Good morning judges", 1.2);
    drill.handle({ kind: "final", words: heard("Good morning judges", 0), at: 1.2 });
    live(drill, "Good morning judges", 2.8);
    drill.handle({ kind: "final", words: heard("Good morning judges", 1.6), at: 2.8 });
    expect(cleanPasses(drill)).toEqual([true, true]);
    const result = await drill.finish();
    expect(result.take.outcomes.slice(0, 3).every((outcome) => outcome === "clean")).toBe(true);
  });

  test("an ad lib inside a pass does not split it", async () => {
    const drill = await drillSession(range(0, 3));
    say(drill, "Good morning dear judges", 0);
    say(drill, "Good morning judges", 2.0);
    expect(cleanPasses(drill)).toEqual([true, true]);
  });

  test("starting the range again ends the attempt before it", async () => {
    const drill = await drillSession(range(0, 3));
    say(drill, "Good morning Good morning judges", 0);
    say(drill, "Good morning judges", 2.4);
    expect(cleanPasses(drill)).toEqual([false, true, true]);
  });

  test("a longer range started again halfway is a failed attempt then a new one", async () => {
    const drill = await drillSession(range(0, 7), { body: "We built a coach that listens closely." });
    say(drill, "We built a coach that listens We built a coach that listens closely", 0);
    expect(cleanPasses(drill)).toEqual([false, true]);
  });

  test("going back within the range is not clean", async () => {
    const drill = await drillSession(range(0, 7), { body: "We built a coach that listens closely." });
    say(drill, "We built a coach that a coach that listens closely", 0);
    expect(cleanPasses(drill)).toEqual([false]);
  });

  test("forgetting the end and starting again is a failed attempt", async () => {
    const drill = await drillSession(range(0, 6), { body: "We built a coach for students." });
    say(drill, "We built a coach for", 0);
    say(drill, "We built a coach for students", 2.5);
    expect(cleanPasses(drill)).toEqual([false, true]);
  });

  test("two ad libbed words before the last word stay in their pass", async () => {
    const drill = await drillSession(range(0, 3));
    say(drill, "Good morning my dear judges", 0);
    say(drill, "Good morning judges", 2.4);
    expect(cleanPasses(drill)).toEqual([true, true]);
  });

  /** Malay goes through a recogniser that gives no word timings. */
  test("passes split without word timings", async () => {
    const drill = await drillSession(range(0, 3));
    "Good morning folks Good morning judges".split(" ").forEach((word, offset) => {
      drill.handle({ kind: "final", words: [{ text: word, confidence: 0.95 }], at: offset * 0.4 });
    });
    expect(cleanPasses(drill)).toEqual([false, true]);
  });

  test("carrying on past the range is not a pass", async () => {
    for (const strictness of ["verbatim", "meaning"] as const) {
      const drill = await drillSession(range(0, 3), { strictness });
      say(drill, "Good morning judges we built a coach", 0);
      say(drill, "Good morning judges", 3.0);
      expect(cleanPasses(drill), strictness).toEqual([true, true]);
    }
  });

  test("a repeated key word said once counts once", async () => {
    const drill = await drillSession(range(0, 6), { body: "Reduce waste, reuse waste, recycle waste.", strictness: "meaning" });
    say(drill, "Reduce waste reuse waste recycle waste", 0);
    expect(drill.drill?.passes.length).toBe(1);
  });

  test("a meaning mode pass ends after a silence", async () => {
    const drill = await drillSession(range(0, 8), {
      passes: 3, body: "Plastic waste harms oceans and kills marine life.", strictness: "meaning",
    });
    say(drill, "Plastic waste harms oceans kills", 0);
    expect(drill.drill?.passes.length === 0).toBe(true);
    drill.handle({ kind: "audioLevel", level: 0.01, at: 4.0 });
    expect(cleanPasses(drill)).toEqual([true]);
  });

  // Round 6, decided: any return to the range's first word, said in either mode or tapped, fails that attempt.

  test("meaning mode starting the range again fails the attempt", async () => {
    const drill = await drillSession(range(0, 7), {
      body: "Good morning judges. We built a coach. Thanks for listening.", strictness: "meaning",
    });
    say(drill, "Good morning judges we built a coach", 0);
    say(drill, "Good morning judges we built", 4);
    say(drill, "Good morning judges we built a coach", 8);
    expect(cleanPasses(drill)).toEqual([true, false, true]);
    expect(drill.drill?.isComplete).toBe(false);
  });

  /** "Plastic waste" is 2 of the sentence's 5 key words, under meaning mode's 60% bar, so that attempt wasn't finished. */
  test("meaning mode starting a one sentence range again fails the attempt", async () => {
    const drill = await drillSession(range(0, 7), {
      body: "Plastic waste harms our oceans every day. We built a coach.", strictness: "meaning",
    });
    say(drill, "Plastic waste", 0);
    say(drill, "Plastic waste harms our oceans every day", 2);
    expect(cleanPasses(drill)).toEqual([false, true]);
  });

  /** The second sentence opens with the same words as the first; saying it is carrying on, not starting again. */
  test("meaning mode a sentence that opens like the first is not a restart", async () => {
    const drill = await drillSession(range(0, 8), {
      passes: 1, body: "Plastic waste kills fish. Plastic waste harms birds.", strictness: "meaning",
    });
    say(drill, "Plastic waste kills fish plastic waste harms birds", 0);
    expect(cleanPasses(drill)).toEqual([true]);
  });

  test("tapping the first word to start again fails the attempt", async () => {
    const drill = await drillSession(range(0, 3));
    say(drill, "Good morning judges", 0);
    say(drill, "Good morning", 2);
    drill.jump(0);
    say(drill, "Good morning judges", 4);
    expect(cleanPasses(drill)).toEqual([true, false, true]);
    expect(drill.drill?.isComplete).toBe(false);
  });

  test("tapping ahead within the range is not clean", async () => {
    const drill = await drillSession(range(0, 3), { passes: 1 });
    say(drill, "Good", 0);
    drill.jump(2);
    say(drill, "judges", 1);
    expect(cleanPasses(drill)).toEqual([false]);
  });

  test("finishing while the microphone connects names no recording", async () => {
    const script = Script.make({ title: "Pitch", body: "Good morning judges.", language: "en" });
    const document = new ScriptDocument(script);
    const speech = new GatedSpeech();
    const take = new RehearsalSession({
      script, document, mode: TakeMode.fullRun, mastery: MasterySnapshot.fresh(document), fade: FadeSettings.default,
      hints: HintSettings.default, speech, recordingFileName: "never.m4a", contextualStrings: [],
      clock: new ManualSessionClock(),
    });
    speech.holdNextStart = true;
    const starting = take.start();
    while (!speech.isHeld) await yieldOnce();
    const result = await take.finish();
    speech.release();
    await starting;
    expect(result.take.audioFileName).toBeUndefined();
    expect(result.recordingSegments.length === 0).toBe(true);
    expect(speech.stops).toBe(1);
  });

  test("a spoken number ending the range is one word", async () => {
    const drill = await drillSession(range(0, 4), { body: "Our team won 25." });
    say(drill, "Our team won twenty five", 0);
    say(drill, "Our team won twenty five", 2.4);
    expect(cleanPasses(drill)).toEqual([true, true]);
  });

  test("a spoken number split across results is one word", async () => {
    const drill = await drillSession(range(0, 4), { body: "Our team won 25." });
    drill.handle({ kind: "final", words: heard("Our team won twenty", 0), at: 1.5 });
    drill.handle({ kind: "final", words: heard("five", 1.6), at: 1.9 });
    expect(cleanPasses(drill)).toEqual([true]);
  });

  test("a stutter on the last word stays in its pass", async () => {
    const drill = await drillSession(range(0, 7), { body: "We built a coach that listens closely." });
    say(drill, "We built a coach that listens close closely", 0);
    say(drill, "We built a coach that listens closely", 3.4);
    expect(cleanPasses(drill)).toEqual([true, true]);
  });

  test("a meaning mode drill counts each saying once", async () => {
    const drill = await drillSession(range(0, 3), { passes: 3, strictness: "meaning" });
    say(drill, "Good morning judges", 0);
    say(drill, "Good morning judges", 1.6);
    expect(drill.drill?.passes.length).toBe(2);
    expect(drill.drill?.isComplete).toBe(false);
  });
});
