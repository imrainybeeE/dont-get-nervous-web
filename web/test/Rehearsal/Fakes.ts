import type { ScriptDocument } from "../../src/ScriptModel/index.ts";
import {
  type HeardWord,
  type RecognitionRequest,
  type ScriptTracker,
  type SpeechSource,
  type TrackerEvent,
  TrackingSnapshot,
  TokenStatus,
  type TranscriptEvent,
} from "../../src/ScriptTracking/index.ts";
import { AsyncStream, type Continuation } from "../../src/Support/AsyncStream.ts";

/** Exact-match tracker: each final word grades the next expected token. Volatile words only move the live cursor.
 *  It records `ended` as a `reachedEnd` event so tests can see when the session ended the take. */
export class FakeTracker implements ScriptTracker {
  readonly expected: string[];
  readonly #document: ScriptDocument;
  #snapshot: TrackingSnapshot;

  constructor(document: ScriptDocument) {
    this.#document = document;
    this.expected = document.tokens.map((token) => token.text.toLowerCase());
    this.#snapshot = TrackingSnapshot.make(document.tokens.length);
  }

  get snapshot(): TrackingSnapshot {
    return TrackingSnapshot.copy(this.#snapshot);
  }

  ingest(event: TranscriptEvent): TrackerEvent[] {
    const snapshot = this.#snapshot;
    switch (event.kind) {
      case "final":
        for (const word of event.words) {
          if (snapshot.cursor >= this.expected.length) continue;
          const index = snapshot.cursor;
          snapshot.committedStatuses[index] =
            word.text.toLowerCase() === this.expected[index] ? TokenStatus.correct : TokenStatus.substituted(word.text);
          snapshot.tokenTimes[index] = word.start ?? event.at;
          snapshot.cursor += 1;
        }
        snapshot.statuses = [...snapshot.committedStatuses];
        snapshot.confirmedCursor = snapshot.cursor;
        this.#moveLiveCursor(snapshot.cursor, event.at);
        break;
      case "volatile":
        this.#moveLiveCursor(Math.min(snapshot.cursor + event.words.length, this.expected.length), event.at);
        break;
      case "ended":
        snapshot.events.push({ kind: "reachedEnd", at: event.at });
        break;
      case "audioLevel":
        break;
    }
    return [];
  }

  reposition(toToken: number, _at: number): void {
    this.#snapshot.cursor = toToken;
    this.#snapshot.confirmedCursor = toToken;
    this.#snapshot.liveCursor = toToken;
  }

  restartPass(atToken: number, at: number): void {
    this.reposition(atToken, at);
  }

  copy(): FakeTracker {
    const copied = new FakeTracker(this.#document);
    copied.#snapshot = TrackingSnapshot.copy(this.#snapshot);
    return copied;
  }

  #moveLiveCursor(cursor: number, time: number): void {
    if (cursor > this.#snapshot.liveCursor) this.#snapshot.lastProgressAt = time;
    this.#snapshot.liveCursor = cursor;
  }
}

export class FakeSpeechError extends Error {
  constructor() {
    super("Microphone unavailable");
  }
}

/** A speech source the test feeds by hand. Like a real source, it sends `ended` when stopped. Like the browser's
 *  source, it writes a recording to the request's target when stopped. */
export class FakeSpeech implements SpeechSource {
  readonly requests: RecognitionRequest[] = [];
  stops = 0;
  readonly #fails: boolean;
  #continuation: Continuation<TranscriptEvent> | undefined;
  #request: RecognitionRequest | undefined;

  constructor(fails = false) {
    this.#fails = fails;
  }

  async start(request: RecognitionRequest): Promise<AsyncStream<TranscriptEvent>> {
    if (this.#fails) throw new FakeSpeechError();
    const stream = new AsyncStream<TranscriptEvent>();
    this.requests.push(request);
    this.#continuation = stream.continuation;
    this.#request = request;
    return stream;
  }

  async stop(): Promise<void> {
    this.stops += 1;
    const continuation = this.#continuation;
    const recording = this.#request?.recording;
    this.#continuation = undefined;
    this.#request = undefined;
    if (continuation && recording) await recording.write(new Blob(["audio"]));
    continuation?.yield({ kind: "ended", at: 999 });
    continuation?.finish();
  }

  send(event: TranscriptEvent): void {
    this.#continuation?.yield(event);
  }
}

/** Words half a second apart, starting at `start` (stream time). */
export function heard(text: string, start: number): HeardWord[] {
  return text.split(" ").filter((word) => word.length > 0).map((word, offset) => {
    const time = start + offset * 0.5;
    return { text: word, start: time, end: time + 0.4, confidence: 0.9 };
  });
}

/** Yields in a polling loop: lets other pending work run. */
export function yieldOnce(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 0));
}
