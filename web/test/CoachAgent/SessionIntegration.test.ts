import { expect, test } from "vitest";
import { FadeSettings, HintSettings, MasterySnapshot } from "../../src/Memorise/index.ts";
import { AnswerSession, ManualSessionClock, RehearsalSession } from "../../src/Rehearsal/index.ts";
import { TakeMode } from "../../src/RehearsalAnalysis/index.ts";
import { Script, ScriptDocument } from "../../src/ScriptModel/index.ts";
import type { LiveCaptureStatus } from "../../src/Support/LiveCaptureState.ts";
import { FakeSpeech, heard } from "../Rehearsal/Fakes.ts";

class StatusSpeech extends FakeSpeech {
  captureStatus: LiveCaptureStatus = { needsConsent: false, mode: "inactive", interruptions: 0, wakeLock: "inactive" };
  listeners = new Set<() => void>();
  fail = true;
  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => { this.listeners.delete(listener); };
  }
  publish(update: Partial<LiveCaptureStatus>): void {
    this.captureStatus = { ...this.captureStatus, ...update };
    for (const listener of this.listeners) listener();
  }
  override async start(request: Parameters<FakeSpeech["start"]>[0]) {
    if (this.fail) {
      this.publish({ needsConsent: true });
      throw new Error("Speech consent needed");
    }
    this.publish({ needsConsent: false, mode: "recognitionOnly" });
    return super.start(request);
  }
}

test("answer capture status notifies observers, a consent retry clears the error, and finish unsubscribes", async () => {
  const script = Script.make({ title: "Pitch", body: "Hello.", language: "en" });
  const speech = new StatusSpeech();
  const session = new AnswerSession({ script, speech, contextualStrings: [] });
  const statuses: boolean[] = [];
  session.subscribe(() => statuses.push(session.needsSpeechConsent));
  await session.start();
  expect(session.phase).toBe("ready");
  expect(session.errorMessage).toBe("Speech consent needed");
  expect(statuses).toContain(true);
  speech.fail = false;
  await session.start();
  expect(session.phase).toBe("listening");
  expect(session.errorMessage).toBeUndefined();
  const revision = session.revision;
  speech.publish({ interruptions: 1, interruption: "Recognition restarted" });
  expect(session.revision).toBeGreaterThan(revision);
  expect(session.captureStatus?.interruptions).toBe(1);
  await session.finish();
  expect(speech.listeners.size).toBe(0);
});

function makeDrill(body: string, sentence: number) {
  const script = Script.make({ title: "Pitch", body, language: "en", strictness: "meaning" });
  const document = new ScriptDocument(script);
  const range = document.sentences[sentence]!.tokenRange;
  const clock = new ManualSessionClock();
  const session = new RehearsalSession({
    script, document, mode: TakeMode.drill(range, 2), mastery: MasterySnapshot.fresh(document),
    fade: FadeSettings.default, hints: HintSettings.default, speech: new FakeSpeech(),
    recordingFileName: undefined, contextualStrings: [], clock,
  });
  return { session, range };
}

test("the initial meaning drill tracks a spoken restart of a non-first sentence", async () => {
  const { session } = makeDrill("Welcome everyone. Plastic waste harms our oceans every day.", 1);
  await session.start();
  try {
    session.handle({ kind: "final", words: heard("Plastic waste", 0), at: 0.9 });
    session.handle({ kind: "final", words: heard("Plastic waste harms our oceans every day", 2), at: 5.4 });
    expect(session.drill?.passes.map(pass => pass.clean)).toEqual([false, true]);
  } finally { await session.finish(); }
});

test("tapping the start of a meaning drill before any speech does not fail a pass", async () => {
  const { session, range } = makeDrill("Our team built a coach that listens closely.", 0);
  await session.start();
  try {
    session.jump(range.lowerBound);
    expect(session.drill?.passes).toEqual([]);
    session.handle({ kind: "final", words: heard("team built", 0), at: 0.9 });
    session.jump(range.lowerBound);
    expect(session.drill?.passes.map(pass => pass.clean)).toEqual([false]);
  } finally { await session.finish(); }
});
