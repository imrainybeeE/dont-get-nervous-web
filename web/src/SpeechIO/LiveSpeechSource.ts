import type { RecognitionRequest, RecordingTarget, SpeechSource, TranscriptEvent } from "../ScriptTracking/index.ts";
import { AsyncStream, type Continuation } from "../Support/AsyncStream.ts";
import { Observable } from "../Support/Observable.ts";
import type { LiveCaptureStatus, SpeechConsent } from "../Support/LiveCaptureState.ts";
import type { CheckpointRecordingTarget } from "../Support/RecordingJournal.ts";
import { CaptureProcessor } from "./CaptureProcessor.ts";
import { CheckpointRecorder } from "./CheckpointRecorder.ts";
import { describeError, SpeechIOError } from "./SpeechIOError.ts";
import { readyRecognizer, type ReadyRecognizer } from "./SpeechModels.ts";
import { ScreenWakeLock } from "./ScreenWakeLock.ts";
import {
  type AnalyserNodeLike,
  type AudioContextLike,
  browserSpeechPlatform,
  type MediaStreamLike,
  type MediaStreamTrackLike,
  type SpeechPlatform,
} from "./SpeechPlatform.ts";
import { TakeRecorder } from "./TakeRecorder.ts";
import { Transcription } from "./Transcription.ts";

export interface SpeechSourceOptions {
  /** Let the browser send speech to its cloud recogniser when it cannot recognise the language on the device. */
  allowCloud?: boolean;
  /** Read the current device choice before every attempt; direct low-level callers default to local only. */
  speechConsent?: () => Promise<SpeechConsent>;
  platform?: SpeechPlatform;
  /** A recording may be unavailable even though transcription can continue. */
  onRecordingUnavailable?: (error: SpeechIOError) => void;
}

export interface SpeechCaptureStatus extends LiveCaptureStatus {
  /** Nonempty contextual phrases were withheld because cloud consent covers audio only. */
  contextualPhrasesWithheld?: true;
}

interface Running {
  stream: MediaStreamLike;
  track: MediaStreamTrackLike;
  context: AudioContextLike;
  processor: CaptureProcessor;
  recorder: TakeRecorder | CheckpointRecorder | undefined;
  discardedCheckpoint?: CheckpointRecorder;
  recording: RecordingTarget | undefined;
  transcription: Transcription;
  wakeLock: ScreenWakeLock;
  events: Continuation<TranscriptEvent>;
  clock: () => number;
  failure?: SpeechIOError;
}

/** What `start` has acquired so far, so a failure releases exactly that. */
interface Acquired {
  controller?: AbortController;
  stream?: MediaStreamLike;
  context?: AudioContextLike;
  processor?: CaptureProcessor;
  recorder?: TakeRecorder | CheckpointRecorder;
  transcription?: Transcription;
}

/** Transcribes the microphone live, optionally recording the take. Time starts at 0 when listening starts. */
export class LiveSpeechSource extends Observable implements SpeechSource {
  readonly #allowCloud: boolean;
  readonly #platform: SpeechPlatform;
  readonly #speechConsent: SpeechSourceOptions["speechConsent"];
  #running: Running | undefined;
  #starting: Acquired | undefined;
  #stopPromise: Promise<void> | undefined;
  readonly #onRecordingUnavailable: SpeechSourceOptions["onRecordingUnavailable"];
  #recordingError: SpeechIOError | undefined;
  #captureStatus: SpeechCaptureStatus = { needsConsent: false, mode: "inactive", interruptions: 0, wakeLock: "inactive" };

  get captureStatus(): Readonly<SpeechCaptureStatus> { return { ...this.#captureStatus }; }

  #setStatus(update: Partial<SpeechCaptureStatus>): void {
    this.#captureStatus = { ...this.#captureStatus, ...update };
    try { this.changed(); } catch { /* An observer must not interrupt microphone cleanup. */ }
  }

  /** The reason the current/last take has no recording, if recording was requested. */
  get recordingError(): SpeechIOError | undefined { return this.#recordingError; }

  constructor(options: SpeechSourceOptions = {}) {
    super();
    this.#allowCloud = options.allowCloud ?? false;
    this.#speechConsent = options.speechConsent;
    this.#platform = options.platform ?? browserSpeechPlatform();
    this.#onRecordingUnavailable = options.onRecordingUnavailable;
  }

  async start(request: RecognitionRequest): Promise<AsyncStream<TranscriptEvent>> {
    if (this.#running || this.#starting) throw new SpeechIOError({ kind: "audioEngine", message: "Already listening." });
    const controller = new AbortController();
    const acquired: Acquired = { controller };
    this.#starting = acquired;
    this.#stopPromise = undefined;
    this.#recordingError = undefined;
    this.#captureStatus = { needsConsent: false, mode: "inactive", interruptions: 0, wakeLock: "inactive" };
    try {
      // Privacy and capability preflight must precede the microphone permission prompt.
      const consent = this.#speechConsent
        ? await waitForStartup(this.#speechConsent(), controller.signal)
        : this.#allowCloud;
      const recognizer = await waitForStartup(readyRecognizer(request, consent, this.#platform), controller.signal);
      this.#checkStartup(acquired);
      const stream = await waitForStartup(this.#requestMicrophone().then(stream => {
        // A permission prompt cannot be dismissed programmatically. A grant that arrives after
        // cancellation belongs to the discarded run, and must never reach the recogniser.
        if (controller.signal.aborted) {
          release({ stream });
          throw startupCancelled();
        }
        acquired.stream = stream;
        return stream;
      }), controller.signal);
      this.#checkStartup(acquired);
      // The device choice may have changed while the browser's permission prompt was open.
      if (!recognizer.processLocally && this.#speechConsent) {
        const current = await waitForStartup(this.#speechConsent(), controller.signal);
        this.#checkStartup(acquired);
        if (current !== "allowed") {
          throw new SpeechIOError({ kind: current === "notAsked" ? "needsConsent" : "onDeviceUnavailable", locale: request.localeIdentifier });
        }
      }
      return await this.#startListening(request, stream, acquired, recognizer);
    } catch (error) {
      release(acquired);
      if (this.#starting === acquired && error instanceof SpeechIOError && error.reason.kind === "needsConsent") {
        this.#setStatus({ needsConsent: true });
      }
      throw error;
    } finally {
      if (this.#starting === acquired) this.#starting = undefined;
    }
  }

  #checkStartup(acquired: Acquired): void {
    if (acquired.controller?.signal.aborted || this.#starting !== acquired) throw startupCancelled();
  }

  stop(): Promise<void> {
    if (this.#stopPromise) return this.#stopPromise;
    const starting = this.#starting;
    if (starting) {
      starting.controller?.abort();
      this.#starting = undefined;
      if (!this.#running) release(starting);
    }
    const run = this.#running;
    if (!run) return this.#stopPromise = Promise.resolve();
    const end = run.clock();
    // Publish the barrier first, then freeze recognition and stop capture in this same turn.
    // A result/end callback can arrive immediately after stop() returns.
    let resolveStop: () => void = () => {};
    let rejectStop: (error: unknown) => void = () => {};
    const promise = new Promise<void>((resolve, reject) => {
      resolveStop = resolve;
      rejectStop = reject;
    });
    this.#stopPromise = promise;
    run.wakeLock.stop();
    void this.#finish(run, end).then(resolveStop, rejectStop);
    return promise;
  }

  async #finish(run: Running, end: number): Promise<void> {
    run.processor.stop();
    run.track.onended = null;
    run.track.onmute = null;
    if (run.track.muted && run.recorder) this.#dropMutedRecording(run);
    let released = false;
    try {
      const [, recorded] = await Promise.all([run.transcription.stop(end), settle<Blob | Blob[]>(run.recorder?.finish())]);
      release({ stream: run.stream, context: run.context });
      released = true;
      const checkpoint = run.recorder instanceof CheckpointRecorder ? run.recorder : run.discardedCheckpoint;
      await checkpoint?.drain();
      if (recorded?.ok === false) {
        this.#unavailable(recorded.error);
      } else if (recorded?.ok === true && run.recording && !this.#recordingError) {
        try {
          if (Array.isArray(recorded.value) && isCheckpointTarget(run.recording)) {
            await run.recording.writeSegments(recorded.value, checkpoint?.complete ?? true);
          } else if (recorded.value instanceof Blob) {
            await run.recording.write(recorded.value);
          }
        } catch (error) {
          const failure = new SpeechIOError({ kind: "audioEngine", message: `Could not save the recording: ${describeError(error)}` });
          this.#unavailable(failure);
          run.failure ??= failure;
        }
      }
    } catch (error) {
      run.failure ??= error instanceof SpeechIOError ? error : new SpeechIOError({ kind: "audioEngine", message: describeError(error) });
    } finally {
      if (!released) release({ stream: run.stream, context: run.context });
      if (this.#running === run) this.#running = undefined;
      this.#setStatus({ mode: "inactive" });
      if (run.failure) run.events.finish(run.failure);
      else {
        run.events.yield({ kind: "ended", at: end });
        run.events.finish();
      }
    }
  }

  #unavailable(error: unknown): void {
    if (this.#recordingError) return;
    this.#recordingError = error instanceof SpeechIOError ? error : new SpeechIOError({ kind: "audioEngine", message: describeError(error) });
    this.#setStatus({ mode: "recognitionOnly", recordingError: this.#recordingError.message });
    try { this.#onRecordingUnavailable?.(this.#recordingError); } catch { /* UI observers must not interrupt capture cleanup. */ }
  }

  #discardRecording(run: Running): void {
    if (!run.recorder) return;
    const recorder = run.recorder;
    run.recorder = undefined;
    recorder.cancel();
    if (recorder instanceof CheckpointRecorder) run.discardedCheckpoint = recorder;
  }

  #dropMutedRecording(run: Running): void {
    const hadRecorder = run.recorder !== undefined;
    this.#discardRecording(run);
    // Safari's recogniser owns a separate microphone session. Release our competing capture.
    // A track-input recogniser, however, still needs the track.
    if (!this.#platform.supportsAudioTrack) {
      run.track.onmute = null;
      run.track.onended = null;
      for (const track of run.stream.getTracks()) track.stop();
      void run.context.close().catch(() => {});
    }
    if (hadRecorder) this.#unavailable(new SpeechIOError({ kind: "audioEngine", message: "Recording unavailable: microphone capture was muted." }));
  }

  async #startListening(request: RecognitionRequest, stream: MediaStreamLike, acquired: Acquired, recognizer: ReadyRecognizer): Promise<AsyncStream<TranscriptEvent>> {
    const platform = this.#platform;
    this.#checkStartup(acquired);
    const track = stream.getAudioTracks()[0];
    if (!track) throw new SpeechIOError({ kind: "audioEngine", message: "No microphone is available." });
    if (!platform.makeAudioContext) throw new SpeechIOError({ kind: "audioEngine", message: "This browser has no Web Audio." });

    let context: AudioContextLike;
    let analyser: AnalyserNodeLike;
    try {
      context = platform.makeAudioContext();
      acquired.context = context;
      // Not awaited: a context the browser keeps suspended only stills the meter, and resume() can stay pending.
      context.resume().catch(() => {});
      analyser = context.createAnalyser();
      context.createMediaStreamSource(stream).connect(analyser);
    } catch (error) {
      throw new SpeechIOError({ kind: "audioEngine", message: `Could not start the microphone: ${describeError(error)}` });
    }

    const events = new AsyncStream<TranscriptEvent>();
    const continuation = events.continuation;
    const start = platform.now();
    const clock = (): number => platform.now() - start;
    const processor = new CaptureProcessor(analyser, clock, (event) => {
      continuation.yield(event);
      if (event.kind === "audioLevel") transcription.observeAudio(event.level);
    }, () => context.state === "running" && track.readyState === "live" && !track.muted);
    acquired.processor = processor;
    let recorder: TakeRecorder | CheckpointRecorder | undefined;
    const reportRecordingFailure = (error: unknown) => {
      if (this.#starting === acquired || (this.#running && this.#running.transcription === acquired.transcription)) {
        if (this.#running && !this.#stopPromise) this.#discardRecording(this.#running);
        this.#unavailable(error);
      }
    };
    if (request.recording) {
      try {
        recorder = isCheckpointTarget(request.recording)
          ? new CheckpointRecorder(stream, platform, request.recording, reportRecordingFailure, error => {
            if (this.#starting === acquired || (this.#running && this.#running.transcription === acquired.transcription)) {
              this.#setStatus({ checkpointError: `Recording recovery checkpoint failed: ${describeError(error)}` });
            }
          })
          : new TakeRecorder(stream, platform, reportRecordingFailure);
      }
      catch (error) { reportRecordingFailure(error); }
    }
    if (recorder) acquired.recorder = recorder;
    this.#checkStartup(acquired);
    const transcription = new Transcription({
      request,
      recognizer,
      platform,
      // One capture feeds the meter, the recording and the recogniser where the browser accepts a track; otherwise
      // the recogniser opens the microphone itself.
      track: platform.supportsAudioTrack ? track : undefined,
      clock,
      emit: (event) => continuation.yield(event),
      interrupted: (message) => this.#setStatus({ interruption: message, interruptions: this.#captureStatus.interruptions + 1 }),
      fail: (error) => { run.failure ??= error; void this.stop(); },
    });
    acquired.transcription = transcription;
    const wakeLock = new ScreenWakeLock(platform.wakeLock, status => {
      if (this.#running === run) this.#setStatus({ wakeLock: status });
    });
    const run: Running = { stream, track, context, processor, recorder, recording: request.recording, transcription, wakeLock, events: continuation, clock };
    track.onended = () => {
      run.failure ??= new SpeechIOError({ kind: "audioEngine", message: "The microphone was disconnected." });
      void this.stop();
    };
    if (recorder || !platform.supportsAudioTrack) {
      track.onmute = () => this.#dropMutedRecording(run);
    }
    continuation.onTermination = () => { if (this.#running === run) void this.stop(); };
    this.#running = run;
    try {
      const withholdPhrases = !recognizer.processLocally && request.contextualStrings.length > 0;
      transcription.start();
      // start() can synchronously report an error and initiate stop. Retain the privacy
      // diagnostic even then; the mode update or finish will notify observers.
      if (withholdPhrases) this.#captureStatus = { ...this.#captureStatus, contextualPhrasesWithheld: true };
      if (!this.#stopPromise) {
        processor.start();
        this.#setStatus({ mode: run.recorder && !this.#recordingError ? "recognitionAndRecording" : "recognitionOnly" });
        if (!this.#stopPromise) wakeLock.start();
      }
      if (track.muted) track.onmute?.();
    } catch (error) {
      wakeLock.stop();
      if (this.#running === run) this.#running = undefined;
      throw error;
    }
    return events;
  }

  /** Opening the microphone asks for permission. The
   *  system's voice processing is off, so the recogniser hears the raw voice. */
  async #requestMicrophone(): Promise<MediaStreamLike> {
    const getUserMedia = this.#platform.getUserMedia;
    if (!getUserMedia) {
      throw new SpeechIOError({ kind: "audioEngine", message: "The microphone is only available on a secure (https) page." });
    }
    try {
      return await getUserMedia({ audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false } });
    } catch (error) {
      switch (errorName(error)) {
        case "NotAllowedError":
        case "SecurityError":
          throw new SpeechIOError({ kind: "microphonePermissionDenied" });
        case "NotFoundError":
        case "OverconstrainedError":
          throw new SpeechIOError({ kind: "audioEngine", message: "No microphone is available." });
        default:
          throw new SpeechIOError({ kind: "audioEngine", message: `Could not start the microphone: ${describeError(error)}` });
      }
    }
  }
}

function isCheckpointTarget(target: RecordingTarget): target is RecordingTarget & CheckpointRecordingTarget {
  return "checkpoint" in target && typeof target.checkpoint === "function"
    && "finalizePart" in target && typeof target.finalizePart === "function"
    && "writeSegments" in target && typeof target.writeSegments === "function";
}

function release(acquired: Acquired): void {
  acquired.processor?.stop();
  delete acquired.processor;
  acquired.transcription?.cancel();
  delete acquired.transcription;
  acquired.recorder?.cancel();
  delete acquired.recorder;
  for (const track of acquired.stream?.getTracks() ?? []) {
    track.onended = null;
    track.onmute = null;
    track.stop();
  }
  delete acquired.stream;
  acquired.context?.close().catch(() => {});
  delete acquired.context;
}

type Settled<T> = { ok: true; value: T } | { ok: false; error: unknown };

async function settle<T>(promise: Promise<T> | undefined): Promise<Settled<T> | undefined> {
  if (!promise) return undefined;
  try {
    return { ok: true, value: await promise };
  } catch (error) {
    return { ok: false, error };
  }
}

function errorName(error: unknown): string | undefined {
  return typeof error === "object" && error !== null && "name" in error && typeof error.name === "string" ? error.name : undefined;
}

function startupCancelled(): SpeechIOError {
  return new SpeechIOError({ kind: "recognizer", message: "Transcription was cancelled." });
}

/** Settle startup promptly even when the underlying browser operation cannot be cancelled. */
function waitForStartup<T>(pending: Promise<T>, signal: AbortSignal): Promise<T> {
  return new Promise((resolve, reject) => {
    const abort = () => reject(startupCancelled());
    signal.addEventListener("abort", abort, { once: true });
    if (signal.aborted) abort();
    pending.then(resolve, reject).finally(() => signal.removeEventListener("abort", abort)).catch(() => {});
  });
}
