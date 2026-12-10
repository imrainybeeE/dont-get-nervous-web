import { Observable } from "../Support/Observable.ts";
import { undecodableRecording } from "./SpeechIOError.ts";
import { type AudioElementLike, browserSpeechPlatform, type SpeechPlatform } from "./SpeechPlatform.ts";
import { TakeAudio } from "./TakeAudio.ts";

/** Plays back a recorded take, for "tap a word to hear yourself say it".
 *  An audio element loads asynchronously, so call `load` first. Call `close` when done to free the audio. */
export class TakePlayer extends Observable {
  #isPlaying = false;
  readonly #audio: AudioElementLike;
  readonly #duration: number;
  readonly #url: string;
  readonly #platform: SpeechPlatform;
  #stopTimer: ReturnType<typeof setInterval> | undefined;
  #plays = 0;

  static async load(audio: Blob, platform: SpeechPlatform = browserSpeechPlatform()): Promise<TakePlayer> {
    const url = platform.createObjectURL(audio);
    try {
      const element = platform.makeAudioElement(url);
      await new Promise<void>((resolve, reject) => {
        element.onloadedmetadata = () => resolve();
        element.onerror = () => reject(undecodableRecording());
      });
      element.onloadedmetadata = null;
      element.onerror = null;
      // MediaRecorder's WebM files report an infinite duration until played through; decoding gives the real one.
      const duration = Number.isFinite(element.duration) ? element.duration : await TakeAudio.duration(audio, platform);
      return new TakePlayer(element, duration, url, platform);
    } catch (error) {
      platform.revokeObjectURL(url);
      throw error;
    }
  }

  private constructor(audio: AudioElementLike, duration: number, url: string, platform: SpeechPlatform) {
    super();
    this.#audio = audio;
    this.#duration = duration;
    this.#url = url;
    this.#platform = platform;
    audio.onended = () => this.#didFinish();
  }

  get isPlaying(): boolean {
    return this.#isPlaying;
  }

  /** Read from the player on demand; not observed, so poll it while playing if the UI needs a moving position. */
  get currentTime(): number {
    return this.#audio.currentTime;
  }

  get duration(): number {
    return this.#duration;
  }

  /** Plays from `time`; with `end`, pauses there (one word or sentence). */
  play(from: number, until?: number): void {
    clearInterval(this.#stopTimer);
    this.#audio.currentTime = Math.min(Math.max(0, from), this.#duration);
    // The browser refuses playback it does not allow (no user gesture yet); the player then shows as paused.
    const attempt = ++this.#plays;
    this.#setPlaying(true);
    this.#audio.play().then(() => {
      if (attempt !== this.#plays || !this.#isPlaying || until === undefined || !(until > from)) return;
      const end = Math.min(until, this.#duration);
      const check = () => {
        if (attempt === this.#plays && this.#audio.currentTime >= end) this.pause();
      };
      this.#stopTimer = setInterval(check, 25);
      check();
    }, () => {
      if (attempt === this.#plays) this.#didFinish();
    });
  }

  pause(): void {
    this.#plays++;
    clearInterval(this.#stopTimer);
    this.#audio.pause();
    this.#setPlaying(false);
  }

  /** Stops playback and frees the audio. */
  close(): void {
    this.pause();
    this.#audio.onended = null;
    this.#platform.revokeObjectURL(this.#url);
  }

  #didFinish(): void {
    this.#plays++;
    clearInterval(this.#stopTimer);
    this.#setPlaying(false);
  }

  #setPlaying(value: boolean): void {
    if (this.#isPlaying === value) return;
    this.#isPlaying = value;
    this.changed();
  }
}
