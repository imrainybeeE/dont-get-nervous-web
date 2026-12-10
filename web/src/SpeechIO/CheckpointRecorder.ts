import type { CheckpointRecordingTarget } from "../Support/RecordingJournal.ts";
import type { MediaStreamLike, SpeechPlatform } from "./SpeechPlatform.ts";
import { TakeRecorder } from "./TakeRecorder.ts";
import { SpeechIOError } from "./SpeechIOError.ts";

interface Part {
  index: number;
  recorder: TakeRecorder;
  writes: Promise<void>;
}

/** Periodically close a container and start the next on the same microphone track. A crash can leave the newest
 * container incomplete, but earlier independently finalized parts are recoverable. Raw timeslices are journaled too. */
export class CheckpointRecorder {
  static readonly partMilliseconds = 10_000;
  readonly #stream: MediaStreamLike;
  readonly #platform: SpeechPlatform;
  readonly #target: CheckpointRecordingTarget;
  readonly #failure: (error: unknown) => void;
  readonly #checkpointFailure: (error: unknown) => void;
  #current: Part | undefined;
  #parts: Promise<Blob>[] = [];
  #journalWrites: Promise<void>[] = [];
  #nextPart = 0;
  #timer: ReturnType<typeof setInterval> | undefined;
  #closed = false;
  #startFailure: unknown;

  constructor(stream: MediaStreamLike, platform: SpeechPlatform, target: CheckpointRecordingTarget,
    failure: (error: unknown) => void, checkpointFailure: (error: unknown) => void) {
    this.#stream = stream;
    this.#platform = platform;
    this.#target = target;
    this.#failure = failure;
    this.#checkpointFailure = checkpointFailure;
    this.#current = this.#begin();
    this.#timer = setInterval(() => this.#rotate(), CheckpointRecorder.partMilliseconds);
  }

  #begin(): Part {
    const index = this.#nextPart++;
    let writes = Promise.resolve();
    const part: Part = {
      index, writes,
      recorder: new TakeRecorder(this.#stream, this.#platform, this.#failure, (audio, sequence) => {
        writes = writes.then(() => this.#target.checkpoint(index, sequence, audio)).catch(this.#checkpointFailure);
        part.writes = writes;
      }),
    };
    return part;
  }

  #seal(part: Part): void {
    // finish() calls stop synchronously; starting a new encoder does not wait on the old encoder's disk writes.
    const finished = part.recorder.finish();
    this.#journalWrites.push(finished.then(async audio => {
      await part.writes;
      try { await this.#target.finalizePart(part.index, audio); }
      catch (error) { this.#checkpointFailure(error); }
    }, async () => { await part.writes; }));
    void finished.catch(this.#failure);
    this.#parts.push(finished);
  }

  #rotate(): void {
    if (this.#closed || !this.#current) return;
    this.#seal(this.#current);
    this.#current = undefined;
    if (this.#closed) return;
    try { this.#current = this.#begin(); }
    catch (error) {
      this.#startFailure = error;
      clearInterval(this.#timer);
      this.#failure(error);
    }
  }

  async finish(): Promise<Blob[]> {
    this.#closed = true;
    clearInterval(this.#timer);
    if (this.#current) this.#seal(this.#current);
    this.#current = undefined;
    // A failing part must not bypass shutdown of any other encoder.
    const settled = await Promise.allSettled(this.#parts);
    if (this.#startFailure) throw this.#startFailure;
    const parts = settled.map(part => {
      if (part.status === "rejected") throw part.reason;
      return part.value;
    });
    if (parts.length === 0) throw new SpeechIOError({ kind: "audioEngine", message: "Recording unavailable: no audio parts." });
    return parts;
  }

  cancel(): void {
    this.#closed = true;
    clearInterval(this.#timer);
    if (this.#current) {
      this.#current.recorder.cancel();
      this.#journalWrites.push(this.#current.writes);
    }
    this.#current = undefined;
    // Previously finalized data and committed timeslices remain available for recovery.
  }

  /** Wait for all queued recovery writes before the caller can acknowledge or discard the take. */
  async drain(): Promise<void> {
    await Promise.all(this.#journalWrites);
  }
}
