// A Blackout take without a microphone: the real session and tracker fed the approved prototype's scene (a wrong
// word, a filler, a skipped sentence, a restart and a seven-second pause), with the prototype's settings. Unlike the
// shared startDemoRehearsal, the session is returned unstarted, because Blackout starts the take once the room is dark.
import { FadeSettings, HintSettings, MasterySnapshot } from "../../../../src/Memorise/index.ts";
import { RehearsalSession } from "../../../../src/Rehearsal/index.ts";
import { TakeMode } from "../../../../src/RehearsalAnalysis/index.ts";
import { Script, ScriptDocument, type ScriptLanguage } from "../../../../src/ScriptModel/index.ts";
import { ContextualStrings } from "../../../../src/SpeechIO/index.ts";
import { blackoutScene } from "../../../prototypes/blackout-final/scene.ts";
import { DemoSpeechSource } from "../../backend/DemoSpeechSource.ts";

export const demoTitle = "Science fair pitch";

/** Blackout hides every word, so the session grades each as said from memory and its hint scheduler can fire. */
export const blackoutFade = FadeSettings.make({ cleanRoundsToInitial: 0, cleanRoundsToHidden: 0 });

export function demoScript(body: string, language: ScriptLanguage): Script {
  return Script.make({ title: demoTitle, body, language });
}

export function createDemoSession(script: Script, { speed = 1, hints = true }: { speed?: number; hints?: boolean } = {}): RehearsalSession {
  const document = new ScriptDocument(script);
  return new RehearsalSession({
    script, document, mode: TakeMode.fullRun, mastery: MasterySnapshot.fresh(document),
    fade: blackoutFade, hints: HintSettings.make({ enabled: hints }),
    speech: new DemoSpeechSource(blackoutScene(script, document), { speed }), recordingFileName: undefined,
    contextualStrings: ContextualStrings.from(document),
  });
}
