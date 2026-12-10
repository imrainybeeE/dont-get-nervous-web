import { describeError, SpeechIOError } from "./SpeechIOError.ts";
import type { MediaRecorderLike, MediaStreamLike, SpeechPlatform } from "./SpeechPlatform.ts";

/** Records a take as small mono speech audio with MediaRecorder. Opus at 16 kHz would be smallest, but browsers
 *  differ in what they record, so this picks the first container the browser can record, preferring MP4, which every
 *  accepts and plays. */
export class TakeRecorder {
  /** Only AAC in MP4: synced recordings must be ones every browser accepts (.m4a, .mp4, .wav) and plays, and
   *  Opus-in-MP4 or WebM may not play there. A browser that cannot record AAC (Firefox) records no audio, as when
   *  recordings are turned off. */
  static readonly mimeTypes = ["audio/mp4;codecs=mp4a.40.2"];
  /** The encoder bit rate. Browsers clamp it to what their encoder supports. */
  static readonly bitsPerSecond = 16_000;

  /** The type this browser would record, or undefined if it cannot record audio. */
  static mimeType(platform: SpeechPlatform): string | undefined {
    const recorder = platform.MediaRecorder;
    return recorder ? TakeRecorder.mimeTypes.find((type) => recorder.isTypeSupported(type)) : undefined;
  }

  readonly #recorder: MediaRecorderLike;
  readonly #requestedType: string;
  readonly #chunks: Blob[] = [];
  readonly #stopped: Promise<void>;
  #error: unknown;
  #hasError = false;

  /** Starts recording `stream` at once. */
  constructor(stream: MediaStreamLike, platform: SpeechPlatform, onFailure?: (error: SpeechIOError) => void,
    onChunk?: (audio: Blob, sequence: number) => void) {
    const Recorder = platform.MediaRecorder;
    const mimeType = TakeRecorder.mimeType(platform);
    if (!Recorder || mimeType === undefined) {
      throw new SpeechIOError({ kind: "audioEngine", message: "This browser cannot record audio." });
    }
    let recorder: MediaRecorderLike;
    try {
      recorder = new Recorder(stream, { mimeType, audioBitsPerSecond: TakeRecorder.bitsPerSecond });
    } catch (error) {
      throw new SpeechIOError({ kind: "audioEngine", message: `Could not create the recording: ${describeError(error)}` });
    }
    this.#recorder = recorder;
    this.#requestedType = mimeType;
    this.#stopped = new Promise<void>((resolve) => {
      recorder.onstop = () => resolve();
    });
    recorder.ondataavailable = (event) => {
      if (event.data.size > 0) {
        const sequence = this.#chunks.length;
        this.#chunks.push(event.data);
        onChunk?.(event.data, sequence);
      }
    };
    recorder.onerror = (event) => {
      this.#error ??= event.error ?? "MediaRecorder error";
      this.#hasError = true;
      onFailure?.(new SpeechIOError({ kind: "audioEngine", message: `Recording failed: ${describeError(this.#error)}` }));
    };
    try {
      // A timeslice hands over data as it goes.
      recorder.start(1000);
    } catch (error) {
      this.cancel();
      throw new SpeechIOError({ kind: "audioEngine", message: `Could not start the recording: ${describeError(error)}` });
    }
  }

  get mimeType(): string {
    return this.#recorder.mimeType || this.#requestedType;
  }

  /** Wait for the final dataavailable/stop pair before returning audio. A broken encoder may never send stop. */
  async finish(): Promise<Blob> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      if (this.#recorder.state !== "inactive") this.#recorder.stop();
      await Promise.race([
        this.#stopped,
        new Promise<never>((_, reject) => {
          timer = setTimeout(() => reject(new SpeechIOError({ kind: "audioEngine", message: "Recording unavailable: the encoder did not finish." })), 5000);
        }),
      ]);
      if (this.#hasError) {
        throw new SpeechIOError({ kind: "audioEngine", message: `Recording failed: ${describeError(this.#error)}` });
      }
      const audio = new Blob(this.#chunks, { type: this.mimeType });
      if (audio.size === 0) throw new SpeechIOError({ kind: "audioEngine", message: "Recording unavailable: the encoder produced no audio." });
      return audio;
    } finally {
      clearTimeout(timer);
      this.#detach();
    }
  }

  #detach(): void {
    this.#recorder.ondataavailable = null;
    this.#recorder.onerror = null;
    this.#recorder.onstop = null;
  }

  /** Stops and discards the recording. */
  cancel(): void {
    this.#detach();
    try {
      if (this.#recorder.state !== "inactive") this.#recorder.stop();
    } catch { /* A failed encoder may already be unusable. */ }
    this.#chunks.length = 0;
  }
}
