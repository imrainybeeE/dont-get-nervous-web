export type SpeechIOErrorReason =
  | { kind: "microphonePermissionDenied" }
  | { kind: "modelNotInstalled"; locale: string }
  | { kind: "unsupportedLocale"; locale: string }
  | { kind: "audioEngine"; message: string }
  | { kind: "recognizer"; message: string }
  /** The browser has no SpeechRecognition at all. */
  | { kind: "noRecognizer" }
  /** The browser cannot recognise this language on the device, and the app did not allow its cloud recogniser. */
  | { kind: "onDeviceUnavailable"; locale: string }
  | { kind: "needsConsent"; locale: string }
  /** The browser refuses its own speech service: speech recognition is turned off for it, or (in an app built on
   *  WebKit) the app never asked the system for it. */
  | { kind: "serviceNotAllowed" }
  /** The browser lacks a feature this needs. */
  | { kind: "unsupported"; message: string }
  | { kind: "undecodableRecording"; message: string };

export class SpeechIOError extends Error {
  readonly reason: SpeechIOErrorReason;

  constructor(reason: SpeechIOErrorReason) {
    super(SpeechIOError.describe(reason));
    this.name = "SpeechIOError";
    this.reason = reason;
  }

  private static describe(reason: SpeechIOErrorReason): string {
    switch (reason.kind) {
      case "microphonePermissionDenied": return "Microphone access was denied.";
      case "modelNotInstalled": return `The ${reason.locale} speech model is not installed.`;
      case "unsupportedLocale": return `Speech recognition does not support ${reason.locale}.`;
      case "audioEngine": return reason.message;
      case "recognizer": return reason.message;
      case "noRecognizer": return "This browser has no speech recognition.";
      case "onDeviceUnavailable": return `This browser cannot recognise ${reason.locale} speech on this device.`;
      case "needsConsent": return "On-device speech recognition is unavailable. Using the browser’s speech service may send audio to Apple or Google. Choose whether to allow it.";
      case "serviceNotAllowed": return "This browser is not allowed to use its speech service.";
      case "unsupported": return reason.message;
      case "undecodableRecording": return reason.message;
    }
  }
}

/** A short description of any thrown value, for wrapping it in a SpeechIOError message. */
export function describeError(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** Incoming recordings remain intact; a browser may lack a decoder for some formats. */
export function undecodableRecording(error?: unknown): SpeechIOError {
  const detail = error === undefined ? "" : ` (${describeError(error)})`;
  return new SpeechIOError({ kind: "undecodableRecording", message: `This browser cannot decode the recording. Its audio format may be unsupported, or the file may be damaged.${detail}` });
}
