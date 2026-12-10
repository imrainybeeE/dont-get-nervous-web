// A fake browser for SpeechIO tests: SpeechRecognition, getUserMedia, Web Audio, MediaRecorder and audio elements,
// with handles to drive them and to check what was released.
import type {
  AnalyserNodeLike,
  AudioBufferLike,
  AudioBufferSourceNodeLike,
  AudioContextLike,
  AudioElementLike,
  AudioNodeLike,
  MediaRecorderLike,
  MediaStreamLike,
  MediaStreamTrackLike,
  SpeechAvailability,
  SpeechPlatform,
  SpeechRecognitionErrorEventLike,
  SpeechRecognitionEventLike,
  SpeechRecognitionLike,
  SpeechRecognitionOptionsLike,
  SpeechRecognitionPhraseLike,
} from "../../src/SpeechIO/SpeechPlatform.ts";

export interface FakeResult {
  transcript: string;
  isFinal?: boolean;
  confidence?: number;
  speechEndTime?: number;
  speechStartTime?: number;
}

export class FakeTrack implements MediaStreamTrackLike {
  readonly kind = "audio";
  readyState = "live";
  muted = false;
  onmute: (() => void) | null = null;
  onended: (() => void) | null = null;
  stopped = false;
  stop(): void {
    this.stopped = true;
    this.readyState = "ended";
  }
}

export class FakeStream implements MediaStreamLike {
  readonly track = new FakeTrack();
  getAudioTracks(): MediaStreamTrackLike[] {
    return [this.track];
  }
  getTracks(): MediaStreamTrackLike[] {
    return [this.track];
  }
}

export class FakeRecognition implements SpeechRecognitionLike {
  lang = "";
  continuous = false;
  interimResults = false;
  maxAlternatives = 0;
  processLocally = false;
  readonly phrases: SpeechRecognitionPhraseLike[] = [];
  onstart: (() => void) | null = null;
  onresult: ((event: SpeechRecognitionEventLike) => void) | null = null;
  onerror: ((event: SpeechRecognitionErrorEventLike) => void) | null = null;
  onend: (() => void) | null = null;
  started = false;
  startedWith: MediaStreamTrackLike | undefined;
  stopCalls = 0;
  abortCalls = 0;
  /** What the recogniser does when asked to stop: by default it ends right away. */
  onStop: (() => void) | undefined = () => queueMicrotask(() => this.end());

  readonly #browser: FakeBrowser;

  constructor(browser: FakeBrowser) {
    this.#browser = browser;
    browser.recognitions.push(this);
  }

  start(track?: MediaStreamTrackLike): void {
    if (this.#browser.startError) throw this.#browser.startError;
    this.started = true;
    this.startedWith = track;
    this.onstart?.();
  }
  stop(): void {
    this.stopCalls += 1;
    this.onStop?.();
  }
  abort(): void {
    this.abortCalls += 1;
  }

  /** Delivers a result event: the session's whole result list, as browsers do. */
  results(results: FakeResult[], resultIndex = 0): void {
    const list = results.map((r) =>
      Object.assign([{ transcript: r.transcript, confidence: r.confidence ?? 0 }], {
        isFinal: r.isFinal ?? false,
        speechEndTime: r.speechEndTime,
        speechStartTime: r.speechStartTime,
      }),
    );
    this.onresult?.({ resultIndex, results: list });
  }
  error(code: string): void {
    this.onerror?.({ error: code, message: "" });
  }
  end(): void {
    this.onend?.();
  }
}

export class FakeAnalyser implements AnalyserNodeLike {
  fftSize = 0;
  amplitude = 0;
  connect(): unknown {
    return undefined;
  }
  disconnect(): void {}
  getFloatTimeDomainData(array: Float32Array): void {
    for (let i = 0; i < array.length; i += 1) array[i] = i % 2 === 0 ? this.amplitude : -this.amplitude;
  }
}

export class FakeBuffer implements AudioBufferLike {
  readonly sampleRate: number;
  readonly numberOfChannels = 1;
  readonly length: number;
  readonly data: Float32Array;
  constructor(seconds: number, sampleRate: number) {
    this.sampleRate = sampleRate;
    this.length = Math.round(seconds * sampleRate);
    this.data = new Float32Array(this.length).fill(0.25);
  }
  get duration(): number {
    return this.length / this.sampleRate;
  }
  getChannelData(): Float32Array {
    return this.data;
  }
}

/** Blobs whose text is "tone:<seconds>" decode to that much audio; anything else fails to decode. */
async function decodeFake(data: ArrayBuffer, sampleRate: number): Promise<AudioBufferLike> {
  const text = new TextDecoder().decode(data);
  const match = /^tone:([\d.]+)$/.exec(text);
  if (!match?.[1]) throw new Error("EncodingError: unable to decode audio data");
  return new FakeBuffer(Number(match[1]), sampleRate);
}

class FakeNode implements AudioNodeLike {
  connect(): unknown {
    return undefined;
  }
  disconnect(): void {}
}

export class FakeBufferSource extends FakeNode implements AudioBufferSourceNodeLike {
  buffer: AudioBufferLike | null = null;
  onended: (() => void) | null = null;
  started = false;
  stopped = false;
  start(): void {
    this.started = true;
  }
  stop(): void {
    this.stopped = true;
  }
}

export class FakeAudioContext implements AudioContextLike {
  currentTime = 0;
  state = "running";
  closed = false;
  readonly analyser = new FakeAnalyser();
  readonly destinationStream = new FakeStream();
  readonly sources: FakeBufferSource[] = [];
  constructor(browser: FakeBrowser) {
    browser.contexts.push(this);
  }
  resume(): Promise<void> {
    return Promise.resolve();
  }
  close(): Promise<void> {
    this.closed = true;
    return Promise.resolve();
  }
  createMediaStreamSource(): AudioNodeLike {
    return new FakeNode();
  }
  createAnalyser(): AnalyserNodeLike {
    return this.analyser;
  }
  createBufferSource(): AudioBufferSourceNodeLike {
    const source = new FakeBufferSource();
    this.sources.push(source);
    return source;
  }
  createMediaStreamDestination(): AudioNodeLike & { readonly stream: MediaStreamLike } {
    return Object.assign(new FakeNode(), { stream: this.destinationStream });
  }
  decodeAudioData(data: ArrayBuffer): Promise<AudioBufferLike> {
    return decodeFake(data, 48_000);
  }
}

export class FakeMediaRecorder implements MediaRecorderLike {
  state = "inactive";
  readonly mimeType: string;
  ondataavailable: ((event: { readonly data: Blob }) => void) | null = null;
  onstop: (() => void) | null = null;
  onerror: ((event: { readonly error?: unknown }) => void) | null = null;
  constructor(browser: FakeBrowser, options?: { mimeType?: string }) {
    this.mimeType = options?.mimeType ?? "";
    browser.recorders.push(this);
  }
  start(): void {
    this.state = "recording";
  }
  stop(): void {
    if (this.state === "inactive") return;
    this.state = "inactive";
    queueMicrotask(() => {
      this.ondataavailable?.({ data: new Blob(["take audio"], { type: this.mimeType }) });
      this.onstop?.();
    });
  }
  fail(error: string): void {
    this.onerror?.({ error: new Error(error) });
  }
}

export class FakeAudioElement implements AudioElementLike {
  currentTime = 0;
  duration: number;
  onended: (() => void) | null = null;
  onloadedmetadata: (() => void) | null = null;
  onerror: (() => void) | null = null;
  playing = false;
  readonly url: string;
  constructor(url: string, duration: number) {
    this.url = url;
    this.duration = duration;
  }
  play(): Promise<void> {
    this.playing = true;
    return Promise.resolve();
  }
  pause(): void {
    this.playing = false;
  }
}

export interface FakeBrowserOptions {
  /** On-device availability per language; missing languages are "unavailable". */
  onDevice?: Record<string, SpeechAvailability>;
  /** Languages the cloud recogniser has. */
  cloud?: string[];
  /** The recogniser has no static `available`/`install` (an older browser). */
  noAvailabilityAPI?: boolean;
  noRecognizer?: boolean;
  supportsAudioTrack?: boolean;
  recordableTypes?: string[];
  /** The audio element's reported duration. */
  elementDuration?: number;
}

export class FakeBrowser {
  readonly recognitions: FakeRecognition[] = [];
  readonly streams: FakeStream[] = [];
  readonly contexts: FakeAudioContext[] = [];
  readonly recorders: FakeMediaRecorder[] = [];
  readonly elements: FakeAudioElement[] = [];
  readonly installs: SpeechRecognitionOptionsLike[] = [];
  readonly availabilityQueries: SpeechRecognitionOptionsLike[] = [];
  readonly revoked: string[] = [];
  now = 0;
  microphoneError: Error | undefined;
  startError: Error | undefined;
  installResult = true;
  readonly onDevice: Record<string, SpeechAvailability>;
  readonly platform: SpeechPlatform;

  constructor(options: FakeBrowserOptions = {}) {
    this.onDevice = { ...(options.onDevice ?? { "en-GB": "available" }) };
    const cloud = options.cloud ?? ["en-GB"];
    const browser = this;
    const Recognition = class extends FakeRecognition {
      constructor() {
        super(browser);
      }
    };
    const statics = {
      available: async (o: SpeechRecognitionOptionsLike): Promise<SpeechAvailability> => {
        browser.availabilityQueries.push(o);
        const lang = o.langs[0] ?? "";
        if (o.processLocally) return browser.onDevice[lang] ?? "unavailable";
        return cloud.includes(lang) || browser.onDevice[lang] === "available" ? "available" : "unavailable";
      },
      install: async (o: SpeechRecognitionOptionsLike): Promise<boolean> => {
        browser.installs.push(o);
        const lang = o.langs[0] ?? "";
        if (!browser.installResult || (browser.onDevice[lang] ?? "unavailable") === "unavailable") return false;
        browser.onDevice[lang] = "available";
        return true;
      },
    };
    const recordable = options.recordableTypes ?? ["audio/mp4;codecs=mp4a.40.2", "audio/webm"];
    const Recorder = class extends FakeMediaRecorder {
      constructor(_stream: MediaStreamLike, recorderOptions?: { mimeType?: string }) {
        super(browser, recorderOptions);
      }
      static isTypeSupported(type: string): boolean {
        return recordable.includes(type);
      }
    };
    this.platform = {
      recognition: options.noRecognizer ? undefined : options.noAvailabilityAPI ? Recognition : Object.assign(Recognition, statics),
      makePhrase: (text) => ({ phrase: text }),
      supportsAudioTrack: options.supportsAudioTrack ?? true,
      getUserMedia: async () => {
        if (browser.microphoneError) throw browser.microphoneError;
        const stream = new FakeStream();
        browser.streams.push(stream);
        return stream;
      },
      makeAudioContext: () => new FakeAudioContext(browser),
      makeAudioDecoder: (sampleRate) => ({ decodeAudioData: (data) => decodeFake(data, sampleRate) }),
      MediaRecorder: Recorder,
      makeAudioElement: (url) => {
        const element = new FakeAudioElement(url, options.elementDuration ?? 2);
        browser.elements.push(element);
        queueMicrotask(() => element.onloadedmetadata?.());
        return element;
      },
      createObjectURL: () => `blob:fake/${browser.elements.length}`,
      revokeObjectURL: (url) => browser.revoked.push(url),
      now: () => browser.now,
    };
  }

  get recognition(): FakeRecognition {
    const last = this.recognitions.at(-1);
    if (!last) throw new Error("No recognition was created.");
    return last;
  }
}

export function namedError(name: string): Error {
  const error = new Error(name);
  error.name = name;
  return error;
}
