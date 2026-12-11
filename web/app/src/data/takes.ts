import { useMemo, useSyncExternalStore } from "react";
import { TakeDetail } from "../../../src/RehearsalAnalysis/index.ts";
import { ScriptDocument } from "../../../src/ScriptModel/index.ts";
import { TakePlayer, type SpeechPlatform } from "../../../src/SpeechIO/index.ts";
import { StorageError, type StoredTake } from "../../../src/Storage/index.ts";
import type { Backend } from "../backend/Backend.ts";
import { useBackend } from "../backend/BackendContext.tsx";
import { messageForError, type StudentMessage } from "./messages.ts";
import { buildReport, buildTrends, type ReportEvidence, type TrendEvidence } from "./report.ts";

export type { StoredTake };
type Listener = () => void;

/** Integration contract for the Backend owner. A library is a fixed repository
 * pair, selected by the session's origin, never by the mutable demo-mode switch.
 * Its database identity is the durable provenance; no per-take UI label cache.
 * The demo script repository holds local rehearsal snapshots and mastery, not
 * the current document. History reads the real document without modifying it. */
export interface TakeLibrary {
  readonly demo: boolean;
  readonly scripts: Backend["scripts"];
  readonly takes: Backend["takes"];
}
type LibraryBackend = Backend & { takeLibrary?: (demo: boolean) => TakeLibrary | undefined };
type SelectedLibrary = Omit<TakeLibrary, "demo"> & { readonly demo: boolean | undefined };

function selectLibrary(backend: LibraryBackend, demo: boolean): SelectedLibrary | undefined {
  const library = backend.takeLibrary?.(demo);
  if (library) {
    const db = library.takes.database;
    if (library.demo !== demo || library.scripts.database !== db) return undefined;
    // A second connection to the real database is not an isolated demo library.
    const real = backend.database;
    if (demo && (db === real || db.db.name === real.db.name)) return undefined;
    if (!demo && db !== real) return undefined;
    return { demo: library.demo, scripts: library.scripts, takes: library.takes };
  }
  // Old releases have no durable provenance. Do not label their rows "real"
  // or pretend that a shared repository can serve demo history.
  if (!backend.takeLibrary && !demo) return { scripts: backend.scripts, takes: backend.takes, demo: undefined };
  return undefined;
}

const unavailableLibrary: StudentMessage = {
  text: "This take library isn't available.",
  fix: "Return to your work and try again.", action: "retry",
};

export type TakeRow = StoredTake & { readonly demo: boolean | undefined };
/** How much of the script a take must reach to count as a full run. */
const fullRun = 0.9;
/** Where a run that stopped short of a full run stopped, 0–1. A drill covers only its part, so it never "stops". */
export function stoppedAt(row: StoredTake, reached: number | undefined): number | undefined {
  return row.mode.kind === "drill" || reached === undefined || reached >= fullRun ? undefined : reached;
}
export interface OpenedTake {
  readonly row: TakeRow;
  readonly detail: TakeDetail;
  readonly evidence: ReportEvidence;
  /** Fixed origin, including when the current demo-mode switch changes. */
  readonly demo: boolean;
}
export interface TakesSnapshot {
  readonly rows: readonly TakeRow[];
  /** Each take's number, oldest first. Deleted takes keep their numbers, so deleting Take 1 never makes Take 2 "Take 1". */
  readonly numbers: ReadonlyMap<string, number>;
  /** How much of the script each take reached, 0–1. */
  readonly reached: ReadonlyMap<string, number>;
  readonly trends: TrendEvidence | undefined;
  readonly loading: boolean;
  readonly busyTakeID: string | undefined;
  readonly undoTakeID: string | undefined;
  readonly message: StudentMessage | undefined;
}

// The report and the Takes sheet each keep a controller for the same speech; a take deleted or restored through one
// must change what the other shows.
const takeWrites = new Map<TakesController, (scriptID: string) => void>();

export class TakesController {
  readonly #listeners = new Set<Listener>();
  #state: TakesSnapshot = { rows: [], numbers: new Map(), reached: new Map(), trends: undefined, loading: true, busyTakeID: undefined, undoTakeID: undefined, message: undefined };
  #unsubscribe?: () => void;
  #generation = 0;
  #mutation?: Promise<void>;

  readonly backend: LibraryBackend;
  readonly scriptID: string;
  readonly demo: boolean;
  readonly #library: SelectedLibrary | undefined;
  constructor(backend: LibraryBackend, scriptID: string, demo = false) {
    this.backend = backend;
    this.scriptID = scriptID;
    this.demo = demo;
    this.#library = selectLibrary(backend, demo);
  }

  #row(take: StoredTake): TakeRow {
    return { ...take, demo: this.#library?.demo };
  }

  getSnapshot = (): TakesSnapshot => this.#state;
  #publish(fields: Partial<TakesSnapshot>): void {
    this.#state = { ...this.#state, ...fields };
    for (const listener of [...this.#listeners]) listener();
  }

  subscribe = (listener: Listener): (() => void) => {
    this.#listeners.add(listener);
    if (!this.#unsubscribe) {
      const refresh = () => { void this.refresh(); };
      const offBackend = this.backend.subscribe(refresh);
      const offDocuments = this.#library && this.backend.scripts.database.subscribeDocuments(refresh);
      // TakeRepository has no cross-tab change stream. Refresh when this window
      // regains focus, as well as after backend saves/sync or document edits.
      globalThis.window?.addEventListener("focus", refresh);
      takeWrites.set(this, scriptID => { if (scriptID === this.scriptID) refresh(); });
      this.#unsubscribe = () => {
        offBackend();
        offDocuments?.();
        globalThis.window?.removeEventListener("focus", refresh);
        takeWrites.delete(this);
      };
      void this.refresh();
    }
    return () => {
      this.#listeners.delete(listener);
      queueMicrotask(() => {
        if (this.#listeners.size) return;
        this.#unsubscribe?.();
        this.#unsubscribe = undefined;
        this.#generation++;
      });
    };
  };

  refresh = async (): Promise<void> => {
    const generation = ++this.#generation;
    const active = () => generation === this.#generation && !this.backend.deviceRemoved;
    if (this.backend.deviceRemoved) {
      this.#publish({ rows: [], numbers: new Map(), reached: new Map(), trends: undefined, undoTakeID: undefined, loading: false, message: undefined });
      return;
    }
    const library = this.#library;
    if (!library) {
      this.#publish({ rows: [], numbers: new Map(), reached: new Map(), trends: undefined, loading: false, message: unavailableLibrary });
      return;
    }
    try {
      const [stored, rows, deleted, details] = await Promise.all([
        this.backend.scripts.script(this.scriptID),
        library.takes.takes(this.scriptID),
        library.takes.deletedTakes(this.scriptID),
        library.takes.recentDetails(this.scriptID, Number.MAX_SAFE_INTEGER),
      ]);
      if (!active()) return;
      if (!stored || stored.deletedAt) throw StorageError.notFound();
      const labelled = rows.map(row => this.#row(row));
      const eligible = new Set(labelled.map(row => row.id));
      // The trend is of full runs, as it says: a take stopped early would read as words forgotten.
      const trends = labelled.length ? buildTrends(details.filter(pair => eligible.has(pair.detail.id) && pair.report.reached >= fullRun).map(pair => pair.detail),
        new ScriptDocument(stored.script), this.scriptID) : undefined;
      const numbers = new Map([...rows, ...deleted].sort((a, b) => a.startedAt.getTime() - b.startedAt.getTime()).map((take, index) => [take.id, index + 1]));
      const reached = new Map(details.map(pair => [pair.detail.id, pair.report.reached]));
      this.#publish({ rows: labelled, numbers, reached, trends, loading: false, message: undefined });
    } catch (error) {
      if (active()) this.#publish({ rows: [], numbers: new Map(), reached: new Map(), trends: undefined, loading: false, message: messageForError(error) });
    }
  };

  open = async (takeID: string): Promise<OpenedTake | undefined> => {
    const library = this.#library;
    if (!library) { this.#publish({ message: unavailableLibrary }); return undefined; }
    try {
      if (this.backend.deviceRemoved || this.#state.busyTakeID === takeID) return undefined;
      const [stored, pair, rows] = await Promise.all([
        this.backend.scripts.script(this.scriptID), library.takes.detailAndReport(takeID),
        library.takes.takes(this.scriptID),
      ]);
      const row = rows.find(item => item.id === takeID);
      if (this.backend.deviceRemoved || this.#state.busyTakeID === takeID) return undefined;
      if (!stored || stored.deletedAt || !pair || !row || pair.detail.scriptID !== this.scriptID) throw StorageError.notFound();
      const labelled = this.#row(row);
      const document = new ScriptDocument(stored.script);
      const evidence = buildReport(pair.detail, document, { demo: labelled.demo, savedReport: pair.report });
      const detail = evidence.matchesScript ? TakeDetail.aligned(pair.detail, document) : pair.detail;
      return { row: labelled, detail, evidence, demo: this.demo };
    } catch (error) {
      if (!this.backend.deviceRemoved) this.#publish({ message: messageForError(error) });
      return undefined;
    }
  };

  #change(takeID: string, restore: boolean): Promise<void> {
    if (this.#mutation) return this.#mutation;
    if (this.backend.deviceRemoved) return Promise.resolve();
    const library = this.#library;
    if (!library) { this.#publish({ message: unavailableLibrary }); return Promise.resolve(); }
    const task = Promise.resolve().then(async () => {
      try {
        const rows = restore ? await library.takes.deletedTakes(this.scriptID) : await library.takes.takes(this.scriptID);
        if (!rows.some(row => row.id === takeID) || this.backend.deviceRemoved) throw StorageError.notFound();
        if (restore) await library.takes.restore(takeID);
        else await library.takes.delete(takeID);
        if (!this.backend.deviceRemoved) {
          this.#publish({ undoTakeID: restore ? undefined : takeID });
          for (const [controller, changed] of [...takeWrites]) if (controller !== this) changed(this.scriptID);
          await this.refresh();
        }
      } catch (error) {
        if (!this.backend.deviceRemoved) this.#publish({ message: messageForError(error) });
      } finally {
        this.#mutation = undefined;
        this.#publish({ busyTakeID: undefined });
      }
    });
    this.#mutation = task;
    this.#publish({ busyTakeID: takeID, message: undefined });
    return task;
  }

  delete = (takeID: string): Promise<void> => this.#change(takeID, false);
  undo = (takeID = this.#state.undoTakeID): Promise<void> =>
    takeID === undefined || takeID !== this.#state.undoTakeID ? Promise.resolve() : this.#change(takeID, true);
}

export function useTakes(scriptID: string, demo = false): { controller: TakesController; state: TakesSnapshot } {
  const backend = useBackend();
  const controller = useMemo(() => new TakesController(backend, scriptID, demo), [backend, scriptID, demo]);
  const state = useSyncExternalStore(controller.subscribe, controller.getSnapshot, controller.getSnapshot);
  return { controller, state };
}

interface WordTime { index: number; time: number }
function timeline(times: readonly (number | undefined)[]): WordTime[] {
  return times.flatMap((time, index) => time !== undefined && Number.isFinite(time) && time >= 0 ? [{ time, index }] : [])
    .sort((a, b) => a.time - b.time || a.index - b.index);
}
function wordAt(words: readonly WordTime[], time: number): number | undefined {
  // Restarted takes can have non-monotone script times; search the actual recording order.
  let low = 0, high = words.length;
  while (low < high) {
    const mid = Math.floor((low + high) / 2);
    if (words[mid]!.time <= time) low = mid + 1;
    else high = mid;
  }
  return words[low - 1]?.index;
}
export function currentWordAt(times: readonly (number | undefined)[], time: number): number | undefined {
  return wordAt(timeline(times), time);
}

export interface PlaybackSnapshot {
  readonly status: "idle" | "loading" | "ready" | "noAudio" | "remoteAudio" | "error";
  readonly isPlaying: boolean;
  readonly currentTime: number;
  readonly duration: number;
  readonly currentWordIndex: number | undefined;
  readonly canDownload: boolean;
  readonly message: StudentMessage | undefined;
}

type PlaybackBackend = Pick<Backend, "deviceRemoved" | "accountSwitch" | "subscribe"> & {
  readonly takes: Pick<Backend["takes"], "localAudio">;
  readonly syncEngine: Pick<NonNullable<Backend["syncEngine"]>, "ensureAudio"> | undefined;
  readonly demo?: boolean;
  readonly libraryUnavailable?: boolean;
};
const emptyPlayback: PlaybackSnapshot = {
  status: "idle", isPlaying: false, currentTime: 0, duration: 0, currentWordIndex: undefined, canDownload: false, message: undefined,
};

export class TakePlaybackController {
  readonly #listeners = new Set<Listener>();
  readonly #words: WordTime[];
  #state = emptyPlayback;
  #player?: TakePlayer;
  #playerSubscription?: () => void;
  #backendSubscription?: () => void;
  #timer?: ReturnType<typeof setInterval>;
  #generation = 0;
  #task?: Promise<void>;

  readonly backend: PlaybackBackend;
  readonly detail: TakeDetail;
  readonly platform: SpeechPlatform | undefined;
  constructor(backend: PlaybackBackend, detail: TakeDetail, platform?: SpeechPlatform) {
    this.backend = backend;
    this.detail = detail;
    this.platform = platform;
    this.#words = timeline(detail.tokenTimes);
  }

  getSnapshot = (): PlaybackSnapshot => this.#state;
  #publish(fields: Partial<PlaybackSnapshot>): void {
    this.#state = { ...this.#state, ...fields };
    for (const listener of [...this.#listeners]) listener();
  }

  subscribe = (listener: Listener): (() => void) => {
    this.#listeners.add(listener);
    if (!this.#backendSubscription) {
      this.#backendSubscription = this.backend.subscribe(() => {
        if (this.backend.deviceRemoved) this.close();
        else if (this.#state.status === "remoteAudio") this.#remote();
      });
    }
    if (this.#state.status === "idle") void this.load();
    return () => {
      this.#listeners.delete(listener);
      // StrictMode's synchronous unsubscribe/resubscribe must not close an in-flight player.
      queueMicrotask(() => { if (!this.#listeners.size) this.close(); });
    };
  };

  #remote(): void {
    if (this.backend.demo) {
      this.#publish({ status: "noAudio", canDownload: false, message: messageForError(StorageError.noAudio()) });
      return;
    }
    const canDownload = !this.backend.accountSwitch && !!this.backend.syncEngine;
    this.#publish({ status: "remoteAudio", canDownload, message: canDownload
      ? { text: "This recording is on another device.", fix: "Download it from Google Drive to listen here.", action: "dismiss" }
      : { text: "This recording isn't on this device.", fix: "Open it on the recording device or enable Google Drive sync.", action: this.backend.accountSwitch ? "reviewAccountSwitch" : "signIn" } });
  }

  /** Local-only by default; a download must be explicitly requested by the view. */
  load = (allowDownload = false): Promise<void> => {
    if (this.#task) return this.#task;
    if (this.#player || this.backend.deviceRemoved) return Promise.resolve();
    const generation = ++this.#generation;
    const active = () => generation === this.#generation && !this.backend.deviceRemoved;
    const task = Promise.resolve().then(async () => {
      let remoteEngine: PlaybackBackend["syncEngine"];
      try {
        if (!active()) return;
        if (this.backend.libraryUnavailable) {
          this.#publish({ status: "error", message: unavailableLibrary });
          return;
        }
        if (!this.detail.audioFileName) {
          this.#publish({ status: "noAudio", message: messageForError(StorageError.noAudio()) });
          return;
        }
        let audio = await this.backend.takes.localAudio(this.detail.id);
        if (!active()) return;
        if (!audio) {
          const sync = this.backend.syncEngine;
          if (this.backend.demo || !allowDownload || !sync || this.backend.accountSwitch) { this.#remote(); return; }
          remoteEngine = sync;
          audio = await sync.ensureAudio(this.detail.id);
          if (!active()) return;
          if (sync !== this.backend.syncEngine || this.backend.accountSwitch) { this.#remote(); return; }
        }
        const player = await TakePlayer.load(audio, this.platform);
        if (!active()) { player.close(); return; }
        if (remoteEngine && (remoteEngine !== this.backend.syncEngine || this.backend.accountSwitch)) {
          player.close();
          this.#remote();
          return;
        }
        this.#player = player;
        this.#playerSubscription = player.subscribe(() => this.#readPlayer());
        this.#publish({ ...emptyPlayback, status: "ready", duration: player.duration, currentWordIndex: wordAt(this.#words, 0) });
      } catch (error) {
        if (active()) {
          if (remoteEngine && (remoteEngine !== this.backend.syncEngine || this.backend.accountSwitch)) {
            this.#remote();
            return;
          }
          const noAudio = error instanceof StorageError && error.reason.kind === "noAudio";
          this.#publish({
            status: noAudio ? "noAudio" : "error",
            message: remoteEngine && !noAudio && error instanceof StorageError && error.reason.kind === "notFound"
              ? { text: "The recording couldn't be found on Google Drive.", fix: "Try syncing again or open it on the recording device.", action: "retrySync" }
              : messageForError(error),
            canDownload: !noAudio && !!remoteEngine && !!this.backend.syncEngine && !this.backend.accountSwitch,
          });
        }
      } finally {
        if (generation === this.#generation) this.#task = undefined;
      }
    });
    this.#task = task;
    this.#publish({ ...emptyPlayback, status: "loading" });
    return task;
  };

  download = (): Promise<void> => this.load(true);

  #readPlayer(): void {
    const player = this.#player;
    if (!player) return;
    const time = player.currentTime;
    const currentWordIndex = wordAt(this.#words, time);
    if (player.isPlaying !== this.#state.isPlaying || time !== this.#state.currentTime || currentWordIndex !== this.#state.currentWordIndex) {
      this.#publish({ isPlaying: player.isPlaying, currentTime: time, currentWordIndex });
    }
    if (this.#player === player && player.isPlaying) this.#timer ??= setInterval(() => this.#readPlayer(), 50);
    else { clearInterval(this.#timer); this.#timer = undefined; }
  }

  play = (): void => {
    const player = this.#player;
    if (!player || player.isPlaying) return;
    const from = this.#state.currentTime >= player.duration ? 0 : this.#state.currentTime;
    player.play(from);
    this.#readPlayer();
  };

  pause = (): void => {
    if (!this.#player?.isPlaying) return;
    this.#player.pause();
    this.#readPlayer();
  };

  seek = (seconds: number): void => {
    const player = this.#player;
    if (!player || !Number.isFinite(seconds)) return;
    const time = Math.max(0, Math.min(seconds, player.duration));
    if (player.isPlaying) {
      player.play(time);
      this.#readPlayer();
    } else {
      // The backend player has no paused seek; remember the position for the next play.
      this.#publish({ currentTime: time, currentWordIndex: wordAt(this.#words, time) });
    }
  };

  sayWord = (index: number): void => {
    const player = this.#player;
    const word = this.#words.find(item => item.index === index);
    if (!player || !word || word.time >= player.duration) return;
    const next = this.#words.find(item => item.time > word.time);
    const end = Math.min(player.duration, next?.time ?? word.time + 0.4);
    player.play(word.time, end);
    this.#readPlayer();
  };

  close = (): void => {
    this.#generation++;
    this.#task = undefined;
    this.#backendSubscription?.();
    this.#backendSubscription = undefined;
    this.#playerSubscription?.();
    this.#playerSubscription = undefined;
    clearInterval(this.#timer);
    this.#timer = undefined;
    this.#player?.close();
    this.#player = undefined;
    this.#publish(emptyPlayback);
  };
}

/** The opened take carries its library origin, including after a mode toggle.
 * A demo recording must never resolve against the real repository or Drive. */
export function createTakePlayback(backend: LibraryBackend, opened: OpenedTake, platform?: SpeechPlatform): TakePlaybackController {
  const library = selectLibrary(backend, opened.demo);
  const source: PlaybackBackend = {
    demo: opened.demo,
    libraryUnavailable: !library,
    takes: library?.takes ?? { localAudio: async () => undefined },
    get deviceRemoved() { return backend.deviceRemoved; },
    get accountSwitch() { return opened.demo ? undefined : backend.accountSwitch; },
    get syncEngine() { return opened.demo || !library ? undefined : backend.syncEngine; },
    subscribe: listener => backend.subscribe(listener),
  };
  return new TakePlaybackController(source, opened.detail, platform);
}

/** Keep the opened take stable while rendering the playback view. */
export function useTakePlayback(opened: OpenedTake): { controller: TakePlaybackController; state: PlaybackSnapshot } {
  const backend = useBackend();
  const controller = useMemo(() => createTakePlayback(backend, opened), [backend, opened]);
  const state = useSyncExternalStore(controller.subscribe, controller.getSnapshot, controller.getSnapshot);
  return { controller, state };
}
