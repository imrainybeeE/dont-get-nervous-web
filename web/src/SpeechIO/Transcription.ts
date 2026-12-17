import type { RecognitionRequest, TranscriptEvent } from "../ScriptTracking/index.ts";
import { describeError, SpeechIOError } from "./SpeechIOError.ts";
import type { ReadyRecognizer } from "./SpeechModels.ts";
import type {
  MediaStreamTrackLike,
  SpeechPlatform,
  SpeechRecognitionErrorEventLike,
  SpeechRecognitionEventLike,
  SpeechRecognitionLike,
  SpeechRecognitionResultLike,
} from "./SpeechPlatform.ts";
import { TranscriptMapping } from "./TranscriptMapping.ts";

export interface TranscriptionOptions {
  request: RecognitionRequest;
  recognizer: ReadyRecognizer;
  platform: SpeechPlatform;
  /** Recognise this track with `start(track)`; undefined listens to the microphone with `start()`. */
  track?: MediaStreamTrackLike | undefined;
  /** Seconds on the take timeline. */
  clock: () => number;
  /** File audio cannot be recovered across recognition sessions. */
  continuousFile?: boolean;
  ready?: () => void;
  interrupted?: (message: string) => void;
  emit: (event: TranscriptEvent) => void;
  /** A failure that ends the transcription. Called at most once, and never after `stop` or `cancel` returns. */
  fail: (error: SpeechIOError) => void;
}

/** Runs the browser recogniser for one take and emits a transcript event for every result.
 *  analyzer one audio stream to its end; a browser recognition session stops by itself after silence or a time limit,
 *  so this starts a new session each time and keeps the take timeline across them. Each session is a new
 *  SpeechRecognition object, so a late event from an old one cannot be mistaken for the current one. */
export class Transcription {
  /** A stop waits this long for the recogniser to deliver its last results and end. */
  static readonly stopTimeout = 3;
  /** Sessions that end this soon without a result count as failed starts; this many in a row ends the take. */
  static readonly quickEndSeconds = 1;
  static readonly quickEndLimit = 3;
  static readonly liveStartupTimeout = 5_000;
  static readonly liveStallRetries = 2;
  static readonly voicedSamplesBeforeRestart = 30;

  readonly #options: TranscriptionOptions;
  #recognition: SpeechRecognitionLike | undefined;
  #sessionStart = 0;
  #sessionHeard = false;
  /** Results of the current session already emitted as final events. */
  #finals = 0;
  /** Texts of the provisional suffix consumers currently hold. */
  #volatile: string[] = [];
  /** When each word of the current session's interim results first appeared, by result index. */
  #interims = new Map<number, number[]>();
  #usePhrases = true;
  #quickEnds = 0;
  #stopping: (() => void) | undefined;
  #done = false;
  #stopAt: number | undefined;
  #readyTimer: ReturnType<typeof setTimeout> | undefined;
  #restartTimer: ReturnType<typeof setTimeout> | undefined;
  #voicedSamples = 0;
  #stallRetries = 0;

  constructor(options: TranscriptionOptions) {
    this.#options = options;
  }

  /** Starts the first session. Throws a SpeechIOError if the recogniser refuses to start. */
  start(): void {
    this.#begin();
  }

  /** Asks the recogniser for its last results and waits for it to end, then releases it. */
  async stop(end = this.#options.clock()): Promise<void> {
    const recognition = this.#recognition;
    if (this.#done) return;
    if (!recognition) { this.cancel(); return; }
    this.#stopAt = end;
    clearTimeout(this.#readyTimer);
    this.#readyTimer = undefined;
    let timer: ReturnType<typeof setTimeout> | undefined;
    await new Promise<void>((resolve) => {
      this.#stopping = resolve;
      timer = setTimeout(() => {
        this.#fail(new SpeechIOError({ kind: "recognizer", message: "Speech recognition timed out; transcription may be incomplete." }));
      }, Transcription.stopTimeout * 1000);
      try {
        recognition.stop();
      } catch (error) {
        this.#fail(new SpeechIOError({ kind: "recognizer", message: `Could not stop speech recognition: ${describeError(error)}` }));
      }
    });
    clearTimeout(timer);
    this.cancel();
  }

  /** Ends at once, discarding results the recogniser has not delivered. */
  cancel(): void {
    if (this.#done) return;
    this.#done = true;
    clearTimeout(this.#restartTimer);
    this.#restartTimer = undefined;
    this.#withdraw();
    const recognition = this.#detach();
    try { recognition?.abort(); } catch { /* Already stopped by the browser. */ }
    const stopping = this.#stopping;
    this.#stopping = undefined;
    stopping?.();
  }

  #withdraw(at = this.#stopAt ?? this.#options.clock()): void {
    if (this.#volatile.length === 0) return;
    this.#volatile = [];
    this.#options.emit({ kind: "volatile", words: [], at });
  }

  #begin(): void {
    const { request, recognizer, platform, track, clock } = this.#options;
    const recognition = new recognizer.recognition();
    recognition.lang = request.localeIdentifier;
    recognition.continuous = true;
    recognition.interimResults = true;
    recognition.maxAlternatives = 1;
    if (recognizer.processLocally) {
      if (!("processLocally" in recognition)) {
        throw new SpeechIOError({ kind: "onDeviceUnavailable", locale: request.localeIdentifier });
      }
      recognition.processLocally = true;
      // A partially implemented recogniser must not silently fall back to cloud processing.
      if (recognition.processLocally !== true) {
        throw new SpeechIOError({ kind: "onDeviceUnavailable", locale: request.localeIdentifier });
      }
    }
    // Cloud speech consent covers audio, not private script text used for contextual biasing.
    if (recognizer.processLocally && this.#usePhrases && platform.makePhrase && recognition.phrases) {
      for (const text of request.contextualStrings) recognition.phrases.push(platform.makePhrase(text));
    }
    recognition.onstart = () => {
      if (recognition !== this.#recognition || this.#done || this.#stopping) return;
      clearTimeout(this.#readyTimer);
      this.#readyTimer = undefined;
      this.#options.ready?.();
    };
    recognition.onresult = (event) => {
      if (recognition === this.#recognition) this.#handleResults(event);
    };
    recognition.onerror = (event) => {
      if (recognition === this.#recognition) this.#handleError(event);
    };
    recognition.onend = () => {
      if (recognition === this.#recognition) this.#handleEnd();
    };
    this.#recognition = recognition;
    this.#sessionStart = clock();
    this.#sessionHeard = false;
    this.#voicedSamples = 0;
    this.#finals = 0;
    this.#interims.clear();
    if (this.#options.continuousFile) {
      this.#readyTimer = setTimeout(() => this.#fileInterrupted(), 3000);
    } else {
      this.#readyTimer = setTimeout(() => this.#stalled("Speech recognition did not start."), Transcription.liveStartupTimeout);
    }
    try {
      if (track) recognition.start(track);
      else recognition.start();
    } catch (error) {
      this.#detach();
      throw new SpeechIOError({ kind: "recognizer", message: `Could not start speech recognition: ${describeError(error)}` });
    }
  }

  #handleResults(event: SpeechRecognitionEventLike): void {
    const { request, emit } = this.#options;
    const results = event.results;
    this.#sessionHeard = true;
    this.#voicedSamples = 0;
    if (!this.#options.continuousFile) {
      clearTimeout(this.#readyTimer);
      this.#readyTimer = undefined;
    }
    // The list holds the session's final results, then its interim ones; finals never change once given.
    // The browser may replace the entire interim suffix, not merely its first N words.
    // Withdraw before any final so the tracker cannot commit against an obsolete suffix.
    if (results[this.#finals]?.isFinal) this.#withdraw(this.#time(results[this.#finals]));
    for (let result = results[this.#finals]; result?.isFinal === true; result = results[this.#finals]) {
      const final = TranscriptMapping.event(
        { text: result[0]?.transcript ?? "", end: this.#time(result), start: this.#startTime(result), isFinal: true, confidence: result[0]?.confidence },
        request.language,
      );
      if (final.kind === "final" && final.words.length === 1 && final.words[0] && final.words[0].end === undefined &&
          result.speechEndTime !== undefined && Number.isFinite(result.speechEndTime) && result.speechEndTime >= 0) {
        final.words[0].end = final.at;
      }
      const heard = this.#interims.get(this.#finals) ?? [];
      this.#interims.delete(this.#finals);
      // Browsers time a result at most, not each word. Untimed words would all share the result's end, so
      // a report would play each phrase from its end and find no pauses. Instead each word takes the time it first
      // appeared in the interim results, which lags the voice by the recogniser's delay, as live words' times do.
      if (final.kind === "final" && heard.length > 0 && final.words.every((word) => word.start === undefined && word.end === undefined)) {
        const { words, at } = final;
        const known = Math.min(heard.length, words.length);
        const after = heard[known - 1]!;
        // Words only the final has came after the interim ones.
        words.forEach((word, index) => {
          word.start = Math.min(at, index < known ? heard[index]! : after + (at - after) * (index - known + 1) / (words.length - known + 1));
        });
        words.forEach((word, index) => { word.end = words[index + 1]?.start ?? at; });
      }
      emit(final);
      this.#finals += 1;
    }
    let text = "";
    let last: SpeechRecognitionResultLike | undefined;
    const now = this.#stopAt ?? this.#options.clock();
    for (let index = this.#finals; index < results.length; index += 1) {
      const result = results[index];
      if (!result) continue;
      const transcript = result[0]?.transcript ?? "";
      text += transcript;
      last = result;
      const count = TranscriptMapping.wordsKeepingPunctuation(transcript, request.language).length;
      const heard = (this.#interims.get(index) ?? []).slice(0, count);
      while (heard.length < count) heard.push(now);
      this.#interims.set(index, heard);
    }
    const live = TranscriptMapping.event({ text, end: this.#time(last), isFinal: false }, request.language);
    if (live.kind !== "volatile") return;
    const texts = live.words.map((w) => w.text);
    if (!sameTexts(texts, this.#volatile)) {
      emit(live);
      this.#volatile = texts;
    }
  }

  #handleError(event: SpeechRecognitionErrorEventLike): void {
    const locale = this.#options.request.localeIdentifier;
    const detail = event.message ? `: ${event.message}` : "";
    switch (event.error) {
      case "no-speech":
        return;
      case "aborted":
        return this.#fail(new SpeechIOError({ kind: "recognizer", message: "Speech recognition was aborted; transcription may be incomplete." }));
      case "phrases-not-supported":
        // Contextual strings are only a hint: try again without them. The refused session never started.
        if (this.#stopping || !this.#usePhrases) {
          return this.#fail(new SpeechIOError({ kind: "recognizer", message: "Speech recognition rejected contextual phrases." }));
        }
        if (this.#options.continuousFile) return this.#fileInterrupted();
        this.#withdraw();
        this.#usePhrases = false;
        this.#detach()?.abort();
        this.#restart();
        return;
      case "not-allowed":
        return this.#fail(new SpeechIOError({ kind: "microphonePermissionDenied" }));
      case "service-not-allowed":
        return this.#fail(
          this.#options.recognizer.processLocally
            ? new SpeechIOError({ kind: "onDeviceUnavailable", locale })
            : new SpeechIOError({ kind: "recognizer", message: `Speech recognition was refused${detail}` }),
        );
      case "language-not-supported":
        return this.#fail(new SpeechIOError({ kind: "unsupportedLocale", locale }));
      case "audio-capture":
        return this.#fail(new SpeechIOError({ kind: "audioEngine", message: `The microphone stopped working${detail}` }));
      case "network":
        return this.#fail(new SpeechIOError({ kind: "recognizer", message: `Speech recognition lost its network connection${detail}` }));
      default:
        return this.#fail(new SpeechIOError({ kind: "recognizer", message: `Speech recognition failed (${event.error})${detail}` }));
    }
  }

  #handleEnd(): void {
    if (this.#stopping) {
      const stopping = this.#stopping;
      this.#stopping = undefined;
      this.#withdraw();
      // Ended as asked: nothing left to abort.
      this.#detach();
      stopping();
      return;
    }
    const { clock } = this.#options;
    this.#withdraw();
    if (this.#options.continuousFile) return this.#fileInterrupted();
    const quick = !this.#sessionHeard && clock() - this.#sessionStart < Transcription.quickEndSeconds;
    this.#quickEnds = quick ? this.#quickEnds + 1 : 0;
    if (this.#quickEnds >= Transcription.quickEndLimit) {
      return this.#fail(new SpeechIOError({ kind: "recognizer", message: "Speech recognition keeps stopping." }));
    }
    this.#detach();
    this.#restart();
  }

  #fileInterrupted(): void {
    this.#fail(new SpeechIOError({ kind: "recognizer", message: "File transcription was interrupted; recognition continuity cannot be guaranteed." }));
  }

  /** Called by the live meter at 10 Hz. Ordinary silence must never trigger a restart. */
  observeAudio(level: number): void {
    if (this.#options.continuousFile || this.#done || this.#stopping || !this.#recognition) return;
    this.#voicedSamples = level >= 0.2 ? this.#voicedSamples + 1 : Math.max(0, this.#voicedSamples - 1);
    if (this.#voicedSamples >= Transcription.voicedSamplesBeforeRestart) {
      this.#stalled("Speech recognition stopped responding to microphone input.");
    }
  }

  #stalled(message: string): void {
    if (this.#done || this.#stopping || !this.#recognition) return;
    this.#withdraw();
    const recognition = this.#detach();
    try { recognition?.abort(); } catch { /* Already stopped. */ }
    const exhausted = this.#stallRetries >= Transcription.liveStallRetries;
    this.#options.interrupted?.(exhausted ? message + " Retry limit reached." : message + " Restarting.");
    if (exhausted) {
      this.#fail(new SpeechIOError({ kind: "recognizer", message: message + " Pause and resume to retry." }));
      return;
    }
    this.#stallRetries++;
    if (this.#done || this.#stopping) return;
    this.#restartTimer = setTimeout(() => {
      this.#restartTimer = undefined;
      this.#restart();
    }, 250);
  }

  #restart(): void {
    if (this.#done || this.#stopping) return;
    try {
      this.#begin();
    } catch (error) {
      this.#fail(error instanceof SpeechIOError ? error : new SpeechIOError({ kind: "recognizer", message: describeError(error) }));
    }
  }

  #fail(error: SpeechIOError): void {
    if (this.#done) return;
    this.cancel();
    this.#options.fail(error);
  }

  #detach(): SpeechRecognitionLike | undefined {
    clearTimeout(this.#readyTimer);
    this.#readyTimer = undefined;
    const recognition = this.#recognition;
    this.#recognition = undefined;
    if (recognition) {
      recognition.onstart = null;
      recognition.onresult = null;
      recognition.onerror = null;
      recognition.onend = null;
    }
    return recognition;
  }

  /** Take-timeline time of a result's end: the session's start plus the result's `speechEndTime` (seconds on the
   *  session's audio timeline) where the browser reports one, otherwise now. */
  #startTime(result: SpeechRecognitionResultLike): number | undefined {
    const start = result.speechStartTime;
    if (start === undefined || !Number.isFinite(start) || start < 0) return undefined;
    const end = result.speechEndTime;
    if (end === undefined || !Number.isFinite(end) || end < start) return undefined;
    return Math.max(0, Math.min(this.#time(result), this.#sessionStart + start));
  }

  #time(result: SpeechRecognitionResultLike | undefined): number {
    const end = result?.speechEndTime;
    const limit = this.#stopAt ?? this.#options.clock();
    const time = end !== undefined && Number.isFinite(end) && end >= 0 ? this.#sessionStart + end : limit;
    return Math.max(0, Math.min(limit, time));
  }
}

function sameTexts(a: string[], b: string[]): boolean {
  return a.length === b.length && a.every((text, index) => text === b[index]);
}
