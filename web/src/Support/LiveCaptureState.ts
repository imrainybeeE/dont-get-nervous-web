/** Browser-only capture policy; never part of a synced script or take. */
export type SpeechConsent = "notAsked" | "allowed" | "onDeviceOnly";

export interface LiveCaptureStatus {
  needsConsent: boolean;
  mode: "inactive" | "recognitionAndRecording" | "recognitionOnly";
  /** The latest gap remains visible even if recognition restarts successfully. */
  interruption?: string;
  interruptions: number;
  wakeLock: "inactive" | "requesting" | "held" | "unavailable";
  recordingError?: string;
  checkpointError?: string;
}

/** Optional web capture diagnostics, outside the shared SpeechSource contract. */
export interface LiveCaptureObservable {
  readonly captureStatus?: Readonly<LiveCaptureStatus>;
  subscribe?(listener: () => void): () => void;
}
