// The workspace's rehearsal, on a real take. Shaped like the demo session the workspace controller drives
// (start with level, miss and done callbacks; stop), and like the session ScriptView reads (tokens, liveCursor,
// phase, subscribe). The take ends only by finishing: when every word has been said, or when the student stops.
import type { ScriptDocument } from "../../../src/ScriptModel/index.ts";
import type { TakeMode, TakeReport } from "../../../src/RehearsalAnalysis/index.ts";
import { TokenStatus } from "../../../src/ScriptTracking/index.ts";
import type { LiveToken, PaceStatus, RehearsalController, RehearsalPhase, RehearsalState, StoredTake } from "./rehearsal.ts";
import { rehearsalErrorMessage, settingsHash } from "./messages.ts";

export interface LiveSessionCallbacks {
  /** Five meter bars, 0 to 1, about ten times a second while listening. */
  onLevel(levels: number[]): void;
  /** The expected text of a word that was said wrong or skipped. */
  onMiss(expected: string): void;
  /** The take is finished and saved (or could not be saved: see onError). `dropped` says why a take wasn't kept. */
  onDone(said: number, wrong: number, take: StoredTake | undefined, report?: TakeReport | undefined, dropped?: "tooShort"): void;
  /** Something stopped the take or its save; the message is for the student. settings is the Settings screen that
   *  fixes it, when one does. */
  onError?(message: string, settings?: string): void;
  /** The browser can only recognise speech in the cloud: ask before continuing. The take stays open; answer with
   *  setSpeechConsent. The message explains the choice. */
  onConsentNeeded?(message: string): void;
  /** A drill finished a pass through its part: clean runs in a row so far, and how many it needs. */
  onDrill?(progress: DrillCount): void;
  /** Listening, paused (the microphone is off) or finished. */
  onPhase?(phase: RehearsalPhase): void;
  /** A timed run (the tab has a target time): where the student stands against it. */
  onPace?(pace: PaceStatus): void;
}
export interface DrillCount { passes: number; cleanStreak: number; needed: number; complete: boolean }

const barShape = [0.6, 0.85, 1, 0.85, 0.6];
const missed = (status: TokenStatus) => status.kind === "substituted" || status.kind === "skipped";
const said = (status: TokenStatus) => status.kind === "correct" || status.kind === "approximate";

export class LiveWorkspaceSession {
  readonly #controller: RehearsalController;
  readonly #document: ScriptDocument;
  readonly #pending: readonly LiveToken[];
  #callbacks: LiveSessionCallbacks | undefined;
  #seen = new Set<number>();
  #off: (() => void) | undefined;
  #finishing: Promise<StoredTake | undefined> | undefined;
  #endTimer: ReturnType<typeof setTimeout> | undefined;
  #lastError: string | undefined;
  #askedConsent = false;
  #drillPasses = 0;
  #lastPhase: RehearsalPhase | undefined;
  #lastPace: PaceStatus | undefined;

  /** How long after the last word lands the take finishes, so a trailing word can still settle. */
  static readonly settle = 700;
  /** Seconds: a take stopped sooner, short of the end, was a false start. */
  static readonly shortest = 3;

  readonly #reportFor: ((take: StoredTake) => Promise<TakeReport | undefined>) | undefined;

  /** reportFor loads a saved take's report, so the workspace can react to what really happened. */
  readonly #now: () => number;
  /** Milliseconds on `now`'s clock. */
  #listeningSince: number | undefined;
  constructor(controller: RehearsalController, document: ScriptDocument, reportFor?: (take: StoredTake) => Promise<TakeReport | undefined>,
    now: () => number = () => performance.now()) {
    this.#now = now;
    this.#reportFor = reportFor;
    this.#controller = controller;
    this.#document = document;
    this.#pending = document.tokens.map(token => ({ index: token.index, status: TokenStatus.pending, visibility: "shown" as const }));
  }

  get state(): RehearsalState { return this.#controller.getSnapshot(); }
  get tokens(): readonly LiveToken[] {
    const tokens = this.state.tokens;
    return tokens.length ? tokens : this.#pending;
  }
  get liveCursor(): number { return this.state.phase === "listening" ? this.state.liveCursor : -1; }
  get phase(): RehearsalPhase { return this.state.phase; }
  /** A drill's part; ScriptView dims the rest. */
  get focus(): { lowerBound: number; upperBound: number } | undefined {
    // Known before the take starts, so the first render already dims the rest of the script.
    const mode = this.#controller.mode as TakeMode | undefined;
    return this.state.drill?.range ?? (mode?.kind === "drill" ? mode.tokens : undefined);
  }
  subscribe = (listener: () => void): (() => void) => this.#controller.subscribe(listener);

  async start(callbacks: LiveSessionCallbacks): Promise<void> {
    this.#callbacks = callbacks;
    this.#off ??= this.#controller.subscribe(this.#update);
    await this.#controller.start();
    this.#listeningSince = this.#now();
    this.#update();
  }

  /** Stops listening and saves the take. A take that heard no word, or a false start, is thrown away instead
   *  (onDone gets no take). Safe to call more than once. */
  stop(): Promise<StoredTake | undefined> {
    clearTimeout(this.#endTimer);
    this.#finishing ??= !this.#heardAny() ? this.#drop() : this.#falseStart() ? this.#drop("tooShort") : this.#finish();
    return this.#finishing;
  }

  #falseStart(): boolean {
    const state = this.state, since = this.#listeningSince;
    return !state.drill && since !== undefined && this.#now() - since < LiveWorkspaceSession.shortest * 1000
      && state.tokens.at(-1)?.status.kind === "pending";
  }

  #heardAny(): boolean {
    const state = this.state;
    return state.tokens.some(t => t.status.kind !== "pending") || (state.drill?.passes.length ?? 0) > 0;
  }

  async #drop(reason?: "tooShort"): Promise<undefined> {
    await this.discard().catch(() => undefined);
    this.#callbacks?.onDone(0, 0, undefined, undefined, reason);
    return undefined;
  }

  /** Throws the take away (a failed start, or the student cancelling before saying anything). */
  async discard(): Promise<void> {
    clearTimeout(this.#endTimer);
    this.#off?.();
    this.#off = undefined;
    await this.#controller.discard();
  }

  /** Turns the microphone off without ending the take; resume carries on from the same word. */
  pause(): Promise<void> { clearTimeout(this.#endTimer); this.#endTimer = undefined; return this.#controller.pause(); }
  resume(): Promise<void> { return this.#controller.resume(); }
  /** Shows the next word's hint now (counts as a hint in the report). */
  requestHint(): boolean | undefined { return this.#controller.requestHint(); }
  /** Carry on from this word, as when the student taps it. */
  jump(index: number): void { this.#controller.jump(index); }

  setSpeechConsent(choice: "allowed" | "onDeviceOnly"): Promise<void> {
    this.#askedConsent = false;
    return this.#controller.setSpeechConsent(choice);
  }

  async #finish(): Promise<StoredTake | undefined> {
    let take: StoredTake | undefined;
    try {
      take = await this.#controller.finish();
    } catch {
      this.#callbacks?.onError?.("That take couldn't be saved. Keep this tab open and try again.");
    }
    this.#off?.();
    this.#off = undefined;
    const tokens = this.tokens;
    const report = take && this.#reportFor ? await this.#reportFor(take).catch(() => undefined) : undefined;
    this.#callbacks?.onDone(tokens.filter(t => said(t.status)).length, tokens.filter(t => missed(t.status)).length, take, report);
    return take;
  }

  #update = (): void => {
    const state = this.state;
    const callbacks = this.#callbacks;
    if (!callbacks) return;
    if (state.needsSpeechConsent) {
      // The session reports the consent question as its error message; it is a question, not a failure.
      if (!this.#askedConsent) {
        this.#askedConsent = true;
        this.#lastError = state.errorMessage;
        callbacks.onConsentNeeded?.(state.errorMessage ?? "This browser can only recognise speech online, which sends your voice to Apple or Google. Allow it?");
      }
    } else if (state.errorMessage && state.errorMessage !== this.#lastError) {
      this.#lastError = state.errorMessage;
      // The session's text can be a platform's own wording; say it in the app's words, with the fix.
      const message = rehearsalErrorMessage(state.errorMessage);
      callbacks.onError?.(`${message.text} ${message.fix}`, settingsHash(message.action));
    }
    if (state.phase !== this.#lastPhase) {
      this.#lastPhase = state.phase;
      callbacks.onPhase?.(state.phase);
    }
    if (state.pace && state.pace !== this.#lastPace) {
      this.#lastPace = state.pace;
      callbacks.onPace?.(state.pace);
    }
    if (state.phase !== "listening") return;
    callbacks.onLevel(barShape.map(weight => Math.max(0, Math.min(1, state.audioLevel * weight))));
    const drill = state.drill;
    if (drill && drill.passes.length !== this.#drillPasses) {
      // A new pass starts over: its words can be missed (and announced) again, but not the pass that just ended.
      this.#drillPasses = drill.passes.length;
      this.#seen = new Set(state.tokens.filter(t => t.status.kind !== "pending").map(t => t.index));
      callbacks.onDrill?.({ passes: drill.passes.length, cleanStreak: drill.cleanStreak, needed: drill.needed, complete: drill.isComplete });
      if (drill.isComplete && !this.#finishing) {
        clearTimeout(this.#endTimer);
        this.#endTimer = setTimeout(() => { void this.stop(); }, LiveWorkspaceSession.settle);
      }
    }
    for (const token of state.tokens) {
      if (this.#seen.has(token.index) || token.status.kind === "pending") continue;
      this.#seen.add(token.index);
      if (missed(token.status)) callbacks.onMiss(this.#document.tokens[token.index]?.text ?? "");
    }
    // The last word has a verdict: finish after a short settle. Words a tap jumped over stay open, so only the last
    // word counts. Started once, not on every update (the meter updates about ten times a second and would keep
    // pushing it back), and cancelled if the word reopens.
    const over = !drill && state.tokens.length > 0 && state.tokens.at(-1)!.status.kind !== "pending";
    if (!over && !drill) { clearTimeout(this.#endTimer); this.#endTimer = undefined; }
    else if (over && !this.#endTimer && !this.#finishing) this.#endTimer = setTimeout(() => { void this.stop(); }, LiveWorkspaceSession.settle);
  };
}
