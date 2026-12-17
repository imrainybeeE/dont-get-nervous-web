import {
  FadeEngine,
  type FadeSettings,
  type HintLevel,
  type HintRecord,
  HintScheduler,
  type HintSettings,
  type MasterySnapshot,
  type TokenOutcome,
  type Visibility,
} from "../Memorise/index.ts";
import { DrillPass, ReportBuilder, TakeDetail, TakeMode } from "../RehearsalAnalysis/index.ts";
import { type Script, ScriptDocument } from "../ScriptModel/index.ts";
import {
  type HeardWord,
  type RecognitionRequest,
  type RecordingTarget,
  type ScriptTracker,
  ScriptTrackers,
  type SpeechSource,
  TrackingSnapshot,
  TokenStatus,
  TranscriptEvent,
} from "../ScriptTracking/index.ts";
import type { AsyncStream } from "../Support/AsyncStream.ts";
import type { LiveCaptureObservable, LiveCaptureStatus } from "../Support/LiveCaptureState.ts";
import { RecordingJournal, type RecordingIdentity, type RecoveredRecording } from "../Support/RecordingJournal.ts";
import { newUUID } from "../Support/UUID.ts";
import { Observable } from "../Support/Observable.ts";
import { clamped, contains, indices, range } from "../Support/Range.ts";
import { graphemes } from "../Support/Text.ts";
import { DrillProgress, LiveToken, type PaceStatus, type RehearsalPhase, type RehearsalResult } from "./LiveState.ts";
import { LocalRehearsalCheckpointStore, type RecoveredRehearsal, type RehearsalCheckpoint, type RehearsalCheckpointStore } from "./RehearsalCheckpoint.ts";
import { SessionClock } from "./SessionClock.ts";

interface DrillAttemptState {
  progress: DrillProgress | undefined;
  /** Saved because repositioning may clear the most recent completed pass. */
  lastPass: { statuses: TokenStatus[]; times: (number | undefined)[] } | undefined;
  startedAt: number;
  hadHint: boolean;
  restarted: boolean;
  hadSpeech: boolean;
  /** Count of committed tracker events already processed by drill accounting. */
  seenEvents: number;
  shownHints: Map<number, HintLevel>;
}

export interface RehearsalSessionOptions {
  script: Script;
  document: ScriptDocument;
  mode: TakeMode;
  mastery: MasterySnapshot;
  fade: FadeSettings;
  hints: HintSettings;
  speech: SpeechSource;
  /** The take audio's file name for `TakeDetail.audioFileName`; undefined means no recording.
   *  A browser has no files, so the session hands the speech source its own `RecordingTarget` for each stretch and
   *  returns the recordings in `RehearsalResult.recordingSegments`. */
  recordingFileName: string | undefined;
  contextualStrings: string[];
  tracker?: ScriptTracker | undefined;
  clock?: SessionClock | undefined;
  /** Device-local recovery database; injected in Node tests. */
  recordingCheckpointFactory?: IDBFactory;
  /** Device-local result store, independent of audio; null disables it for demos. */
  checkpointStore?: RehearsalCheckpointStore | null;
  lifecycle?: Pick<Document, "visibilityState" | "addEventListener" | "removeEventListener">;
}

/** One live rehearsal. The UI binds to its state and calls `start`, `pause`, `resume`, `requestHint`, `jump` and `finish`.
 *
 *  All times are seconds on the take timeline: 0 when the take started, frozen while paused. */
export class RehearsalSession extends Observable {
  readonly #script: Script;
  readonly #document: ScriptDocument;
  readonly #mode: TakeMode;

  #phase: RehearsalPhase = "ready";
  #tokens: readonly LiveToken[];
  #liveCursor = 0;
  #audioLevel = 0;
  #elapsed = 0;
  #pace: PaceStatus | undefined;
  readonly #attempt: DrillAttemptState = {
    progress: undefined, lastPass: undefined, startedAt: 0, hadHint: false,
    restarted: false, hadSpeech: false, seenEvents: 0, shownHints: new Map(),
  };
  #activeHint: HintRecord | undefined;
  #errorMessage: string | undefined;

  static readonly tickInterval = 0.25;

  readonly #mastery: MasterySnapshot;
  readonly #fade: FadeSettings;
  readonly #speech: SpeechSource & LiveCaptureObservable;
  #unsubscribeCapture: (() => void) | undefined;
  readonly #request: RecognitionRequest;
  readonly #recordingFileName: string | undefined;
  readonly #takeID = newUUID();
  readonly #recordingJournal: RecordingJournal | undefined;
  readonly #checkpointStore: RehearsalCheckpointStore | undefined;
  #pendingCheckpoint: RehearsalCheckpoint | undefined;
  #checkpointTask: Promise<void> | undefined;
  #checkpointError: string | undefined;
  #lastCheckpointAt = -Infinity;
  readonly #lifecycle: RehearsalSessionOptions["lifecycle"];
  #removeLifecycle: (() => void) | undefined;
  #suspensionEnd: number | undefined;
  #recordingTimelineUncertain = false;
  #lastObservedTime = 0;
  #lastActivityAt = 0;
  #captureInterruptions = 0;
  readonly #clock: SessionClock;
  readonly #startVisibility: readonly Visibility[];
  /** Characters before each token, plus the total at the end; for timed-run pace. */
  readonly #characterOffsets: readonly number[];
  #tracker: ScriptTracker;
  #hints: HintScheduler;
  #heardWords: HeardWord[] = [];
  #recordingSegments: RecordingSegment[] = [];
  #furthestCursor = 0;
  #startedAt = new Date();
  #streamOffset = 0;
  #streamStartedAt = 0;
  #isConnecting = false;
  #pauseWhenConnected = false;
  #hasAcceptedStretch = false;
  #stream: AsyncStream<TranscriptEvent> | undefined;
  #pumpTask: Promise<void> | undefined;
  #stopTask: Promise<void> | undefined;
  #tickTask: AbortController | undefined;
  #finishTask: Promise<RehearsalResult> | undefined;

  constructor({
    script, document, mode, mastery, fade, hints, speech, recordingFileName, contextualStrings, tracker,
    clock = SessionClock.system, recordingCheckpointFactory = globalThis.indexedDB,
    checkpointStore, lifecycle = globalThis.document,
  }: RehearsalSessionOptions) {
    super();
    // These are stored by value, including their nested arrays.
    this.#script = structuredClone(script);
    this.#document = frozen(copyDocument(document));
    this.#mode = structuredClone(mode);
    this.#mastery = structuredClone(mastery);
    this.#fade = { ...fade };
    this.#speech = speech;
    this.#clock = clock;
    this.#lifecycle = lifecycle;
    this.#checkpointStore = checkpointStore === null ? undefined : checkpointStore ??
      (recordingCheckpointFactory ? new LocalRehearsalCheckpointStore(recordingCheckpointFactory) : undefined);
    this.#unsubscribeCapture = this.#speech.subscribe?.(() => this.#captureChanged());
    this.#tracker = tracker?.copy() ?? ScriptTrackers.make(this.#document, script.strictness);
    this.#hints = new HintScheduler(this.#document, hints);
    this.#request = {
      language: script.language,
      localeIdentifier: script.localeIdentifier,
      contextualStrings: [...contextualStrings],
      recording: undefined,
    };
    this.#recordingFileName = recordingFileName;
    this.#recordingJournal = recordingFileName !== undefined && recordingCheckpointFactory
      ? new RecordingJournal(recordingCheckpointFactory) : undefined;
    const visibility = FadeEngine.visibility(this.#document, this.#mastery, this.#fade);
    this.#startVisibility = visibility;
    this.#tokens = frozen(visibility.map((shown, index) => ({ index, status: TokenStatus.pending, visibility: shown, hint: undefined })));
    const offsets = [0];
    for (const token of document.tokens) offsets.push(offsets[offsets.length - 1]! + graphemes(token.text).length);
    this.#characterOffsets = offsets;
    if (mode.kind === "drill") {
      this.#attempt.progress = DrillProgress.make(clamped(mode.tokens, range(0, document.tokens.length)), mode.cleanPassesNeeded);
    }
  }

  get script(): Script { return structuredClone(this.#script); }
  get document(): ScriptDocument { return this.#document; }
  get mode(): TakeMode { return structuredClone(this.#mode); }
  get phase(): RehearsalPhase { return this.#phase; }
  get tokens(): readonly LiveToken[] { return this.#tokens; }
  /** The word the speaker is on, including unconfirmed speech. */
  get liveCursor(): number { return this.#liveCursor; }
  get audioLevel(): number { return this.#audioLevel; }
  get elapsed(): number { return this.#elapsed; }
  /** Timed runs only. */
  get pace(): PaceStatus | undefined { return structuredClone(this.#pace); }
  /** Drills only. */
  get drill(): DrillProgress | undefined { return structuredClone(this.#attempt.progress); }
  get activeHint(): HintRecord | undefined { return structuredClone(this.#activeHint); }
  get errorMessage(): string | undefined { return this.#errorMessage; }
  get checkpointError(): string | undefined { return this.#checkpointError; }
  get takeID(): string { return this.#takeID; }
  get captureStatus(): Readonly<LiveCaptureStatus> | undefined { return this.#speech.captureStatus; }
  /** Start/resume can be retried after the backend records the student's choice. */
  get needsSpeechConsent(): boolean { return this.captureStatus?.needsConsent ?? false; }

  /** Call on opening the app to discover interrupted audio. Unfinalized parts must be checked before playback.
   * The take ID is also the eventual saved take ID, allowing callers to ignore already-saved takes. */
  static recoverInterruptedTakes(factory: IDBFactory = globalThis.indexedDB): Promise<RecoveredRecording[]> {
    return factory ? new RecordingJournal(factory).recover() : Promise.resolve([]);
  }

  /** After saving or explicitly discarding recovery audio, remove its local journal. */
  static acknowledgeRecoveredTake(takeID: string, factory: IDBFactory = globalThis.indexedDB): Promise<void> {
    return factory ? new RecordingJournal(factory).acknowledge(takeID) : Promise.resolve();
  }

  /** A finished but unsaved result is recoverable too. Exclude saved and active take IDs. */
  static async recoverInterrupted(store: RehearsalCheckpointStore, factory: IDBFactory | undefined = globalThis.indexedDB,
    excludedTakeIDs: ReadonlySet<string> = new Set()): Promise<RecoveredRehearsal[]> {
    const [checkpoints, recordings] = await Promise.all([store.load(), this.recoverInterruptedTakes(factory)]);
    const audio = new Map(recordings.map(recording => [recording.takeID, recording]));
    return checkpoints.filter(checkpoint => checkpoint.version === 1 && !excludedTakeIDs.has(checkpoint.takeID))
      .sort((a, b) => b.result.take.startedAt.getTime() - a.result.take.startedAt.getTime())
      .map(checkpoint => ({ checkpoint, recording: audio.get(checkpoint.takeID) }));
  }

  static acknowledgeCheckpoint(takeID: string, store: RehearsalCheckpointStore): Promise<void> {
    return store.remove(takeID);
  }

  /** Wait for queued local writes; failures are visible through checkpointError. */
  async flushCheckpoint(): Promise<void> {
    while (this.#checkpointTask) await this.#checkpointTask;
  }

  // Controls

  async start(): Promise<void> {
    if (this.#phase !== "ready" || this.#isConnecting || this.#finishTask) return;
    if (this.#lifecycle?.visibilityState === "hidden") return;
    this.#startedAt = new Date();
    const drill = this.#attempt.progress;
    if (drill) {
      // Initialise the meaning tracker's attempt origin as well as its cursor.
      this.#tracker.restartPass(drill.range.lowerBound, 0);
      this.#refresh();
    }
    await this.#listen();
    await this.flushCheckpoint();
  }

  async pause(): Promise<void> {
    this.#checkForThaw();
    if (this.#phase === "paused" && !this.#isConnecting) {
      if (this.#stopTask) await this.#stopTask;
      if (this.#pumpTask) await this.#pumpTask;
      await this.flushCheckpoint();
      return;
    }
    return this.#pauseAt(this.#takeTime());
  }

  async #pauseAt(end: number): Promise<void> {
    if (this.#finishTask) return;
    if (this.#phase !== "listening") {
      if (this.#isConnecting) this.#pauseWhenConnected = true;
      return;
    }
    this.#elapsed = end;
    if (this.#mode.kind === "timed") this.#pace = this.#paceStatus(this.#mode.target, end);
    this.#phase = "paused";
    this.#tickTask?.abort();
    this.#checkpoint(end);
    const stopping = this.#stopSpeech();
    this.changed();
    await stopping;
    if (this.#pumpTask) await this.#pumpTask;
    if (this.#currentPhase() === "paused") {
      this.#tracker.ingest({ kind: "volatile", words: [], at: end });
      this.#refresh();
      this.#checkpoint(end);
      this.changed();
    }
    await this.flushCheckpoint();
  }

  /** Starts a new speech stream whose times continue from where the take paused. */
  async resume(): Promise<void> {
    if (this.#phase !== "paused" || this.#finishTask || this.#lifecycle?.visibilityState === "hidden") return;
    if (this.#stopTask) await this.#stopTask;
    if (this.#pumpTask) await this.#pumpTask;
    if (this.#currentPhase() !== "paused" || this.#finishTask || this.#isHidden()) return;
    await this.#listen();
    await this.flushCheckpoint();
  }

  /** Ends the take. Safe to call more than once; later calls return the same result. */
  finish(): Promise<RehearsalResult> {
    this.#checkForThaw();
    if (!this.#finishTask) {
      const end = this.#takeTime();
      // Mark finishing before any observer or connecting stream can run. Keep the listening
      // phase until the pump has drained the recogniser's final words.
      this.#finishTask = Promise.resolve().then(() => this.#complete(end));
      this.#tickTask?.abort();
    }
    return this.#finishTask.then((result) => structuredClone(result));
  }

  /** True when a hint was shown, false when there was nothing to hint (the next word is already showing), and
   *  undefined when the take isn't listening. */
  requestHint(): boolean | undefined {
    this.#checkForThaw();
    if (this.#finishTask) return undefined;
    if (this.#phase !== "listening" && this.#phase !== "paused") return undefined;
    const hint = this.#hints.manualHint(this.#takeTime(), this.#liveCursor, this.#startVisibility);
    if (!hint) return false;
    this.#show(hint);
    this.#checkpoint(this.#takeTime());
    this.changed();
    return true;
  }

  /** Moves the expected position, for when the speaker taps a word to carry on from there. In a drill, tapping back to
   *  the range's first word after starting it is starting again (that attempt fails); any other tap during an
   *  attempt makes it not clean. */
  jump(toToken: number): void {
    this.#checkForThaw();
    const index = toToken;
    if (this.#finishTask || this.#phase === "finished" || index < 0 || index > this.#document.tokens.length) return;
    const now = this.#takeTime();
    const drillRange = this.#attempt.progress?.range;
    if (drillRange) {
      this.#noteRestarts();
      const snapshot = this.#tracker.snapshot;
      // Meaning mode can begin at a later key word even before the student speaks.
      const started = this.#attempt.hadSpeech || this.#attempt.restarted || snapshot.liveCursor > snapshot.cursor;
      const drill = this.#attempt.progress;
      if (index <= drillRange.lowerBound && started && drill) {
        this.#attempt.progress = DrillProgress.record(drill, DrillPass.make({ start: this.#attempt.startedAt, end: now, clean: false }));
        this.#startNextAttempt(now);
      } else if (index > drillRange.lowerBound) {
        this.#attempt.restarted = true;
      }
    }
    this.#tracker.reposition(index, now);
    this.#trackerDidChange(now);
    this.#checkpoint(now);
    this.changed();
  }

  // Testing seams

  /** One event from the current speech stream, with times relative to that stream's start. */
  handle(event: TranscriptEvent): void {
    if (this.#phase === "finished") return;
    const offset = this.#streamOffset;
    this.#checkForThaw();
    if (this.#suspensionEnd !== undefined) {
      const limit = this.#suspensionEnd - offset;
      if (event.kind === "audioLevel" || event.kind === "volatile") return;
      if (event.kind === "final") {
        const words = event.words.filter(word => (word.end ?? word.start ?? event.at) <= limit);
        if (words.length === 0) return;
        event = { ...event, words, at: Math.min(event.at, limit) };
      }
    }
    if (event.kind !== "ended" && this.#phase === "listening") {
      this.#lastActivityAt = this.#clock.now;
      this.#lastObservedTime = Math.max(this.#lastObservedTime, this.#takeTime(), event.at + offset);
    }
    switch (event.kind) {
      case "audioLevel": {
        this.#audioLevel = event.level;
        // Silence can settle a sentence the meaning tracker held open; nothing else moves on a level reading.
        const cursor = this.#tracker.snapshot.cursor;
        this.#tracker.ingest({ kind: "audioLevel", level: event.level, at: event.at + offset });
        const moved = this.#tracker.snapshot.cursor;
        if (moved !== cursor) {
          this.#furthestCursor = Math.max(this.#furthestCursor, moved);
          if (this.#attempt.progress) this.#endDrillPassIfDone(event.at + offset);
          this.#trackerDidChange(event.at + offset);
          this.#checkpoint(event.at + offset);
        }
        this.changed();
        return;
      }
      case "ended":
        // A stream ends at every pause; the take ends only in `finish()`.
        return;
      case "final":
        if (this.#attempt.progress) {
          // One recognised result can hold the end of one pass and the start of the next; feeding a drill word by
          // word lets each pass end exactly where the speaker crossed the end of the range.
          const shifted = shiftedBy(event, offset);
          if (shifted.kind !== "final") return;
          const time = shifted.at;
          this.#heardWords.push(...shifted.words);
          for (const word of shifted.words) {
            const wordTime = word.end ?? time;
            this.#attempt.hadSpeech = true;
            this.#tracker.ingest({ kind: "final", words: [word], at: wordTime });
            this.#furthestCursor = Math.max(this.#furthestCursor, this.#tracker.snapshot.cursor);
            this.#endDrillPassIfDone(wordTime);
          }
          this.#trackerDidChange(time);
          this.#checkpoint(time);
          this.changed();
          return;
        }
        break;
      case "volatile":
        break;
    }
    const shifted = shiftedBy(event, offset);
    if (shifted.kind === "final") this.#heardWords.push(...shifted.words);
    this.#tracker.ingest(shifted);
    this.#furthestCursor = Math.max(this.#furthestCursor, this.#tracker.snapshot.cursor);
    const hint = this.#trackerDidChange(TranscriptEvent.time(shifted));
    if (shifted.kind === "final" || hint) this.#checkpoint(shifted.at);
    this.changed();
  }

  /** Runs every `tickInterval` while listening; `now` is take time. */
  tick(now: number): void {
    this.#elapsed = now;
    const snapshot = this.#tracker.snapshot;
    const hint = this.#hints.update(now, snapshot.liveCursor, snapshot.lastProgressAt, this.#startVisibility);
    if (hint) this.#show(hint);
    this.#activeHint = this.#hints.active;
    if (this.#mode.kind === "timed") this.#pace = this.#paceStatus(this.#mode.target, now);
    if (hint || now - this.#lastCheckpointAt >= 1) this.#checkpoint(now);
    this.changed();
  }

  // Listening

  async #listen(): Promise<void> {
    if (this.#isConnecting || this.#phase === "finished" || this.#finishTask) return;
    this.#isConnecting = true;
    this.#captureInterruptions = 0;
    this.#installLifecycle();
    let notify = false;
    try {
      this.#errorMessage = undefined;
      this.changed();
      if (this.#finishTask) return;
      const segment = this.#nextRecordingSegment();
      const request: RecognitionRequest = { ...this.#request, contextualStrings: [...this.#request.contextualStrings], recording: segment };
      let stream: AsyncStream<TranscriptEvent>;
      try {
        stream = await this.#speech.start(request);
      } catch (error) {
        this.#errorMessage = messageOf(error);
        this.#pauseWhenConnected = false;
        notify = true;
        return;
      }
      if (this.#currentPhase() === "finished" || this.#finishTask) {
        // The take ended while the microphone connected; discard this segment and stop the late stream.
        await this.#stopSource(stream);
        return;
      }
      this.#stream = stream;
      this.#hasAcceptedStretch = true;
      this.#stopTask = undefined;
      if (segment) this.#recordingSegments.push(segment);
      if (this.#pauseWhenConnected || this.#lifecycle?.visibilityState === "hidden") {
        this.#pauseWhenConnected = false;
        await this.#stopSpeech();
        if (this.#currentPhase() !== "finished" && !this.#finishTask) {
          this.#phase = "paused";
          this.#checkpoint(this.#elapsed);
          notify = true;
        }
        return;
      }
      this.#streamOffset = this.#elapsed;
      this.#streamStartedAt = this.#clock.now;
      this.#suspensionEnd = undefined;
      this.#lastObservedTime = this.#elapsed;
      this.#lastActivityAt = this.#clock.now;
      this.#phase = "listening";
      this.#pumpTask = this.#pump(stream);
      this.#tickTask = this.#runTicks();
      this.#checkpoint(this.#elapsed);
      notify = true;
    } finally {
      // Subscribers can synchronously retry a failed connection or pause/finish a successful one.
      this.#isConnecting = false;
      if (this.#currentPhase() === "ready") {
        this.#removeLifecycle?.();
        this.#removeLifecycle = undefined;
      }
      if (notify) this.changed();
    }
  }

  async #pump(stream: AsyncStream<TranscriptEvent>): Promise<void> {
    try {
      for await (const event of stream) this.handle(event);
      // A finite demo/file source can end normally while the rehearsal clock keeps running.
      // Only a live browser capture's termination is a suspension.
      if (this.captureStatus !== undefined && this.#phase === "listening" && !this.#finishTask) {
        this.#suspend(this.#lastObservedTime, "Microphone capture ended. Resume to continue.");
      }
    } catch (error) {
      const stopping = this.#stopSpeech();
      this.#streamFailed(error);
      await stopping;
    }
  }

  /** Browser recording is written asynchronously. Join one stop per accepted stretch, including failure cleanup. */
  #stopSpeech(): Promise<void> {
    const stream = this.#stream;
    return this.#stopTask ??= Promise.resolve().then(() => this.#stopSource(stream));
  }

  async #stopSource(stream: AsyncStream<TranscriptEvent> | undefined): Promise<void> {
    try {
      await this.#speech.stop();
    } catch (error) {
      // Stopping never throws; retain the transcript and surface the browser failure.
      this.#errorMessage = messageOf(error);
      // A rejected stop may never terminate its event stream. Close it so the pump can drain and complete.
      stream?.continuation.finish();
      this.changed();
    }
  }

  /** The tick loop: cancelled through the returned controller. */
  #runTicks(): AbortController {
    const controller = new AbortController();
    const signal = controller.signal;
    const clock = this.#clock;
    void (async () => {
      while (!signal.aborted) {
        const before = clock.now;
        try {
          await clock.sleep(RehearsalSession.tickInterval, signal);
        } catch {
          // A cancelled sleep ends the loop below.
        }
        if (signal.aborted) return;
        if (clock.now - before > 2 && clock.now - this.#lastActivityAt > 2) {
          this.#suspend(this.#lastObservedTime, "Capture was suspended. Resume to continue.");
          return;
        }
        const now = this.#takeTime();
        this.#lastActivityAt = clock.now;
        this.#lastObservedTime = Math.max(this.#lastObservedTime, now);
        this.tick(now);
      }
    })();
    return controller;
  }

  /** Each stretch between pauses records to its own segment, so resuming never overwrites earlier audio. */
  #nextRecordingSegment(): RecordingSegment | undefined {
    if (this.#recordingFileName === undefined) return undefined;
    return this.#recordingJournal
      ? new JournaledRecordingSegment(this.#recordingJournal, {
        takeID: this.#takeID, scriptID: this.#script.id, startedAt: this.#startedAt, stretch: this.#recordingSegments.length,
      })
      : new RecordingSegment();
  }

  #streamFailed(error: unknown): void {
    this.#errorMessage = messageOf(error);
    if (this.#phase !== "listening") {
      this.changed();
      return;
    }
    if (this.#takeTime() - this.#lastObservedTime > 0.1) this.#recordingTimelineUncertain = true;
    this.#elapsed = this.#lastObservedTime;
    if (this.#mode.kind === "timed") this.#pace = this.#paceStatus(this.#mode.target, this.#elapsed);
    this.#audioLevel = 0;
    this.#suspensionEnd = this.#elapsed;
    this.#phase = "paused";
    this.#tickTask?.abort();
    this.#tracker.ingest({ kind: "volatile", words: [], at: this.#elapsed });
    this.#refresh();
    this.#checkpoint(this.#elapsed);
    this.changed();
  }

  #takeTime(): number {
    return this.#phase === "listening" ? this.#streamOffset + this.#clock.now - this.#streamStartedAt : this.#elapsed;
  }

  /** A callback delivered immediately after thaw may beat both visibilitychange and the tick timer. */
  #checkForThaw(): void {
    if (this.#phase === "listening" && !this.#finishTask && this.#lifecycle && this.#clock.now - this.#lastActivityAt > 2) {
      this.#suspend(this.#lastObservedTime, "Capture was suspended. Resume to continue.");
    }
  }

  #isHidden(): boolean { return this.#lifecycle?.visibilityState === "hidden"; }

  #installLifecycle(): void {
    if (this.#removeLifecycle || !this.#lifecycle) return;
    const lifecycle = this.#lifecycle;
    const suspend = () => this.#suspend(this.#clock.now - this.#lastActivityAt > 2 ? this.#lastObservedTime : this.#takeTime());
    const visibility = () => { if (lifecycle.visibilityState === "hidden") suspend(); };
    lifecycle.addEventListener("visibilitychange", visibility);
    lifecycle.addEventListener("freeze", suspend);
    globalThis.window?.addEventListener("pagehide", suspend);
    this.#removeLifecycle = () => {
      lifecycle.removeEventListener("visibilitychange", visibility);
      lifecycle.removeEventListener("freeze", suspend);
      globalThis.window?.removeEventListener("pagehide", suspend);
    };
  }

  #captureChanged(): void {
    const status = this.captureStatus;
    const interrupted = status && status.interruptions > this.#captureInterruptions;
    this.#captureInterruptions = status?.interruptions ?? 0;
    const muted = status?.recordingError?.includes("microphone capture was muted");
    if (this.#phase === "listening" && (interrupted || muted)) {
      this.#suspend(this.#lastObservedTime, status?.interruption ?? status?.recordingError);
    } else if (this.#isConnecting && muted) {
      this.#pauseWhenConnected = true;
    }
    this.changed();
  }

  #suspend(end: number, message?: string): void {
    if (this.#finishTask) return;
    if (this.#phase === "listening") {
      this.#suspensionEnd = Math.max(this.#streamOffset, end, this.#lastObservedTime);
      if (this.#takeTime() - this.#suspensionEnd > 0.1) this.#recordingTimelineUncertain = true;
      if (message) this.#errorMessage = message;
      this.#audioLevel = 0;
      void this.#pauseAt(this.#suspensionEnd);
    } else if (this.#isConnecting) {
      this.#pauseWhenConnected = true;
      this.#recordingTimelineUncertain = true;
    }
  }

  /** Reads the phase afresh after an `await`, where another call may have changed it. */
  #currentPhase(): RehearsalPhase {
    return this.#phase;
  }

  async #complete(end: number): Promise<RehearsalResult> {
    if (this.#phase === "listening") await this.#stopSpeech();
    else if (this.#stopTask) await this.#stopTask;
    if (this.#pumpTask) await this.#pumpTask;
    this.#elapsed = end;
    this.#phase = "finished";
    this.#removeLifecycle?.();
    this.#removeLifecycle = undefined;
    this.#unsubscribeCapture?.();
    this.#unsubscribeCapture = undefined;
    this.#tracker.ingest({ kind: "ended", at: end });
    this.#furthestCursor = Math.max(this.#furthestCursor, this.#tracker.snapshot.cursor);
    if (this.#attempt.progress) this.#endDrillPassIfDone(end);
    this.#activeHint = undefined;
    this.#refresh();
    this.changed();

    const result = this.#result(this.#tracker.snapshot, end);
    this.#checkpoint(end, result);
    await this.flushCheckpoint();
    return result;
  }

  #result(snapshot: TrackingSnapshot, end: number, recovery = false, attempt = this.#attempt,
    furthest = this.#furthestCursor): RehearsalResult {
    const drillRange = attempt.progress?.range;
    const lastPass = attempt.lastPass;
    if (drillRange && lastPass && snapshot.cursor <= drillRange.lowerBound) {
      for (const index of indices(drillRange)) {
        snapshot.committedStatuses[index] = lastPass.statuses[index]!;
        snapshot.tokenTimes[index] = lastPass.times[index];
      }
    }
    const outcomes = this.#takeOutcomes(snapshot, furthest, drillRange);
    // The stretches' recordings play one after another. Past a stretch with no recording, or one that stopped early,
    // the rest would play at the wrong times against the take's word times, so the audio stops there.
    const recordingSegments: Blob[] = [];
    if (!recovery && !this.#recordingTimelineUncertain) {
      for (const segment of this.#recordingSegments) {
        if (segment.audio.length === 0 || segment.audio.some(audio => audio.size === 0)) break;
        recordingSegments.push(...segment.audio);
        if (!segment.complete) break;
      }
    }
    const take = TakeDetail.make({
      id: this.#takeID,
      scriptID: this.#script.id,
      revision: this.#document.revision,
      tokenTexts: this.#document.tokens.map(token => token.text),
      mode: this.#mode,
      startedAt: this.#startedAt,
      duration: end,
      statuses: snapshot.committedStatuses,
      visibility: [...this.#startVisibility],
      outcomes,
      tokenTimes: snapshot.tokenTimes,
      heardWords: this.#heardWords,
      extraWords: snapshot.extraWords,
      events: snapshot.events,
      hints: this.#hints.records,
      drillPasses: [...(attempt.progress?.passes ?? [])],
      audioFileName: recordingSegments.length === 0 ? undefined : this.#recordingFileName,
    });
    const updated = TakeMode.updatesMastery(this.#mode)
      ? FadeEngine.applying(outcomes, this.#mastery, this.#document, this.#fade)
      : this.#mastery;
    return {
      take,
      report: ReportBuilder.report(take, this.#document),
      mastery: updated,
      recordingSegments,
    };
  }

  /** Finalize only a copy: final recognition may still be awaiting tracker context.
   * The live session continues with exactly its existing tracker and drill state. */
  #checkpoint(end: number, finished?: RehearsalResult): void {
    if (!this.#checkpointStore || !this.#hasAcceptedStretch || this.#phase === "ready" || (this.#phase === "finished" && !finished)) return;
    const store = this.#checkpointStore;
    // An earlier recognizer timestamp must not shrink a checkpoint written on the current clock.
    if (!finished && this.#suspensionEnd === undefined) end = Math.max(end, this.#elapsed, this.#lastObservedTime);
    if (this.#suspensionEnd !== undefined && !finished) end = this.#suspensionEnd;
    this.#lastCheckpointAt = end;
    let result = finished;
    try {
      let cursor = this.#tracker.snapshot.cursor;
      if (!result) {
        const tracker = this.#tracker.copy();
        const attempt = structuredClone(this.#attempt);
        tracker.ingest({ kind: "ended", at: end });
        cursor = tracker.snapshot.cursor;
        let furthest = Math.max(this.#furthestCursor, cursor);
        if (attempt.progress) furthest = this.#settleDrill(end, tracker, attempt, furthest);
        result = this.#result(tracker.snapshot, end, true, attempt, furthest);
      }
      const { recordingSegments, ...withoutAudio } = result;
      this.#pendingCheckpoint = structuredClone({
        version: 1, takeID: this.#takeID, phase: finished ? "finished" : "interrupted",
        cursor, result: { ...withoutAudio, take: { ...withoutAudio.take, audioFileName: undefined } },
        recordingFileName: this.#recordingFileName,
        recordingStretches: this.#recordingSegments.length,
        finishedRecordingParts: finished && recordingSegments.length > 0 ? recordingSegments.length : undefined,
      } satisfies RehearsalCheckpoint);
    } catch (error) {
      this.#checkpointError = messageOf(error);
      return;
    }
    if (this.#checkpointTask) return;
    // Serialize and coalesce writes so a slow disk cannot overwrite newer state or grow an unbounded queue.
    this.#checkpointTask = Promise.resolve().then(async () => {
      const previousError = this.#checkpointError;
      while (this.#pendingCheckpoint) {
        const checkpoint = this.#pendingCheckpoint;
        this.#pendingCheckpoint = undefined;
        try {
          await store.save(checkpoint);
          this.#checkpointError = undefined;
        } catch (error) {
          this.#checkpointError = messageOf(error);
        }
      }
      // Clear in the same turn as the empty-queue check. A later enqueue must start a new writer.
      this.#checkpointTask = undefined;
      if (previousError !== this.#checkpointError) {
        try { this.changed(); } catch { /* Observers cannot break the recovery writer. */ }
      }
    });
  }

  /** Words up to the furthest point reached are graded; a drill grades only its range. */
  #takeOutcomes(snapshot: TrackingSnapshot, furthest: number, drillRange: DrillProgress["range"] | undefined): TokenOutcome[] {
    const outcomes = FadeEngine.outcomes(snapshot.committedStatuses, this.#hints.records, furthest);
    if (drillRange) {
      for (let index = 0; index < outcomes.length; index++) {
        if (!contains(drillRange, index)) outcomes[index] = "notReached";
      }
    }
    return outcomes;
  }

  // State updates

  #trackerDidChange(time: number): boolean {
    const snapshot = this.#tracker.snapshot;
    const hint = this.#suspensionEnd === undefined ? this.#hints.update(time, snapshot.liveCursor, snapshot.lastProgressAt, this.#startVisibility) : undefined;
    if (hint) this.#show(hint);
    this.#activeHint = this.#hints.active;
    this.#refresh();
    return hint !== undefined;
  }

  #show(hint: HintRecord): void {
    const shown = this.#attempt.shownHints.get(hint.tokenIndex) ?? hint.level;
    this.#attempt.shownHints.set(hint.tokenIndex, shown >= hint.level ? shown : hint.level);
    if (this.#attempt.progress && contains(this.#attempt.progress.range, hint.tokenIndex)) this.#attempt.hadHint = true;
    this.#activeHint = hint;
    this.#refresh();
  }

  /** Ends the pass once confirmed words reach the end of the range, at the word that got there; words heard after it
   *  start the next pass. Speech that only carried on past the range isn't a pass. */
  #endDrillPassIfDone(at: number): void {
    this.#furthestCursor = this.#settleDrill(at, this.#tracker, this.#attempt, this.#furthestCursor);
  }

  #settleDrill(at: number, tracker: ScriptTracker, attempt: DrillAttemptState, furthest: number): number {
    this.#noteRestarts(tracker, attempt);
    const drillRange = attempt.progress?.range;
    if (!drillRange) return furthest;
    const reached = tracker.snapshot;
    if (reached.confirmedCursor < drillRange.upperBound) return furthest;
    const time = reached.confirmedEnd === undefined ? at : Math.min(reached.confirmedEnd, at);
    tracker.restartPass(drillRange.lowerBound, time);
    this.#noteRestarts(tracker, attempt);
    const drill = attempt.progress;
    if (!drill) return furthest;
    const snapshot = tracker.snapshot;
    const statuses = snapshot.committedStatuses;
    const rangeIndices = indices(drillRange);
    const said = rangeIndices.some((index) => statuses[index]!.kind !== "skipped");
    const clean = !attempt.hadHint && !attempt.restarted && !rangeIndices.some((index) => TokenStatus.isError(statuses[index]!));
    if (said) {
      attempt.progress = DrillProgress.record(drill, DrillPass.make({ start: attempt.startedAt, end: time, clean }));
      attempt.lastPass = { statuses: [...statuses], times: [...snapshot.tokenTimes] };
      furthest = Math.max(furthest, drillRange.upperBound);
    }
    this.#startNextAttempt(time, attempt);
    return furthest;
  }

  /** Restarts the tracker has confirmed since the last look. Going back to the start of the range ends the attempt
   *  before it, unfinished; going back within the range means this attempt isn't clean. */
  #noteRestarts(tracker = this.#tracker, attempt = this.#attempt): void {
    const events = tracker.snapshot.events;
    try {
      let drill = attempt.progress;
      if (!drill) return;
      for (const event of events.slice(attempt.seenEvents)) {
        if (event.kind !== "restart") continue;
        if (event.toToken <= drill.range.lowerBound) {
          drill = DrillProgress.record(drill, DrillPass.make({ start: attempt.startedAt, end: event.at, clean: false }));
          attempt.progress = drill;
          this.#startNextAttempt(event.at, attempt);
          // The committed speech that triggered the restart starts the new attempt.
          attempt.hadSpeech = true;
        } else if (contains(drill.range, event.toToken)) {
          attempt.restarted = true;
        }
      }
    } finally {
      attempt.seenEvents = events.length;
    }
  }

  #startNextAttempt(time: number, attempt = this.#attempt): void {
    attempt.startedAt = time;
    attempt.hadHint = false;
    attempt.restarted = false;
    attempt.hadSpeech = false;
    const drillRange = attempt.progress?.range;
    if (drillRange) for (const index of indices(drillRange)) attempt.shownHints.delete(index);
  }

  #refresh(): void {
    const snapshot = this.#tracker.snapshot;
    if (this.#liveCursor !== snapshot.liveCursor) this.#liveCursor = snapshot.liveCursor;
    const current = this.#tokens;
    const updated: LiveToken[] = current.map((_, index) => ({
      index,
      status: this.#displayedStatus(index, snapshot),
      visibility: this.#startVisibility[index]!,
      hint: this.#attempt.shownHints.get(index),
    }));
    if (updated.some((token, index) => !LiveToken.equals(token, current[index]!))) this.#tokens = frozen(updated);
  }

  /** In a drill, words of the range the speaker hasn't reached in this pass show as not yet said. */
  #displayedStatus(index: number, snapshot: TrackingSnapshot): TokenStatus {
    const drillRange = this.#attempt.progress?.range;
    if (drillRange && contains(drillRange, index) && index >= snapshot.liveCursor) return TokenStatus.pending;
    return index < snapshot.statuses.length ? snapshot.statuses[index]! : TokenStatus.pending;
  }

  #paceStatus(target: number, now: number): PaceStatus {
    const offsets = this.#characterOffsets;
    const total = offsets[offsets.length - 1] ?? 0;
    const said = offsets[Math.min(this.#liveCursor, offsets.length - 1)]!;
    const share = total === 0 ? 0 : said / total;
    const expected = target * share;
    return {
      target,
      expectedElapsed: expected,
      aheadBy: expected - now,
      projectedTotal: share > 0 ? now / share : undefined,
    };
  }
}

/** Keep the parsed document's methods while copying its data. */
function copyDocument(document: ScriptDocument): ScriptDocument {
  return Object.assign(Object.create(ScriptDocument.prototype) as ScriptDocument, structuredClone(document));
}

/** The document and live tokens are read on every render, so instead of copying them on each
 *  read, the session's own copies are frozen and shared. */
function frozen<T>(value: T): T {
  if (typeof value === "object" && value !== null && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const child of Object.values(value)) frozen(child);
  }
  return value;
}

/** The recording of one stretch between pauses. The speech source writes it when that stretch's stream stops. */
class RecordingSegment implements RecordingTarget {
  audio: Blob[] = [];
  /** False when recording stopped early, so the audio covers only the stretch's start. */
  complete = true;

  async write(audio: Blob): Promise<void> {
    this.audio = [audio];
  }
}

class JournaledRecordingSegment extends RecordingSegment {
  readonly #journal: RecordingJournal;
  readonly #identity: RecordingIdentity;

  constructor(journal: RecordingJournal, identity: RecordingIdentity) {
    super();
    this.#journal = journal;
    this.#identity = identity;
  }

  checkpoint(part: number, sequence: number, audio: Blob): Promise<void> {
    return this.#journal.checkpoint(this.#identity, part, sequence, audio);
  }

  finalizePart(part: number, audio: Blob): Promise<void> {
    return this.#journal.finalizePart(this.#identity, part, audio);
  }

  async writeSegments(audio: Blob[], complete: boolean): Promise<void> {
    this.audio = [...audio];
    this.complete = complete;
  }
}

function shiftedBy(event: TranscriptEvent, offset: number): TranscriptEvent {
  const shift = (words: HeardWord[]): HeardWord[] =>
    words.map((word) => ({
      ...word,
      start: word.start === undefined ? undefined : word.start + offset,
      end: word.end === undefined ? undefined : word.end + offset,
    }));
  switch (event.kind) {
    case "volatile":
      return { kind: "volatile", words: shift(event.words), at: event.at + offset };
    case "final":
      return { kind: "final", words: shift(event.words), at: event.at + offset };
    case "audioLevel":
      return { kind: "audioLevel", level: event.level, at: event.at + offset };
    case "ended":
      return { kind: "ended", at: event.at + offset };
  }
}

/** A readable message for any thrown value. */
export function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
