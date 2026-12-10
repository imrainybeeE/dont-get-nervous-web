import { SessionClock } from "../../../src/Rehearsal/index.ts";
import { ScriptDocument, Unitizer, type Script } from "../../../src/ScriptModel/index.ts";
import { HeardWord, type RecognitionRequest, type SpeechSource, type TranscriptEvent } from "../../../src/ScriptTracking/index.ts";
import { AsyncStream } from "../../../src/Support/AsyncStream.ts";

export interface DemoPlaybackOptions {
  /** 2 plays twice as fast. Event and word times are scaled with playback. */
  speed?: number;
  clock?: SessionClock;
  /** With a manual clock, call flushDueEvents after advancing it. */
  manualPlayback?: boolean;
}

interface Playback {
  stream: AsyncStream<TranscriptEvent>;
  controller: AbortController;
  started: number;
  offset: number;
}

/** A microphone-free speech source. Stops immediately, and resumes at the remaining transcript on the next start. */
export class DemoSpeechSource implements SpeechSource {
  readonly demo = true;
  #events: readonly TranscriptEvent[];
  #deadlines: readonly number[];
  readonly #speed: number;
  readonly #clock: SessionClock;
  readonly #manualPlayback: boolean;
  #cursor = 0;
  #position = 0;
  #active: Playback | undefined;

  constructor(events: readonly TranscriptEvent[], { speed = 1, clock = SessionClock.system, manualPlayback = false }: DemoPlaybackOptions = {}) {
    if (!Number.isFinite(speed) || speed <= 0) throw new RangeError("Demo speed must be positive and finite.");
    this.#speed = speed;
    this.#clock = clock;
    this.#manualPlayback = manualPlayback;
    this.#events = structuredClone(events);
    this.#deadlines = schedule(this.#events, speed);
  }

  /** After the student jumps to another word, the demo speaker says `events` (timed from 0) instead of
   *  the rest of its speech, starting `gap` seconds from now. */
  followFrom(events: readonly TranscriptEvent[], gap = 0.4): void {
    const playback = this.#active;
    const position = playback ? playback.offset + this.#elapsed(playback) : this.#position;
    const shift = (position + gap) * this.#speed;
    const moved = structuredClone(events).map((event): TranscriptEvent => {
      if (event.kind === "final" || event.kind === "volatile") return { ...event, at: event.at + shift, words: event.words.map(word => ({
        ...word, start: word.start === undefined ? undefined : word.start + shift, end: word.end === undefined ? undefined : word.end + shift,
      })) };
      return { ...event, at: event.at + shift };
    });
    this.#events = [...this.#events.slice(0, this.#cursor), ...moved];
    this.#deadlines = schedule(this.#events, this.#speed);
  }

  /** Accepts the shape of the tracking fixtures, including JSON parsed from a file. */
  static fromRecording(recording: { events: readonly unknown[] }, options?: DemoPlaybackOptions): DemoSpeechSource {
    return new DemoSpeechSource(recording.events.map(decodeEvent), options);
  }

  async start(_request: RecognitionRequest): Promise<AsyncStream<TranscriptEvent>> {
    if (this.#active) throw new Error("Demo speech is already playing.");
    const stream = new AsyncStream<TranscriptEvent>();
    const playback: Playback = {
      stream, controller: new AbortController(), started: this.#clock.now, offset: this.#position,
    };
    this.#active = playback;
    stream.continuation.onTermination = () => {
      playback.controller.abort();
      if (this.#active === playback) {
        this.#position = playback.offset + this.#elapsed(playback);
        this.#active = undefined;
      }
    };
    if (this.#manualPlayback) this.flushDueEvents();
    else void this.#play(playback);
    return stream;
  }

  /** Deliver all events due at the supplied clock's current time, in arrival order. */
  flushDueEvents(): number {
    if (!this.#manualPlayback) throw new Error("Demo playback is scheduled automatically.");
    const playback = this.#active;
    if (!playback) return 0;
    let delivered = 0;
    while (!playback.controller.signal.aborted) {
      const deadline = this.#deadlines[this.#cursor];
      if (deadline !== undefined && deadline > playback.offset + this.#elapsed(playback) + 1e-9) break;
      this.#emitNext(playback);
      delivered++;
    }
    return delivered;
  }

  async stop(): Promise<void> {
    const playback = this.#active;
    if (!playback) return;
    this.#end(playback, this.#elapsed(playback));
  }

  #elapsed(playback: Playback): number {
    return Math.max(0, this.#clock.now - playback.started);
  }

  #end(playback: Playback, at: number): void {
    playback.stream.continuation.yield({ kind: "ended", at });
    playback.stream.continuation.finish();
  }

  #emitNext(playback: Playback): void {
    const event = this.#events[this.#cursor];
    const deadline = this.#deadlines[this.#cursor];
    const { stream, offset } = playback;
    if (event === undefined || deadline === undefined) {
      this.#end(playback, this.#elapsed(playback));
      return;
    }
    this.#cursor++;
    if (event.kind === "ended") {
      this.#end(playback, Math.max(0, deadline - offset));
      return;
    }
    const at = Math.max(0, event.at / this.#speed - offset);
    if (event.kind === "audioLevel") stream.continuation.yield({ ...event, at });
    else stream.continuation.yield({
      ...event, at,
      words: event.words.map((word) => ({
        ...word,
        start: word.start === undefined ? undefined : Math.max(0, word.start / this.#speed - offset),
        end: word.end === undefined ? undefined : Math.max(0, word.end / this.#speed - offset),
      })),
    });
  }

  async #play(playback: Playback): Promise<void> {
    const { controller, stream, offset } = playback;
    try {
      while (!controller.signal.aborted) {
        const deadline = this.#deadlines[this.#cursor];
        if (deadline === undefined) {
          this.#emitNext(playback);
          return;
        }
        const wait = deadline - offset - this.#elapsed(playback);
        if (wait > 0) {
          await this.#clock.sleep(wait, controller.signal);
          if (controller.signal.aborted) return;
          // A jump may have moved the next word later while this waited.
          if ((this.#deadlines[this.#cursor] ?? deadline) - offset - this.#elapsed(playback) > lateness) continue;
        }
        this.#emitNext(playback);
      }
    } catch (error) {
      if (!controller.signal.aborted) stream.continuation.finish(error);
    }
  }
}

/** Seconds a wake-up may come early and still deliver. */
const lateness = 0.01;

/** Recorded recognisers can deliver a final result with an earlier timestamp than the live guess it replaces.
 *  Keep arrival order, and never schedule backwards. */
function schedule(events: readonly TranscriptEvent[], speed: number): number[] {
  let deadline = 0;
  return events.map((event) => {
    if (!Number.isFinite(event.at) || event.at < 0) throw new RangeError("Invalid transcript time.");
    deadline = Math.max(deadline, event.at / speed);
    return deadline;
  });
}

function decodeEvent(value: unknown): TranscriptEvent {
  if (typeof value !== "object" || value === null || !("kind" in value) || !("at" in value)
      || typeof value.at !== "number" || !Number.isFinite(value.at) || value.at < 0) {
    throw new TypeError("Invalid demo transcript event.");
  }
  const at = value.at;
  switch (value.kind) {
    case "ended": return { kind: "ended", at };
    case "audioLevel":
      if ("level" in value && typeof value.level === "number" && Number.isFinite(value.level)
          && value.level >= 0 && value.level <= 1) return { kind: "audioLevel", at, level: value.level };
      break;
    case "final": case "volatile":
      if ("words" in value && Array.isArray(value.words)) {
        const words: unknown[] = value.words;
        return { kind: value.kind, at, words: words.map(decodeWord) };
      }
      break;
  }
  throw new TypeError("Invalid demo transcript event.");
}

function decodeWord(value: unknown): HeardWord {
  if (typeof value !== "object" || value === null || !("text" in value) || typeof value.text !== "string") {
    throw new TypeError("Invalid demo transcript word.");
  }
  function optionalNumber(key: "start" | "end" | "confidence"): number | undefined {
    const field = (value as Record<string, unknown>)[key];
    if (field === undefined) return undefined;
    if (typeof field !== "number" || !Number.isFinite(field) || field < 0) throw new TypeError("Invalid demo word timing.");
    return field;
  }
  return HeardWord.make(value.text, optionalNumber("start"), optionalNumber("end"), optionalNumber("confidence"));
}

export interface DemoTranscriptOptions {
  wordsPerMinute?: number;
  /** Zero-based sentence index, using ScriptDocument's spoken sentences. */
  skipSentence?: number;
  swapWord?: { index: number; replacement: string };
  /** Return to the opening after speaking this many tokens, once. */
  restartBeforeToken?: number;
  /** Silence within a take, in seconds (not the session's pause control). */
  pauseBeforeToken?: { index: number; seconds: number };
  /** Keep multi-token number phrases in a single recognition result. */
  groupedRanges?: readonly { lowerBound: number; upperBound: number }[];
  filler?: { beforeToken: number; text?: string };
  /** For a drill, speak only its range, once per requested pass. */
  tokenRange?: { lowerBound: number; upperBound: number };
  repetitions?: number;
}

/** The script's number phrases that span several words, as token ranges. */
function numberPhrases(document: ScriptDocument, language: Script["language"]): { lowerBound: number; upperBound: number }[] {
  const ranges: { lowerBound: number; upperBound: number }[] = [];
  for (const sentence of document.sentences) {
    const tokens = document.tokens.slice(sentence.tokenRange.lowerBound, sentence.tokenRange.upperBound);
    for (const unit of Unitizer.units(tokens.map(token => token.text), language)) {
      const { lowerBound, upperBound } = unit.sourceRange;
      if (upperBound - lowerBound < 2) continue;
      const range = { lowerBound: tokens[lowerBound]!.index, upperBound: tokens[upperBound - 1]!.index + 1 };
      // Phrases that touch ("百分之" then "四十二") are heard together too.
      const last = ranges.at(-1);
      if (last && last.upperBound === range.lowerBound) last.upperBound = range.upperBound;
      else ranges.push(range);
    }
  }
  return ranges;
}

/** Build a plausible recogniser transcript from spoken tokens (headings and cues are not spoken). */
export function buildDemoTranscript(script: Script, options: DemoTranscriptOptions = {}): TranscriptEvent[] {
  const document = new ScriptDocument(script);
  const pace = options.wordsPerMinute ?? (script.language === "zh" ? 200 : 150);
  if (!Number.isFinite(pace) || pace <= 0) throw new RangeError("Speaking pace must be positive and finite.");
  const repetitions = options.repetitions ?? 1;
  if (!Number.isSafeInteger(repetitions) || repetitions < 1) throw new RangeError("Invalid demo repetition count.");
  const interval = 60 / pace;
  const pause = options.pauseBeforeToken;
  if (pause && (!Number.isFinite(pause.seconds) || pause.seconds < 0)) throw new RangeError("Invalid demo pause.");
  const events: TranscriptEvent[] = [];
  // A recogniser hears a number phrase ("dua ribu dua puluh enam") as one result. Word by word, the tracker marks the
  // phrase wrong until its last word arrives, which flashes five correct words red in a demo.
  const groupedRanges = [...(options.groupedRanges ?? []), ...numberPhrases(document, script.language)];
  let at = 0;
  const speak = (texts: string[]): void => {
    events.push({ kind: "audioLevel", level: 0.55, at });
    const words = texts.map((text, i) => HeardWord.make(text, at + i * interval, at + (i + 1) * interval, 0.98));
    const end = at + interval * texts.length;
    events.push({ kind: "volatile", words: texts.map(text => HeardWord.make(text)), at: (at + end) / 2 });
    events.push({ kind: "final", words, at: end });
    at = end;
  };
  const tokens = document.tokens.filter((token) => !options.tokenRange ||
    (token.index >= options.tokenRange.lowerBound && token.index < options.tokenRange.upperBound));
  for (let pass = 0; pass < repetitions; pass++) {
    if (pass > 0) at += 0.5;
    const restart = options.restartBeforeToken;
    const prefix = restart === undefined ? [] : tokens.filter(token => token.index < restart);
    const sequence = pass === 0 ? [...prefix, ...tokens] : tokens;
    for (let i = 0; i < sequence.length; i++) {
      const token = sequence[i]!;
      if (token.sentence === options.skipSentence) continue;
      if (token.index === options.pauseBeforeToken?.index) {
        events.push({ kind: "audioLevel", level: 0, at });
        at += options.pauseBeforeToken.seconds;
        events.push({ kind: "audioLevel", level: 0, at });
      }
      if (token.index === options.filler?.beforeToken) {
        speak([options.filler.text ?? (script.language === "zh" ? "嗯" : script.language === "ms" ? "erm" : "um")]);
      }
      const group = [token];
      const grouped = groupedRanges.find(range => range.lowerBound <= token.index && token.index < range.upperBound);
      while (grouped && sequence[i + 1]?.index === sequence[i]!.index + 1 && sequence[i + 1]!.index < grouped.upperBound) {
        group.push(sequence[++i]!);
      }
      speak(group.map(item => item.index === options.swapWord?.index ? options.swapWord.replacement : item.text));
      if (document.sentences[token.sentence]?.tokenRange.upperBound === group.at(-1)!.index + 1) {
        events.push({ kind: "audioLevel", level: 0, at });
        at += 0.35;
      }
    }
  }
  events.push({ kind: "audioLevel", level: 0, at }, { kind: "ended", at });
  return events;
}
