import { JudgeAnswer } from "../CoachAgent/index.ts";
import type { Script, ScriptLanguage } from "../ScriptModel/index.ts";
import { FillerWords, type HeardWord, type RecognitionRequest, type SpeechSource, type TranscriptEvent } from "../ScriptTracking/index.ts";
import type { AsyncStream } from "../Support/AsyncStream.ts";
import type { LiveCaptureObservable, LiveCaptureStatus } from "../Support/LiveCaptureState.ts";
import { Observable } from "../Support/Observable.ts";
import type { RehearsalPhase } from "./LiveState.ts";
import { messageOf } from "./RehearsalSession.ts";

export interface AnswerSessionOptions {
  script: Script;
  speech: SpeechSource;
  /** Helps the recogniser with the script's names and jargon, which answers often repeat. */
  contextualStrings: string[];
}

/** Listens to one spoken answer in the judge round. The UI shows `transcript` as it grows and calls `finish()` when
 *  the student is done; the result goes to `Judge.assess`. */
export class AnswerSession extends Observable {
  #phase: RehearsalPhase = "ready";
  /** Confirmed words plus the recogniser's live guess. */
  #transcript = "";
  #audioLevel = 0;
  #errorMessage: string | undefined;

  readonly #language: ScriptLanguage;
  readonly #speech: SpeechSource & LiveCaptureObservable;
  #unsubscribeCapture: (() => void) | undefined;
  readonly #request: RecognitionRequest;
  #confirmed: HeardWord[] = [];
  #live: HeardWord[] = [];
  #lastLive: { words: HeardWord[]; at: number } | undefined;
  #interrupted = false;
  /** When words were first heard and last confirmed, for answers whose words have no times (Malay). */
  #firstHeardAt: number | undefined;
  #lastConfirmedAt: number | undefined;
  #stream: AsyncStream<TranscriptEvent> | undefined;
  #pumpTask: Promise<void> | undefined;
  #finishTask: Promise<JudgeAnswer> | undefined;

  constructor({ script, speech, contextualStrings }: AnswerSessionOptions) {
    super();
    this.#language = script.language;
    this.#speech = speech;
    this.#unsubscribeCapture = this.#speech.subscribe?.(() => this.changed());
    this.#request = {
      language: script.language, localeIdentifier: script.localeIdentifier, contextualStrings: [...contextualStrings], recording: undefined,
    };
  }

  get phase(): RehearsalPhase { return this.#phase; }
  /** Confirmed words plus the recogniser's live guess. */
  get transcript(): string { return this.#transcript; }
  get audioLevel(): number { return this.#audioLevel; }
  get errorMessage(): string | undefined { return this.#errorMessage; }
  get captureStatus(): Readonly<LiveCaptureStatus> | undefined { return this.#speech.captureStatus; }
  get needsSpeechConsent(): boolean { return this.captureStatus?.needsConsent ?? false; }

  async start(): Promise<void> {
    if (this.#phase !== "ready" || this.#finishTask) return;
    this.#phase = "listening";
    this.#errorMessage = undefined;
    this.changed();
    if (this.#finishTask) return;
    let stream: AsyncStream<TranscriptEvent>;
    try {
      stream = await this.#speech.start({ ...this.#request, contextualStrings: [...this.#request.contextualStrings] });
    } catch (error) {
      this.#errorMessage = messageOf(error);
      if (this.#finishTask === undefined) this.#phase = "ready";
      this.changed();
      return;
    }
    // Finished while the microphone was connecting: stop it now that it's running.
    if (this.#currentPhase() !== "listening" || this.#finishTask !== undefined) {
      await this.#stopSpeech(stream);
      return;
    }
    this.#stream = stream;
    this.#pumpTask = this.#pump(stream);
  }

  /** Stops listening. Safe to call more than once; later calls return the same answer. */
  finish(): Promise<JudgeAnswer> {
    this.#finishTask ??= Promise.resolve().then(() => this.#complete());
    return this.#finishTask.then((answer) => ({ ...answer }));
  }

  async #complete(): Promise<JudgeAnswer> {
    // A connection that has not been accepted owns its own shutdown in start().
    if (this.#stream) await this.#stopSpeech(this.#stream);
    if (this.#pumpTask) await this.#pumpTask;
    this.#phase = "finished";
    this.#unsubscribeCapture?.();
    this.#unsubscribeCapture = undefined;
    const recovered = this.#interrupted ? this.#lastLive : undefined;
    const words = [...this.#confirmed, ...(recovered?.words ?? [])];
    this.#live = [];
    this.#transcript = AnswerSession.joined(words, this.#language);
    this.changed();
    const last = recovered?.at ?? this.#lastConfirmedAt;
    const untimed = last === undefined ? 0 : Math.max(last - (this.#firstHeardAt ?? last), 0);
    return AnswerSession.answer(words, this.#language, untimed);
  }

  async #stopSpeech(stream: AsyncStream<TranscriptEvent>): Promise<void> {
    try {
      await this.#speech.stop();
    } catch (error) {
      this.#errorMessage = messageOf(error);
      if (this.#stream === stream && this.#phase !== "finished") this.#interrupt();
      // A rejected stop may leave the stream open; drain its remaining confirmed words.
      stream.continuation.finish();
      this.changed();
    }
  }

  async #pump(stream: AsyncStream<TranscriptEvent>): Promise<void> {
    try {
      for await (const event of stream) this.handle(event);
      if (!this.#finishTask && this.#phase === "listening") {
        this.#interrupt();
        this.changed();
      }
    } catch (error) {
      this.#errorMessage = messageOf(error);
      this.#interrupt();
      this.changed();
    }
  }

  #interrupt(): void {
    this.#interrupted = true;
    if (!this.#finishTask && this.#phase === "listening") this.#phase = "paused";
    this.#audioLevel = 0;
    this.#live = this.#lastLive?.words ?? [];
    this.#transcript = AnswerSession.joined([...this.#confirmed, ...this.#live], this.#language);
  }

  /** Reads the phase afresh after an `await`, where `finish()` may have changed it. */
  #currentPhase(): RehearsalPhase {
    return this.#phase;
  }

  // Testing seam

  handle(event: TranscriptEvent): void {
    if (this.#phase !== "listening") return;
    switch (event.kind) {
      case "final":
        this.#confirmed = [...this.#confirmed, ...event.words.map((word) => ({ ...word }))];
        this.#live = [];
        this.#lastLive = undefined;
        if (event.words.length > 0) {
          this.#firstHeardAt = this.#firstHeardAt ?? event.at;
          this.#lastConfirmedAt = event.at;
        }
        break;
      case "volatile":
        this.#live = event.words.map((word) => ({ ...word }));
        if (event.words.length > 0) {
          this.#firstHeardAt = this.#firstHeardAt ?? event.at;
          // Browser shutdown withdraws the interim suffix before reporting an interruption.
          this.#lastLive = { words: this.#live, at: event.at };
        }
        break;
      case "audioLevel":
        this.#audioLevel = event.level;
        break;
      case "ended":
        if (!this.#finishTask) {
          this.#interrupt();
        } else {
          this.#live = [];
        }
        break;
    }
    this.#transcript = AnswerSession.joined([...this.#confirmed, ...this.#live], this.#language);
    this.changed();
  }

  // Measuring

  /** `untimedDuration` is used when the words have no times: from when words were first heard to the last result. */
  static answer(words: readonly HeardWord[], language: ScriptLanguage, untimedDuration: number): JudgeAnswer {
    const starts = words.flatMap((word) => (word.start === undefined ? [] : [word.start]));
    const ends = words.flatMap((word) => {
      const end = word.end ?? word.start;
      return end === undefined ? [] : [end];
    });
    const first = starts.length > 0 ? starts.reduce((a, b) => Math.min(a, b)) : undefined;
    const last = ends.length > 0 ? ends.reduce((a, b) => Math.max(a, b)) : undefined;
    const duration =
      first !== undefined && last !== undefined ? Math.max(last - first, 0) : words.length === 0 ? 0 : untimedDuration;
    let longest: number | undefined;
    for (let index = 1; index < words.length; index++) {
      const end = words[index - 1]!.end;
      const start = words[index]!.start;
      if (end === undefined || start === undefined) continue;
      longest = Math.max(longest ?? 0, start - end);
    }
    return JudgeAnswer.make({
      text: AnswerSession.joined(words, language), duration,
      fillerCount: words.filter((word) => FillerWords.isFiller(word.text, language)).length, longestPause: longest,
    });
  }

  /** Mandarin is written without spaces between words. */
  static joined(words: readonly HeardWord[], language: ScriptLanguage): string {
    return words.map((word) => word.text).join(language === "zh" ? "" : " ");
  }
}
