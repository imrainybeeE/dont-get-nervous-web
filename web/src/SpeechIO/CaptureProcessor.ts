import type { TranscriptEvent } from "../ScriptTracking/index.ts";
import type { AnalyserNodeLike } from "./SpeechPlatform.ts";

/** Reports the microphone's input level from a Web Audio analyser on the take's stream.
 *  the analyzer and the recorder from each buffer; in the browser the recogniser and MediaRecorder take the stream
 *  themselves, so only the level is left here. */
export class CaptureProcessor {
  /** A main-thread timer polls 10 times a second, which keeps the meter smooth with
   *  fewer wakeups. */
  static readonly levelsPerSecond = 10;

  readonly #analyser: AnalyserNodeLike;
  readonly #samples: Float32Array;
  readonly #clock: () => number;
  readonly #emit: (event: TranscriptEvent) => void;
  readonly #active: () => boolean;
  #timer: ReturnType<typeof setInterval> | undefined;

  constructor(analyser: AnalyserNodeLike, clock: () => number, emit: (event: TranscriptEvent) => void, active = () => true) {
    analyser.fftSize = 2048;
    this.#analyser = analyser;
    this.#samples = new Float32Array(analyser.fftSize);
    this.#clock = clock;
    this.#emit = emit;
    this.#active = active;
  }

  start(): void {
    this.#timer ??= setInterval(() => {
      const active = this.#active();
      if (active) this.#analyser.getFloatTimeDomainData(this.#samples);
      this.#emit({ kind: "audioLevel", level: active ? CaptureProcessor.level(this.#samples) : 0, at: this.#clock() });
    }, 1000 / CaptureProcessor.levelsPerSecond);
  }

  stop(): void {
    clearInterval(this.#timer);
    this.#timer = undefined;
  }

  /** RMS of the samples on a -50 to 0 dBFS scale, so normal speech moves the meter visibly. */
  static level(samples: Float32Array): number {
    if (samples.length === 0) return 0;
    let sumOfSquares = 0;
    for (const sample of samples) sumOfSquares += sample * sample;
    const rms = Math.sqrt(sumOfSquares / samples.length);
    if (!(rms > 0)) return 0;
    const decibels = 20 * Math.log10(rms);
    return Math.min(1, Math.max(0, (decibels + 50) / 50));
  }
}
