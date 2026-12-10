// The browser APIs SpeechIO uses, behind one interface so tests run in Node with fakes. Each type lists only the
// members SpeechIO touches; the real browser objects satisfy them. `browserSpeechPlatform()` reads the globals.

/** `SpeechRecognitionAvailabilityStatus` from the Web Speech API. */
import type { ScreenWakeLockPlatform } from "./ScreenWakeLock.ts";

export type SpeechAvailability = "unavailable" | "downloadable" | "downloading" | "available";

/** `SpeechRecognitionOptions`. */
export interface SpeechRecognitionOptionsLike {
  langs: string[];
  processLocally?: boolean;
}

export interface SpeechRecognitionAlternativeLike {
  readonly transcript: string;
  readonly confidence: number;
}

export interface SpeechRecognitionResultLike {
  readonly length: number;
  readonly [index: number]: SpeechRecognitionAlternativeLike | undefined;
  readonly isFinal: boolean;
  /** Seconds on the session's audio timeline. Newer in the spec than the rest; missing in older browsers. */
  readonly speechEndTime?: number;
  readonly speechStartTime?: number;
}

export interface SpeechRecognitionResultListLike {
  readonly length: number;
  readonly [index: number]: SpeechRecognitionResultLike | undefined;
}

export interface SpeechRecognitionEventLike {
  readonly resultIndex: number;
  readonly results: SpeechRecognitionResultListLike;
}

export interface SpeechRecognitionErrorEventLike {
  /** A `SpeechRecognitionErrorCode`. */
  readonly error: string;
  readonly message?: string;
}

/** A `SpeechRecognitionPhrase`. */
export interface SpeechRecognitionPhraseLike {
  readonly phrase: string;
}

export interface SpeechRecognitionLike {
  lang: string;
  continuous: boolean;
  interimResults: boolean;
  maxAlternatives: number;
  /** Missing where the browser predates on-device recognition. */
  processLocally?: boolean;
  /** An ObservableArray; missing where the browser has no contextual biasing. */
  readonly phrases?: { push(...phrases: SpeechRecognitionPhraseLike[]): number; length: number };
  onstart: (() => void) | null;
  onresult: ((event: SpeechRecognitionEventLike) => void) | null;
  onerror: ((event: SpeechRecognitionErrorEventLike) => void) | null;
  onend: (() => void) | null;
  start(audioTrack?: MediaStreamTrackLike): void;
  stop(): void;
  abort(): void;
}

export interface SpeechRecognitionClass {
  new (): SpeechRecognitionLike;
  /** Missing where the browser predates on-device recognition. */
  available?(options: SpeechRecognitionOptionsLike): Promise<SpeechAvailability>;
  install?(options: SpeechRecognitionOptionsLike): Promise<boolean>;
}

export interface MediaStreamTrackLike {
  readonly kind: string;
  readonly readyState: string;
  readonly muted: boolean;
  onmute: (() => void) | null;
  onended: (() => void) | null;
  stop(): void;
}

export interface MediaStreamLike {
  getAudioTracks(): MediaStreamTrackLike[];
  getTracks(): MediaStreamTrackLike[];
}

export interface AudioNodeLike {
  connect(destination: AudioNodeLike): unknown;
  disconnect(): void;
}

export interface AnalyserNodeLike extends AudioNodeLike {
  fftSize: number;
  getFloatTimeDomainData(array: Float32Array): void;
}

export interface AudioBufferLike {
  readonly duration: number;
  readonly length: number;
  readonly sampleRate: number;
  readonly numberOfChannels: number;
  getChannelData(channel: number): Float32Array;
}

export interface AudioBufferSourceNodeLike extends AudioNodeLike {
  buffer: AudioBufferLike | null;
  onended: (() => void) | null;
  start(): void;
  stop(): void;
}

export interface AudioContextLike {
  readonly currentTime: number;
  readonly state: string;
  resume(): Promise<void>;
  close(): Promise<void>;
  createMediaStreamSource(stream: MediaStreamLike): AudioNodeLike;
  createAnalyser(): AnalyserNodeLike;
  createBufferSource(): AudioBufferSourceNodeLike;
  createMediaStreamDestination(): AudioNodeLike & { readonly stream: MediaStreamLike };
  decodeAudioData(data: ArrayBuffer): Promise<AudioBufferLike>;
}

/** Decodes compressed audio, resampled to the decoder's rate (an OfflineAudioContext in the browser). */
export interface AudioDecoderLike {
  decodeAudioData(data: ArrayBuffer): Promise<AudioBufferLike>;
}

export interface MediaRecorderLike {
  readonly state: string;
  readonly mimeType: string;
  ondataavailable: ((event: { readonly data: Blob }) => void) | null;
  onstop: (() => void) | null;
  onerror: ((event: { readonly error?: unknown }) => void) | null;
  start(timeslice?: number): void;
  stop(): void;
}

export interface MediaRecorderClass {
  new (stream: MediaStreamLike, options?: { mimeType?: string; audioBitsPerSecond?: number }): MediaRecorderLike;
  isTypeSupported(mimeType: string): boolean;
}

export interface AudioElementLike {
  currentTime: number;
  readonly duration: number;
  onended: (() => void) | null;
  onloadedmetadata: (() => void) | null;
  onerror: (() => void) | null;
  play(): Promise<void>;
  pause(): void;
}

export interface SpeechPlatform {
  readonly wakeLock?: ScreenWakeLockPlatform;
  /** `SpeechRecognition` (or `webkitSpeechRecognition`); undefined where the browser has no recogniser. */
  readonly recognition: SpeechRecognitionClass | undefined;
  /** `new SpeechRecognitionPhrase(text)`; undefined where the browser has no contextual biasing. */
  readonly makePhrase: ((text: string) => SpeechRecognitionPhraseLike) | undefined;
  /** Whether `recognition.start(track)` listens to the track. Browsers that predate it ignore the argument and listen
   *  to the microphone instead, so this cannot be found by calling it. */
  readonly supportsAudioTrack: boolean;
  /** `navigator.mediaDevices.getUserMedia`; undefined outside a secure context. */
  readonly getUserMedia: ((constraints: { audio: Record<string, boolean> }) => Promise<MediaStreamLike>) | undefined;
  readonly makeAudioContext: (() => AudioContextLike) | undefined;
  readonly makeAudioDecoder: ((sampleRate: number) => AudioDecoderLike) | undefined;
  readonly MediaRecorder: MediaRecorderClass | undefined;
  readonly makeAudioElement: (url: string) => AudioElementLike;
  readonly createObjectURL: (blob: Blob) => string;
  readonly revokeObjectURL: (url: string) => void;
  /** Seconds on a monotonic clock. */
  readonly now: () => number;
}

interface BrowserGlobals {
  SpeechRecognition?: SpeechRecognitionClass;
  webkitSpeechRecognition?: SpeechRecognitionClass;
  SpeechRecognitionPhrase?: new (phrase: string) => SpeechRecognitionPhraseLike;
  navigator?: { userAgent?: string; mediaDevices?: { getUserMedia(constraints: { audio: Record<string, boolean> }): Promise<MediaStreamLike> } };
  AudioContext?: new () => AudioContextLike;
  webkitAudioContext?: new () => AudioContextLike;
  OfflineAudioContext?: new (channels: number, length: number, sampleRate: number) => AudioDecoderLike;
  MediaRecorder?: MediaRecorderClass;
  Audio?: new (url: string) => AudioElementLike;
}

/** The real browser APIs. */
export function browserSpeechPlatform(): SpeechPlatform {
  const g = globalThis as unknown as BrowserGlobals;
  const recognition = g.SpeechRecognition ?? g.webkitSpeechRecognition;
  const Phrase = g.SpeechRecognitionPhrase;
  const mediaDevices = g.navigator?.mediaDevices;
  const AudioContextClass = g.AudioContext ?? g.webkitAudioContext;
  const Offline = g.OfflineAudioContext;
  const Audio = g.Audio;
  const wakeLock = globalThis.navigator?.wakeLock;
  const document = globalThis.document;
  return {
    wakeLock: wakeLock && document ? {
      visible: () => document.visibilityState === "visible",
      subscribe: listener => {
        document.addEventListener("visibilitychange", listener);
        return () => document.removeEventListener("visibilitychange", listener);
      },
      request: () => wakeLock.request("screen"),
    } : undefined,
    recognition,
    makePhrase: Phrase ? (text) => new Phrase(text) : undefined,
    // No safe feature probe exists: old implementations ignore the track and open the microphone.
    // Allow only the documented desktop Chromium implementation (Chrome/Edge 135+, MDN browser-compat-data).
    // Unknown browsers can use live recognition, but file recognition fails closed.
    supportsAudioTrack: !!recognition && supportsTrackInput(g.navigator?.userAgent ?? ""),
    getUserMedia: mediaDevices ? (constraints) => mediaDevices.getUserMedia(constraints) : undefined,
    makeAudioContext: AudioContextClass ? () => new AudioContextClass() : undefined,
    // OfflineAudioContext needs a length of at least 1 frame; decoding does not render, so 1 is enough.
    makeAudioDecoder: Offline ? (sampleRate) => new Offline(1, 1, sampleRate) : undefined,
    MediaRecorder: g.MediaRecorder,
    makeAudioElement: (url) => {
      if (!Audio) throw new Error("This browser cannot play audio.");
      return new Audio(url);
    },
    createObjectURL: (blob) => URL.createObjectURL(blob),
    revokeObjectURL: (url) => URL.revokeObjectURL(url),
    now: () => performance.now() / 1000,
  };
}

function supportsTrackInput(ua: string): boolean {
  if (/Android|iPhone|iPad|iPod|Mobile|OPR\//i.test(ua)) return false;
  const version = /(?:Chrome|Edg)\/(\d+)/.exec(ua)?.[1];
  return version !== undefined && Number(version) >= 135;
}
