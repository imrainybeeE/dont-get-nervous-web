import type { RecognitionRequest, SpeechSource, TranscriptEvent } from "../ScriptTracking/index.ts";
import { AsyncStream, type Continuation } from "../Support/AsyncStream.ts";
import type { SpeechSourceOptions } from "./LiveSpeechSource.ts";
import { describeError, SpeechIOError, undecodableRecording } from "./SpeechIOError.ts";
import { readyRecognizer } from "./SpeechModels.ts";
import { type AudioBufferSourceNodeLike, type AudioContextLike, type AudioNodeLike, type MediaStreamLike, browserSpeechPlatform, type SpeechPlatform } from "./SpeechPlatform.ts";
import { Transcription } from "./Transcription.ts";

interface Run {
  controller: AbortController;
  context?: AudioContextLike;
  source?: AudioBufferSourceNodeLike;
  destination?: AudioNodeLike & { readonly stream: MediaStreamLike };
  transcription?: Transcription;
  events?: Continuation<TranscriptEvent>;
  released?: boolean;
  finishing?: boolean;
  failure?: SpeechIOError;
}

/** Plays a file silently into a browser recogniser. A run owns every resource, including during startup. */
export class FileSpeechSource implements SpeechSource {
  readonly #audio: Blob;
  readonly #allowCloud: boolean;
  readonly #platform: SpeechPlatform;
  #run: Run | undefined;

  constructor(audio: Blob, options: SpeechSourceOptions = {}) {
    this.#audio = audio;
    this.#allowCloud = options.allowCloud ?? false;
    this.#platform = options.platform ?? browserSpeechPlatform();
  }

  async start(request: RecognitionRequest): Promise<AsyncStream<TranscriptEvent>> {
    if (this.#run) throw new SpeechIOError({ kind: "audioEngine", message: "Already transcribing a file." });
    const run: Run = { controller: new AbortController() };
    this.#run = run;
    const platform = this.#platform;
    try {
      const recognizer = await cancellable(readyRecognizer(request, this.#allowCloud, platform), run.controller.signal);
      if (run.controller.signal.aborted) throw cancelled();
      if (!platform.supportsAudioTrack || !platform.makeAudioContext) {
        throw new SpeechIOError({ kind: "unsupported", message: "This browser can transcribe the microphone but not an audio file." });
      }
      const context = run.context = platform.makeAudioContext();
      const buffer = await cancellable(decode(context, this.#audio), run.controller.signal);
      if (run.controller.signal.aborted) throw cancelled();
      await activate(context, run.controller.signal);
      if (run.controller.signal.aborted) throw cancelled();
      const source = run.source = context.createBufferSource();
      source.buffer = buffer;
      const destination = run.destination = context.createMediaStreamDestination();
      source.connect(destination);
      const track = destination.stream.getAudioTracks()[0];
      if (!track) throw new SpeechIOError({ kind: "audioEngine", message: "Could not play the recording." });
      const events = new AsyncStream<TranscriptEvent>();
      const continuation = run.events = events.continuation;
      let started = context.currentTime;
      const clock = (): number => Math.max(0, Math.min(buffer.duration, context.currentTime - started));
      const transcription = run.transcription = new Transcription({
        request, recognizer, platform, track, clock, continuousFile: true,
        ready: () => {
          started = context.currentTime;
          try { source.start(); }
          catch (error) { this.#end(run, new SpeechIOError({ kind: "audioEngine", message: `Could not play the recording: ${describeError(error)}` })); }
        },
        emit: (event) => continuation.yield(event),
        fail: (error) => {
          run.failure = error;
          if (!run.finishing) this.#end(run, error);
        },
      });
      source.onended = () => void this.#finish(run, buffer.duration);
      continuation.onTermination = () => { if (this.#run === run) this.#end(run, cancelled()); };
      transcription.start();
      return events;
    } catch (error) {
      this.#end(run);
      throw error;
    }
  }

  async stop(): Promise<void> {
    const run = this.#run;
    if (run) this.#end(run, cancelled());
  }

  async #finish(run: Run, end: number): Promise<void> {
    if (this.#run !== run || run.finishing) return;
    run.finishing = true;
    await run.transcription?.stop(end);
    if (this.#run !== run) return;
    if (!run.failure) run.events?.yield({ kind: "ended", at: end });
    this.#end(run, run.failure);
  }

  #end(run: Run, error?: unknown): void {
    if (run.released) return;
    run.released = true;
    if (this.#run === run) this.#run = undefined;
    run.controller.abort();
    if (run.source) {
      run.source.onended = null;
      try { run.source.stop(); } catch { /* never started or already ended */ }
      run.source.disconnect();
    }
    run.transcription?.cancel();
    for (const track of run.destination?.stream.getTracks() ?? []) track.stop();
    run.destination?.disconnect();
    void run.context?.close().catch(() => {});
    run.events?.finish(error);
  }
}

function cancelled(): SpeechIOError {
  return new SpeechIOError({ kind: "recognizer", message: "Transcription was cancelled." });
}

function cancellable<T>(promise: Promise<T>, signal: AbortSignal): Promise<T> {
  return new Promise((resolve, reject) => {
    const abort = () => reject(cancelled());
    signal.addEventListener("abort", abort, { once: true });
    if (signal.aborted) abort();
    promise.then(resolve, reject).finally(() => signal.removeEventListener("abort", abort)).catch(() => {});
  });
}

async function activate(context: AudioContextLike, signal: AbortSignal): Promise<void> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    await cancellable(Promise.race([
      context.resume(),
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error("Audio activation timed out; try again from a user gesture.")), 3000);
      }),
    ]), signal);
  } catch (error) {
    if (signal.aborted) throw cancelled();
    throw new SpeechIOError({ kind: "audioEngine", message: `Could not activate file audio: ${describeError(error)}` });
  } finally { clearTimeout(timer); }
}

async function decode(context: AudioContextLike, audio: Blob) {
  try {
    return await context.decodeAudioData(await audio.arrayBuffer());
  } catch (error) {
    throw undecodableRecording(error);
  }
}
