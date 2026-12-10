// Rehearsal: the live rehearsal session the rehearsal screen drives, and the answer session for the judge's question
// round. `pause`, `resume` and `finish` await the stream pump, and the tick loop is cancelled through an
// AbortController; `SessionClock.sleep` takes that AbortSignal. The session hands the speech source a RecordingTarget
// for each stretch between pauses, and `RehearsalResult.recordingSegments` holds the recordings as Blobs (join them
// with SpeechIO's `TakeAudio.join`). RehearsalSession journals audio via Support/RecordingJournal and result
// checkpoints via RehearsalCheckpoint.ts (device-local) for crash recovery.
export { AnswerSession, type AnswerSessionOptions } from "./AnswerSession.ts";
export { DrillProgress, LiveToken, type PaceStatus, type RehearsalPhase, type RehearsalResult } from "./LiveState.ts";
export { RehearsalSession, type RehearsalSessionOptions } from "./RehearsalSession.ts";
export type { RecoveredRecording, RecoveredRecordingSegment } from "../Support/RecordingJournal.ts";
export type { LiveCaptureStatus, SpeechConsent } from "../Support/LiveCaptureState.ts";
export { ManualSessionClock, SessionClock, SystemSessionClock } from "./SessionClock.ts";
export { LocalRehearsalCheckpointStore, type RehearsalCheckpoint, type RehearsalCheckpointStore, type RecoveredRehearsal } from "./RehearsalCheckpoint.ts";
