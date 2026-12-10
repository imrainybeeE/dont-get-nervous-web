import { useCallback, useState, useSyncExternalStore } from "react";
import { LiveToken, type RehearsalSession, type RehearsalPhase, type RehearsalResult,
  type PaceStatus, type DrillProgress, type SpeechConsent, type LiveCaptureStatus } from "../../../src/Rehearsal/index.ts";
import type { HintRecord } from "../../../src/Memorise/index.ts";
import { TakeMode } from "../../../src/RehearsalAnalysis/index.ts";
import type { Script } from "../../../src/ScriptModel/index.ts";
import type { StoredTake } from "../../../src/Storage/index.ts";
import type { Backend } from "../backend/Backend.ts";
import { useBackend } from "../backend/BackendContext.tsx";

export type { LiveToken, RehearsalPhase, PaceStatus, DrillProgress, SpeechConsent, LiveCaptureStatus, TakeMode, StoredTake };
export type RehearsalOptions = NonNullable<Parameters<Backend["createRehearsalSession"]>[2]>;
export type RehearsalOperation = "starting" | "pausing" | "resuming" | "finishing" | "consent" | "discarding";

export interface RehearsalState {
  readonly phase: RehearsalPhase;
  readonly tokens: readonly LiveToken[];
  readonly liveCursor: number;
  readonly audioLevel: number;
  readonly elapsed: number;
  readonly pace: PaceStatus | undefined;
  readonly drill: DrillProgress | undefined;
  readonly activeHint: HintRecord | undefined;
  readonly errorMessage: string | undefined;
  readonly needsSpeechConsent: boolean;
  readonly speechConsent: SpeechConsent | undefined;
  readonly captureStatus: Readonly<LiveCaptureStatus> | undefined;
  readonly busy: RehearsalOperation | undefined;
  readonly savedTake: StoredTake | undefined;
  readonly demo: boolean;
  readonly discarded: boolean;
}

type Listener = () => void;
const emptyTokens: readonly LiveToken[] = Object.freeze([]);
function message(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

// The session returns copies of these small diagnostic records. Preserve
// their identity as well, so a meter update does not wake a pace/hint subscriber.
function sameValue<T>(previous: T, next: T): T {
  return previous === next || JSON.stringify(previous) === JSON.stringify(next) ? previous : next;
}

/** A single take, owned by the workspace rather than by the changing word views.
 * Construction and subscription are pure with respect to capture. Only start()
 * opens a session. Keep this controller until the take is finished and saved. */
export class RehearsalController {
  readonly #backend: Backend;
  readonly #script: Script | string;
  readonly #mode: TakeMode;
  readonly #options: RehearsalOptions;
  #session: RehearsalSession | undefined;
  #unsubscribe: (() => void) | undefined;
  #sourceTokens: readonly LiveToken[] = emptyTokens;
  #tokens: readonly LiveToken[] = emptyTokens;
  readonly #listeners = new Set<Listener>();
  readonly #wordListeners = new Map<number, Set<Listener>>();
  #queue: Promise<void> = Promise.resolve();
  #lastOperation: { key: string; task: Promise<void> } | undefined;
  #queued = 0;
  #busy: RehearsalOperation | undefined;
  #error: string | undefined;
  #consent: SpeechConsent | undefined;
  #result: RehearsalResult | undefined;
  #saved: StoredTake | undefined;
  #demo: boolean;
  #discarded = false;
  #state: RehearsalState;

  /** Full run, timed run or drill (with its words), fixed for the controller's life. */
  get mode(): TakeMode { return structuredClone(this.#mode); }
  constructor(backend: Backend, scriptOrID: Script | string, mode: TakeMode = TakeMode.fullRun, options: RehearsalOptions = {}) {
    this.#backend = backend;
    this.#script = typeof scriptOrID === "string" ? scriptOrID : scriptOrID.id;
    this.#mode = structuredClone(mode);
    this.#options = { ...options };
    this.#demo = options.demo ?? backend.demoMode;
    this.#state = Object.freeze({
      phase: "ready", tokens: emptyTokens, liveCursor: 0, audioLevel: 0, elapsed: 0,
      pace: undefined, drill: undefined, activeHint: undefined, errorMessage: undefined,
      needsSpeechConsent: false, speechConsent: undefined, captureStatus: undefined,
      busy: undefined, savedTake: undefined, demo: this.#demo, discarded: false,
    });
  }

  getSnapshot = (): RehearsalState => this.#state;
  subscribe = (listener: Listener): (() => void) => {
    this.#listeners.add(listener);
    return () => { this.#listeners.delete(listener); };
  };

  getToken = (index: number): LiveToken | undefined => this.#tokens[index];
  subscribeToken = (index: number, listener: Listener): (() => void) => {
    const listeners = this.#wordListeners.get(index) ?? new Set<Listener>();
    this.#wordListeners.set(index, listeners);
    listeners.add(listener);
    return () => {
      listeners.delete(listener);
      if (!listeners.size && this.#wordListeners.get(index) === listeners) this.#wordListeners.delete(index);
    };
  };

  #publish = (): void => {
    const session = this.#session;
    const incoming = session?.tokens ?? emptyTokens;
    const changed: number[] = [];
    if (incoming !== this.#sourceTokens) {
      this.#sourceTokens = incoming;
      const previous = this.#tokens;
      const next = incoming.map((token, index) => {
        const old = previous[index];
        if (old && LiveToken.equals(old, token)) return old;
        changed.push(index);
        return token;
      });
      for (let index = incoming.length; index < previous.length; index++) changed.push(index);
      if (changed.length) this.#tokens = Object.freeze(next);
    }
    const previous = this.#state;
    const next: RehearsalState = {
      phase: this.#discarded ? "finished" : session?.phase ?? "ready", tokens: this.#tokens,
      liveCursor: session?.liveCursor ?? 0, audioLevel: session?.audioLevel ?? 0,
      elapsed: session?.elapsed ?? 0, pace: sameValue(previous.pace, session?.pace),
      drill: sameValue(previous.drill, session?.drill),
      activeHint: sameValue(previous.activeHint, session?.activeHint),
      errorMessage: this.#error ?? session?.errorMessage ?? session?.checkpointError,
      needsSpeechConsent: !this.#discarded && (session?.needsSpeechConsent ?? false),
      speechConsent: this.#consent, captureStatus: sameValue(previous.captureStatus, session?.captureStatus),
      busy: this.#busy, savedTake: this.#saved, demo: this.#demo, discarded: this.#discarded,
    };
    if ((Object.keys(next) as (keyof RehearsalState)[]).some(key => next[key] !== previous[key])) {
      this.#state = Object.freeze(next);
      for (const listener of [...this.#listeners]) listener();
    }
    for (const index of changed) {
      for (const listener of [...(this.#wordListeners.get(index) ?? [])]) listener();
    }
  };

  // Serialize capture transitions and saving. Repeated calls of the same
  // operation share one in-flight promise, including React effect replay.
  #run(operation: RehearsalOperation, body: () => Promise<void>, key: string = operation): Promise<void> {
    if (this.#lastOperation?.key === key) return this.#lastOperation.task;
    this.#queued++;
    const task = this.#queue.then(async () => {
      this.#busy = operation;
      this.#error = undefined;
      this.#publish();
      try { await body(); }
      catch (error) { this.#error = message(error); }
      finally {
        this.#busy = undefined;
        this.#queued--;
        if (this.#lastOperation?.task === task) this.#lastOperation = undefined;
        this.#publish();
      }
    });
    this.#lastOperation = { key, task };
    this.#queue = task;
    return task;
  }

  start = (): Promise<void> => this.#run("starting", async () => {
    if (this.#discarded || (this.#session && this.#session.phase !== "ready")) return;
    this.#consent = await this.#backend.speechConsent();
    if (!this.#session) {
      this.#demo = this.#options.demo ?? this.#backend.demoMode;
      this.#session = await this.#backend.createRehearsalSession(this.#script, this.#mode, { ...this.#options, demo: this.#demo });
      this.#unsubscribe = this.#session.subscribe(this.#publish);
      this.#publish();
    }
    await this.#session.start();
  });

  pause = (): Promise<void> => this.#run("pausing", async () => { await this.#session?.pause(); });
  resume = (): Promise<void> => this.#run("resuming", async () => {
    if (this.#discarded || this.#session?.phase !== "paused") return;
    this.#consent = await this.#backend.speechConsent();
    await this.#session.resume();
  });

  /** The facade reads the remembered policy again on each recognition attempt.
   * Refusal retries with local-only policy; it never authorizes cloud capture. */
  setSpeechConsent = (choice: "allowed" | "onDeviceOnly"): Promise<void> => this.#run("consent", async () => {
    if (this.#discarded) return;
    await this.#backend.setSpeechConsent(choice);
    this.#consent = await this.#backend.speechConsent();
    if (this.#session?.needsSpeechConsent) {
      if (this.#session.phase === "ready") await this.#session.start();
      else if (this.#session.phase === "paused") await this.#session.resume();
    }
  }, "consent:" + choice);

  requestHint = (): boolean | undefined => {
    try { return !this.#discarded && !this.#queued ? this.#session?.requestHint() : undefined; }
    catch (error) { this.#error = message(error); this.#publish(); return undefined; }
  };

  jump = (toToken: number): void => {
    if (!Number.isInteger(toToken)) return;
    try {
      if (this.#discarded || this.#queued || !this.#session) return;
      this.#session.jump(toToken);
      this.#backend.demoJumped(this.#session, toToken);
    }
    catch (error) { this.#error = message(error); this.#publish(); }
  };

  /** Stop, drain and save. On save failure, calling finish again retries the
   * identical result, without starting another session or grading twice. */
  finish = async (): Promise<StoredTake | undefined> => {
    await this.#run("finishing", async () => {
      if (this.#discarded || this.#saved || !this.#session || this.#session.phase === "ready") return;
      this.#result ??= await this.#session.finish();
      this.#saved = await this.#backend.saveRehearsal(this.#result);
      this.#result = undefined;
      this.#unsubscribe?.();
      this.#unsubscribe = undefined;
    });
    return this.#saved;
  };

  /** Explicit cancellation, including a failed start or refused consent.
   * Releases the facade's active-take lock and removes the unsaved journals. */
  discard = (): Promise<void> => this.#run("discarding", async () => {
    if (this.#saved || this.#discarded) return;
    if (this.#session) {
      // The backend ends a demo take too, and clears its checkpoint.
      await this.#backend.discardRehearsal(this.#session.takeID);
      this.#unsubscribe?.();
      this.#unsubscribe = undefined;
    }
    this.#result = undefined;
    this.#discarded = true;
  });
}

/** Fixed inputs for one take. Key the workspace's controller owner by take
 * identity when starting a new take. Mounting/remounting views never starts it. */
export function useRehearsal(scriptOrID: Script | string, mode?: TakeMode, options?: RehearsalOptions): RehearsalController {
  const backend = useBackend();
  const [controller] = useState(() => new RehearsalController(backend, scriptOrID, mode, options));
  return controller;
}

/** Select a primitive or an existing snapshot field, not a newly allocated
 * object. Keep timer/meter consumers separate from the script's word views. */
export function useRehearsalState<T>(controller: RehearsalController, select: (state: RehearsalState) => T): T {
  const snapshot = () => select(controller.getSnapshot());
  return useSyncExternalStore(controller.subscribe, snapshot, snapshot);
}

export function useRehearsalToken(controller: RehearsalController, index: number): LiveToken | undefined {
  const subscribe = useCallback((listener: Listener) => controller.subscribeToken(index, listener), [controller, index]);
  const snapshot = useCallback(() => controller.getToken(index), [controller, index]);
  return useSyncExternalStore(subscribe, snapshot, snapshot);
}

export interface RecoveryState {
  readonly takes: readonly RecoveryOffer[];
  readonly busyTakeID: string | undefined;
  readonly errorMessage: string | undefined;
}

/** The prompt only needs the identity and summary, never the raw audio blobs
 * or the speech transcript in the underlying checkpoint. */
export interface RecoveryOffer {
  readonly takeID: string;
  readonly scriptID: string;
  readonly startedAt: Date;
  readonly duration: number;
  readonly phase: "interrupted" | "finished";
}

/** One recovery prompt for the workspace. Backend.open has already scanned the
 * journals. Saving/discarding via the facade also acknowledges the journals. */
export class RehearsalRecoveryController {
  readonly #backend: Backend;
  readonly #listeners = new Set<Listener>();
  #unsubscribe: (() => void) | undefined;
  #revision = -1;
  #state: RecoveryState = { takes: [], busyTakeID: undefined, errorMessage: undefined };
  #busy: string | undefined;
  #error: string | undefined;
  #task: Promise<void> | undefined;

  constructor(backend: Backend) { this.#backend = backend; }

  #refresh = (notify = true): void => {
    const previous = this.#state;
    const revision = this.#backend.revision;
    const takes = revision === this.#revision ? previous.takes
      : sameValue(previous.takes, this.#backend.recoveredRehearsals.map(({ checkpoint }) => ({
        takeID: checkpoint.takeID, scriptID: checkpoint.result.take.scriptID,
        startedAt: checkpoint.result.take.startedAt, duration: checkpoint.result.take.duration,
        phase: checkpoint.phase,
      })));
    this.#revision = revision;
    const errorMessage = this.#error ?? this.#backend.recoveryError;
    if (takes !== previous.takes || this.#busy !== previous.busyTakeID || errorMessage !== previous.errorMessage) {
      this.#state = Object.freeze({ takes, busyTakeID: this.#busy, errorMessage });
      if (notify) for (const listener of [...this.#listeners]) listener();
    }
  };

  getSnapshot = (): RecoveryState => {
    // Refresh synchronously on a first read, or after a period with no views.
    if (!this.#unsubscribe && this.#revision !== this.#backend.revision) this.#refresh(false);
    return this.#state;
  };

  subscribe = (listener: Listener): (() => void) => {
    this.#listeners.add(listener);
    this.#unsubscribe ??= this.#backend.subscribe(() => this.#refresh());
    this.#refresh();
    return () => {
      this.#listeners.delete(listener);
      if (!this.#listeners.size) { this.#unsubscribe?.(); this.#unsubscribe = undefined; }
    };
  };

  #decide(takeID: string, save: boolean): Promise<void> {
    if (this.#task) return this.#busy === takeID ? this.#task : Promise.resolve();
    if (!this.getSnapshot().takes.some(take => take.takeID === takeID)) return Promise.resolve();
    this.#busy = takeID;
    this.#error = undefined;
    const task = Promise.resolve().then(async () => {
      try {
        if (save) await this.#backend.saveRecoveredRehearsal(takeID);
        else await this.#backend.discardRecoveredRehearsal(takeID);
      } catch (error) { this.#error = message(error); }
      finally {
        this.#task = undefined;
        this.#busy = undefined;
        this.#refresh();
      }
    });
    this.#task = task;
    this.#refresh();
    return task;
  }

  save = (takeID: string): Promise<void> => this.#decide(takeID, true);
  discard = (takeID: string): Promise<void> => this.#decide(takeID, false);
}

export function useRehearsalRecovery(): { controller: RehearsalRecoveryController; state: RecoveryState } {
  const backend = useBackend();
  const [controller] = useState(() => new RehearsalRecoveryController(backend));
  const state = useSyncExternalStore(controller.subscribe, controller.getSnapshot, controller.getSnapshot);
  return { controller, state };
}
