// SpeechIO: speech recognition, the microphone, and take recording and playback, on the browser's Web Speech API,
// getUserMedia, Web Audio and MediaRecorder.
// - LiveSpeechSource.ts: the microphone and SpeechRecognition. It reports optional recording failures through
//   onRecordingUnavailable and recordingError.
// - FileSpeechSource.ts: plays a file through Web Audio into `SpeechRecognition.start(track)`.
// - Transcription.ts: one recognition session after another for a take.
// - SpeechModels.ts: `SpeechRecognition.available` and `install`. Call `install` directly inside a user gesture;
//   browsers reject it otherwise. The first status may be "notYetChecked": downloadable can mask an already
//   installed pack until this site calls install.
// - CaptureProcessor.ts: the level meter on a Web Audio analyser.
// - TakeRecorder.ts: MediaRecorder, MP4 where the browser records it.
// - CheckpointRecorder.ts and ScreenWakeLock.ts: independently finalized recovery parts and screen lifecycle.
// - TakePlayer.ts: an audio element. TakeAudio.ts: OfflineAudioContext decoding, joined as WAV.
// - SpeechPlatform.ts: the browser APIs above, injected so tests run with fakes.
export { ContextualStrings } from "./ContextualStrings.ts";
export { FileSpeechSource } from "./FileSpeechSource.ts";
export { LiveSpeechSource, type SpeechCaptureStatus, type SpeechSourceOptions } from "./LiveSpeechSource.ts";
export { SpeechIOError, type SpeechIOErrorReason } from "./SpeechIOError.ts";
export { SpeechModels, type SpeechModelStatus } from "./SpeechModels.ts";
export { browserSpeechPlatform, type SpeechPlatform } from "./SpeechPlatform.ts";
export { TakeAudio } from "./TakeAudio.ts";
export { TakePlayer } from "./TakePlayer.ts";
export { TakeRecorder } from "./TakeRecorder.ts";
