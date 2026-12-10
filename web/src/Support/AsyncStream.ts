/** A push stream: a producer yields values and finishes (optionally with an
 *  error); one consumer iterates. Values are buffered until read. When the consumer stops early (`break`, `return`,
 *  or a thrown error in its loop), `onTermination` runs. */
export interface Continuation<T> {
  yield(value: T): void;
  finish(error?: unknown): void;
  /** Set by the producer; runs once when the stream ends for any reason. */
  onTermination?: (() => void) | undefined;
}

export class AsyncStream<T> implements AsyncIterable<T> {
  readonly #buffer: T[] = [];
  #finished = false;
  #error: unknown = undefined;
  #hasError = false;
  #waiting: { resolve: (r: IteratorResult<T>) => void; reject: (e: unknown) => void } | undefined;
  #iterated = false;
  #terminated = false;
  readonly continuation: Continuation<T>;

  constructor(build?: (continuation: Continuation<T>) => void) {
    const stream = this;
    this.continuation = {
      yield(value: T) {
        if (stream.#finished) return;
        const waiting = stream.#waiting;
        if (waiting) {
          stream.#waiting = undefined;
          waiting.resolve({ value, done: false });
        } else {
          stream.#buffer.push(value);
        }
      },
      finish(error?: unknown) {
        if (stream.#finished) return;
        stream.#finished = true;
        if (error !== undefined) {
          stream.#error = error;
          stream.#hasError = true;
        }
        const waiting = stream.#waiting;
        if (waiting) {
          stream.#waiting = undefined;
          stream.#settleEnd(waiting);
        }
        stream.#terminate();
      },
      onTermination: undefined,
    };
    build?.(this.continuation);
  }

  #terminate(): void {
    if (this.#terminated) return;
    this.#terminated = true;
    const handler = this.continuation.onTermination;
    this.continuation.onTermination = undefined;
    handler?.();
  }

  #settleEnd(waiting: { resolve: (r: IteratorResult<T>) => void; reject: (e: unknown) => void }): void {
    if (this.#hasError) {
      this.#hasError = false;
      waiting.reject(this.#error);
    } else {
      waiting.resolve({ value: undefined, done: true });
    }
  }

  [Symbol.asyncIterator](): AsyncIterator<T> {
    if (this.#iterated) throw new Error("An AsyncStream can only be iterated once.");
    this.#iterated = true;
    return {
      next: () => {
        if (this.#buffer.length > 0) return Promise.resolve({ value: this.#buffer.shift() as T, done: false });
        if (this.#finished) {
          return new Promise((resolve, reject) => this.#settleEnd({ resolve, reject }));
        }
        return new Promise((resolve, reject) => {
          this.#waiting = { resolve, reject };
        });
      },
      return: () => {
        this.#finished = true;
        this.#buffer.length = 0;
        this.#terminate();
        return Promise.resolve({ value: undefined, done: true });
      },
    };
  }
}

/** Runs `body` as the producer of a new stream: the stream finishes when
 *  `body` returns, fails when it throws, and the signal aborts when the consumer stops early. */
export function makeThrowingStream<T>(body: (continuation: Continuation<T>, signal: AbortSignal) => Promise<void>): AsyncStream<T> {
  return new AsyncStream<T>((continuation) => {
    const controller = new AbortController();
    continuation.onTermination = () => controller.abort();
    queueMicrotask(() => {
      body(continuation, controller.signal).then(
        () => continuation.finish(),
        (error: unknown) => continuation.finish(error),
      );
    });
  });
}
