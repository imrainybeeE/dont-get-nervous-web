import type { LiveCaptureStatus } from "../Support/LiveCaptureState.ts";

export interface ScreenWakeLockSentinel {
  readonly released: boolean;
  release(): Promise<void>;
  addEventListener(type: "release", listener: () => void): void;
}

export interface ScreenWakeLockPlatform {
  visible(): boolean;
  subscribe(listener: () => void): () => void;
  request(): Promise<ScreenWakeLockSentinel>;
}

/** One visible listening interval owns at most one sentinel, even if a pending request resolves after stop. */
export class ScreenWakeLock {
  #active = false;
  #generation = 0;
  #pending = false;
  #sentinel: ScreenWakeLockSentinel | undefined;
  #unsubscribe: (() => void) | undefined;
  readonly #platform: ScreenWakeLockPlatform | undefined;
  readonly #changed: (status: LiveCaptureStatus["wakeLock"]) => void;

  constructor(platform: ScreenWakeLockPlatform | undefined, changed: (status: LiveCaptureStatus["wakeLock"]) => void) {
    this.#platform = platform;
    this.#changed = changed;
  }

  start(): void {
    if (this.#active) return;
    this.#active = true;
    if (!this.#platform) { this.#changed("unavailable"); return; }
    this.#unsubscribe = this.#platform.subscribe(() => this.#update());
    this.#update();
  }

  stop(): void {
    this.#active = false;
    this.#unsubscribe?.();
    this.#unsubscribe = undefined;
    this.#release();
    this.#changed("inactive");
  }

  #release(): void {
    ++this.#generation;
    this.#pending = false;
    const sentinel = this.#sentinel;
    this.#sentinel = undefined;
    if (sentinel && !sentinel.released) void sentinel.release().catch(() => {});
  }

  #update(): void {
    const platform = this.#platform;
    if (!this.#active || !platform) return;
    if (!platform.visible()) {
      this.#release();
      this.#changed("inactive");
      return;
    }
    if (this.#pending || (this.#sentinel && !this.#sentinel.released)) return;
    const generation = ++this.#generation;
    this.#pending = true;
    this.#changed("requesting");
    void (async () => {
      try {
        const sentinel = await platform.request();
        if (!this.#active || generation !== this.#generation || !platform.visible()) {
          if (!sentinel.released) await sentinel.release();
          return;
        }
        if (sentinel.released) { this.#changed("unavailable"); return; }
        this.#sentinel = sentinel;
        sentinel.addEventListener("release", () => {
          if (this.#sentinel !== sentinel) return;
          this.#sentinel = undefined;
          // The OS can release for low battery. Retry on a new visibility transition, not in a loop.
          this.#changed("unavailable");
        });
        this.#changed("held");
      } catch {
        if (this.#active && generation === this.#generation) this.#changed("unavailable");
      } finally {
        if (generation === this.#generation) this.#pending = false;
      }
    })();
  }
}
