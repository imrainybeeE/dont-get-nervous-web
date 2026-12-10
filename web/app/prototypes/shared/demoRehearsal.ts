// A real rehearsal (the real tracker and session) fed by a replayed transcript of the English sample speech, with a
// wrong word, a filler and a skipped sentence, so prototypes animate the backend's actual word events.
import { FadeSettings, HintSettings, MasterySnapshot } from "../../../src/Memorise/index.ts";
import { RehearsalSession, type RehearsalResult } from "../../../src/Rehearsal/index.ts";
import { TakeMode } from "../../../src/RehearsalAnalysis/index.ts";
import { Script, ScriptDocument, type ScriptLanguage } from "../../../src/ScriptModel/index.ts";
import { ContextualStrings } from "../../../src/SpeechIO/index.ts";
import type { TranscriptEvent } from "../../../src/ScriptTracking/index.ts";
import { buildDemoTranscript, DemoSpeechSource } from "../../src/backend/DemoSpeechSource.ts";
import englishBody from "../../../../samples/pitch-en.txt?raw";

export interface DemoRehearsal {
  session: RehearsalSession;
  document: ScriptDocument;
  /** Resolves with the result once the replayed transcript has ended and the take is finished. */
  finished: Promise<RehearsalResult>;
  stop(): Promise<void>;
}

export interface DemoOptions {
  /** 1 is about 150 words a minute. */
  speed?: number;
  /** Include a wrong word, a filler and a skipped sentence (English sample only). */
  slips?: boolean;
  /** Another script; defaults to the English sample. */
  body?: string;
  language?: ScriptLanguage;
  /** Builds the transcript instead of the default slips, for scenes such as a restart or a long pause. */
  transcript?: (script: Script, document: ScriptDocument) => TranscriptEvent[];
  fade?: FadeSettings;
  hints?: HintSettings;
}

export async function startDemoRehearsal({
  speed = 1, slips = true, body = englishBody, language = "en", transcript: build, fade = FadeSettings.default,
  hints = HintSettings.default,
}: DemoOptions = {}): Promise<DemoRehearsal> {
  const script = Script.make({ title: "Science fair pitch", body, language });
  const document = new ScriptDocument(script);
  const index = (text: string) => document.tokens.findIndex((token) => token.text === text);
  const transcript = build ? build(script, document) : buildDemoTranscript(script, slips && language === "en"
    ? { swapWord: { index: index("problem"), replacement: "puzzle" }, filler: { beforeToken: index("forty") }, skipSentence: 3 }
    : {});
  const session = new RehearsalSession({
    script, document, mode: TakeMode.fullRun, mastery: MasterySnapshot.fresh(document),
    fade, hints,
    speech: new DemoSpeechSource(transcript, { speed }), recordingFileName: undefined,
    contextualStrings: ContextualStrings.from(document),
  });
  await session.start();
  // Take time stops while paused, so a paused take never finishes under the speaker.
  const end = (transcript.at(-1)?.at ?? 0) / speed + 0.6;
  const finished = new Promise<RehearsalResult>((resolve, reject) => {
    const timer = setInterval(() => {
      if (session.phase === "finished") { clearInterval(timer); return; }
      if (session.phase !== "listening" || session.elapsed < end) return;
      clearInterval(timer);
      session.finish().then(resolve, reject);
    }, 100);
  });
  return { session, document, finished, stop: async () => { await session.finish(); } };
}
