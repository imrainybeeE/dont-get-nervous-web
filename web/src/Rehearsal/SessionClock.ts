/** Where a rehearsal session reads the time and waits between ticks. */
export interface SessionClock {
  /** Seconds on a steady timeline; only differences matter. */
  readonly now: number;
  /** Waits `seconds`; rejects when `signal` aborts. */
  sleep(seconds: number, signal: AbortSignal): Promise<void>;
}

/** `performance.now()`: monotonic. */
export class SystemSessionClock implements SessionClock {
  readonly #origin = performance.now();

  get now(): number {
    return (performance.now() - this.#origin) / 1000;
  }

  sleep(seconds: number, signal: AbortSignal): Promise<void> {
    return new Promise((resolve, reject) => {
      if (signal.aborted) {
        reject(signal.reason);
        return;
      }
      const onAbort = () => {
        clearTimeout(timer);
        reject(signal.reason);
      };
      const timer = setTimeout(() => {
        signal.removeEventListener("abort", onAbort);
        resolve();
      }, seconds * 1000);
      signal.addEventListener("abort", onAbort, { once: true });
    });
  }
}

export const SessionClock = {
  get system(): SystemSessionClock {
    return new SystemSessionClock();
  },
};

/** A clock for tests and previews that moves only when told to. Its `sleep` lasts until cancelled,
 *  so a session on this clock never ticks by itself; tests call `tick(now)` instead. */
export class ManualSessionClock implements SessionClock {
  #time: number;

  constructor(now = 0) {
    this.#time = now;
  }

  get now(): number {
    return this.#time;
  }

  advance(seconds: number): void {
    this.#time += seconds;
  }

  sleep(_seconds: number, signal: AbortSignal): Promise<void> {
    return new Promise((_resolve, reject) => {
      if (signal.aborted) {
        reject(signal.reason);
        return;
      }
      signal.addEventListener("abort", () => reject(signal.reason), { once: true });
    });
  }
}
