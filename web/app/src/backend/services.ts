// What the library needs only to coach, judge, rehearse, sign in, import or back up: a chunk of its own, loaded while
// Home is idle and never before it. Evaluating it registers it with Backend; code that calls Backend's synchronous
// entry points to these (createJudge, createCoachAgent, createAnswerSession, createGoogleAuth, router, importer)
// imports this module, so it is always here first.
import { CoachAgent, Judge, ProviderRouter } from "../../../src/CoachAgent/index.ts";
import { GoogleAuth, GoogleDriveRemoteStore } from "../../../src/GoogleSync/index.ts";
import { AnswerSession, RehearsalSession } from "../../../src/Rehearsal/index.ts";
import { ScriptImporter } from "../../../src/ScriptImport/index.ts";
import { ContextualStrings, LiveSpeechSource, TakeAudio } from "../../../src/SpeechIO/index.ts";
import { Backup, StoredCoachToolbox, SyncEngine } from "../../../src/Storage/index.ts";
import { registerBackendServices } from "./Backend.ts";
import { buildDemoTranscript, DemoSpeechSource } from "./DemoSpeechSource.ts";
import { recoveredAudio } from "./recoveredAudio.ts";

export const services = {
  CoachAgent, Judge, ProviderRouter, GoogleAuth, GoogleDriveRemoteStore, AnswerSession, RehearsalSession, ScriptImporter,
  ContextualStrings, LiveSpeechSource, TakeAudio, Backup, StoredCoachToolbox, SyncEngine, buildDemoTranscript, DemoSpeechSource, recoveredAudio,
};
export type BackendServices = typeof services;

registerBackendServices(services);
