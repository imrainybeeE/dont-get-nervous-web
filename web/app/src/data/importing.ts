import "../backend/services.ts";
import { useEffect, useMemo, useSyncExternalStore } from "react";
import { ImportError, LanguageDetector, TesseractEngine, type ImportedDraft, type ImportFile,
  type FileImportOptions, type OCREngine } from "../../../src/ScriptImport/index.ts";
import { ScriptLanguage, type Strictness } from "../../../src/ScriptModel/index.ts";
import type { RecognitionRequest, SpeechSource, TranscriptEvent } from "../../../src/ScriptTracking/index.ts";
import { AsyncStream } from "../../../src/Support/AsyncStream.ts";
import { LiveSpeechSource, SpeechIOError } from "../../../src/SpeechIO/index.ts";
import type { Backend } from "../backend/Backend.ts";
import { useBackend } from "../backend/BackendContext.tsx";
import { createDocumentActions, onlyOpens, shortTitle, titleFromText, type DocumentActionError } from "./documents.ts";
import { messageForError, type StudentMessage } from "./messages.ts";

export type { ScriptLanguage, Strictness, ImportFile };
export { ImportError, SpeechIOError };
export type ImportRoute = "text" | "file" | "photos" | "dictation";
export type ImportDraft = Readonly<{
  title: string; body: string; language: ScriptLanguage; detectedLanguage: ScriptLanguage | undefined;
  strictness: Strictness; warnings: readonly string[];
}>;
export type DraftEdits = Partial<Pick<ImportDraft, "title" | "body" | "language" | "strictness">>;
export type ImportProgress = Readonly<{ completed: number; total: number }>;
export type ImportFailure = ImportError | SpeechIOError | DocumentActionError;
export interface ImportSnapshot {
  readonly status: "idle" | "importing" | "dictating" | "cancelling" | "review" | "saving" | "saved" | "error";
  readonly source?: ImportRoute;
  readonly draft?: ImportDraft;
  readonly progress?: ImportProgress;
  readonly error?: ImportFailure;
  readonly message?: StudentMessage;
  readonly route?: string;
  /** While dictating: the last words heard, so the student can see it is listening. */
  readonly heard?: string;
}
export type ImportBackend = Pick<Backend, "importer" | "documents" | "tabEditor" | "speechConsent" | "setSpeechConsent">;
export interface ImportOptions {
  /** Test seams. The production paths use lazy, same-origin PDF and OCR code. */
  loadPDF?: FileImportOptions["loadPDF"];
  createOCR?: (languages?: ScriptLanguage[]) => OCREngine & { terminate?: () => Promise<void> };
  createSpeech?: () => SpeechSource;
}

// Tesseract has no language correction (a corrector would turn a lone "|" back
// into "I"), so a photo can come back with symbols a printed or handwritten speech never has.
const misreadSymbol = /[|¦\\]/u;
const likely: Record<string, string> = { "|": "I", "¦": "I" };
/** A warning counting the symbols in a photo's text that are likely misread letters, and naming the first with the words around it. */
export function misreadWarning(body: string): string | undefined {
  const count = body.match(new RegExp(misreadSymbol.source, "gu"))?.length ?? 0;
  for (const line of body.split("\n")) {
    const words = line.trim().split(/\s+/);
    const at = words.findIndex(word => misreadSymbol.test(word));
    if (at < 0) continue;
    const symbol = misreadSymbol.exec(words[at]!)![0];
    const near = words.slice(Math.max(0, at - 1), at + 2).join(" ");
    const guess = likely[symbol] ? `, which is probably “${likely[symbol]}”` : "";
    const lead = count === 1 ? `A letter may be misread: “${symbol}”` : `${count} letters may be misread, such as “${symbol}”`;
    return `${lead} in “${near}”${guess}. Check the draft against your photos.`;
  }
  return undefined;
}

const headingText = (line: string | undefined) => line !== undefined && /^#{1,6}\s+\S/u.test(line) ? line.replace(/^#+\s*/u, "") : undefined;
/** The title the draft check suggests. The importer names a speech after its first heading, but a
 * section heading such as "Opening" isn't a title: use the first sentence of the prose instead. A heading that opens the
 * speech is its title when another heading follows it at once or when it is the only heading. A labelled "Title:" line
 * or a title line is kept. */
function draftTitle(imported: ImportedDraft, source: ImportRoute): string {
  // A photo's draft keeps what it said (the warning points at it), but its title reads the likely letter: "Today I will…".
  if (source !== "photos") return titleOf(imported);
  const read = (text: string) => text.replace(/(?<=^|\s)[|¦](?=\s|$)/gmu, symbol => likely[symbol] ?? symbol);
  return titleOf({ ...imported, body: read(imported.body), title: imported.title === undefined ? undefined : read(imported.title) });
}
/** The importer takes a short first line without a full stop as the title and leaves it out of the
 *  text. A first line that greets, addresses the room or announces the topic is the speech's own opening, not its title:
 *  it stays in the text, and the title is read from the opening as a whole. */
function withOpening(imported: ImportedDraft): ImportedDraft {
  const line = imported.title?.trim();
  if (!line || imported.body.split("\n").some(text => headingText(text.trim()) === line)) return imported;
  return onlyOpens(line) ? { ...imported, title: undefined, body: `${line}\n\n${imported.body}` } : imported;
}
function titleOf(imported: ImportedDraft): string {
  const lines = imported.body.split("\n").map(line => line.trim()).filter(Boolean);
  if (imported.title !== undefined && !lines.some(line => headingText(line) === imported.title)) return shortTitle(imported.title);
  const opening = headingText(lines[0]), headings = lines.filter(line => headingText(line) !== undefined).length;
  if (opening !== undefined && (headingText(lines[1]) !== undefined || headings === 1)) return shortTitle(opening);
  return titleFromText(lines.filter(line => headingText(line) === undefined).join("\n"));
}

/** Text that is mostly not words: a binary file read as text gives control characters, replacement marks and stray
 *  symbols, and no run of letters long enough to be a word. */
export function looksBinary(body: string): boolean {
  const text = body.trim();
  if (!text) return false;
  const odd = [...text].filter(character => /[\p{Cc}\p{Cn}\p{Co}\p{Cs}\uFFFD]/u.test(character) && !/[\n\r\t]/u.test(character)).length;
  const word = /\p{L}{3,}|\p{Script=Han}{2,}/u.test(text);
  // Bytes read as two-byte text turn into letters from many writing systems at once, run together with no spaces.
  // A speech that greets in four languages has many writing systems too, but its words are spaced.
  const scripts = writingSystems.filter(system => system.test(text)).length;
  const spaced = (text.match(/\s/gu)?.length ?? 0) / [...text].length >= 0.03;
  return odd > 0 && odd / [...text].length > 0.05 || !word && [...text].length < 20 || scripts >= 4 && !spaced;
}
const writingSystems = ["Latin", "Han", "Arabic", "Cyrillic", "Greek", "Hangul", "Thai", "Devanagari", "Tamil", "Hebrew", "Armenian",
  "Georgian", "Ethiopic", "Bengali", "Hiragana", "Katakana", "Yi", "Tibetan", "Canadian_Aboriginal", "Cherokee"].map(name => new RegExp(`\\p{Script=${name}}`, "u"));
/** Errors for files that turned out not to be text, which get their own message. */
const notText = new WeakSet<object>();

/** The student message for a failed import, worded for photos when they were the route (the shared wording is for files). */
function routeMessage(source: ImportRoute, error: ImportFailure): StudentMessage {
  const message = messageForError(error);
  // The core's own word for a text file it can't decode is the same case: bytes that aren't text.
  const undecodable = error instanceof ImportError && error.reason.kind === "unreadable" && error.reason.message.startsWith("This text file couldn't be read");
  if (notText.has(error) || undecodable) return { ...message, text: "This file isn't text the app can read.", fix: "Choose a text, Word, RTF, web page or PDF file, or paste your speech." };
  if (source === "dictation" && error instanceof ImportError && error.reason.kind === "empty") return { ...message, text: "Nothing was heard.", fix: "Check the microphone and dictate again, or paste your speech." };
  if (source !== "photos" || !(error instanceof ImportError)) return message;
  // An unreadable JPEG or PNG is damaged, not the wrong kind: choosing "a JPEG" again wouldn't help.
  if (error.reason.kind === "unreadable") return { ...message, text: "This photo can't be read.", fix: "It may be damaged. Take the photo again, or choose another one." };
  if (error.reason.kind === "unsupported") return { ...message, text: "This photo can't be read.", fix: "Choose a photo saved as JPEG or PNG." };
  if (error.reason.kind !== "empty") return message;
  return { ...message, text: "No text was found in the photos.", fix: "Take the photos straight on, in good light, with the whole page in view. Or paste your speech." };
}

type Job = { abort: AbortController; done: Promise<void>; stop?: () => Promise<void> };
const idle: ImportSnapshot = Object.freeze({ status: "idle" });
function failure(error: unknown): ImportFailure {
  return error instanceof ImportError || error instanceof SpeechIOError ? error : ImportError.unreadable("The import couldn't be read.");
}

function untilAborted<T>(work: Promise<T>, signal: AbortSignal): Promise<T> {
  return new Promise((resolve, reject) => {
    const abort = () => reject(signal.reason);
    signal.addEventListener("abort", abort, { once: true });
    work.then(resolve, reject).finally(() => signal.removeEventListener("abort", abort));
    if (signal.aborted) abort();
  });
}

/** The engine also calls terminate from inside its abort handler. Keep that
 * shutdown promise so cancellation cannot finish before the worker is gone. */
class ImportOCREngine extends TesseractEngine {
  #termination: Promise<void> | undefined;
  override terminate(): Promise<void> {
    return this.#termination ??= super.terminate();
  }
}

/** Use FileImport's lazy loader seam to own the PDF loading task. Destroy both
 * during cancellation and in the parser's finally; both calls share one barrier. */
function cancellablePDF(signal: AbortSignal, loader?: FileImportOptions["loadPDF"]): NonNullable<FileImportOptions["loadPDF"]> {
  return async () => {
    signal.throwIfAborted();
    const pdf = loader ? await loader() : await import("pdfjs-dist/legacy/build/pdf.mjs");
    if (!loader && !pdf.GlobalWorkerOptions.workerSrc) await import("pdfjs-dist/legacy/build/pdf.worker.mjs");
    signal.throwIfAborted();
    return { ...pdf, getDocument: (...args: Parameters<typeof pdf.getDocument>) => {
      signal.throwIfAborted();
      const task = pdf.getDocument(...args);
      // Some versions leave the loading promise pending when destroyed before
      // the worker sends its first message. Let the parser reach its finally.
      const promise = untilAborted(task.promise, signal).then(document => {
        const getPage = document.getPage.bind(document);
        document.getPage = async number => {
          signal.throwIfAborted();
          const page = await untilAborted(getPage(number), signal);
          const getTextContent = page.getTextContent.bind(page);
          page.getTextContent = options => {
            signal.throwIfAborted();
            return untilAborted(getTextContent(options), signal);
          };
          return page;
        };
        return document;
      });
      Object.defineProperty(task, "promise", { value: promise });
      const destroy = task.destroy.bind(task);
      let destroyed: Promise<void> | undefined;
      const abort = () => { void task.destroy().catch(() => undefined); };
      task.destroy = () => {
        signal.removeEventListener("abort", abort);
        return destroyed ??= Promise.resolve().then(destroy);
      };
      signal.addEventListener("abort", abort, { once: true });
      if (signal.aborted) abort();
      return task;
    } };
  };
}

/** One controller per New document sheet. Nothing starts on construction or
 * subscription; only explicit actions import, capture or write to IndexedDB. */
export class ImportController {
  readonly #backend: ImportBackend;
  readonly #options: ImportOptions;
  readonly #listeners = new Set<() => void>();
  #snapshot = idle;
  #job: Job | undefined;
  #saving: Promise<string | undefined> | undefined;
  #owners = 0;
  /** Once the student picks a language, edits to the script no longer change it. */
  #languageChosen = false;

  constructor(backend: ImportBackend, options: ImportOptions = {}) {
    this.#backend = backend;
    this.#options = options;
  }
  getSnapshot = (): ImportSnapshot => this.#snapshot;
  subscribe = (listener: () => void): (() => void) => {
    this.#listeners.add(listener);
    return () => { this.#listeners.delete(listener); };
  };
  #publish(snapshot: ImportSnapshot): void {
    this.#snapshot = Object.freeze(snapshot);
    for (const listener of [...this.#listeners]) listener();
  }
  #error(source: ImportRoute | undefined, error: ImportFailure, draft?: ImportDraft): void {
    this.#publish({ status: "error", source, error, draft, message: messageForError(error) });
  }
  #run(source: ImportRoute, operation: (job: Job) => ImportedDraft | Promise<ImportedDraft>,
    progress?: ImportProgress, fallbackLanguage: ScriptLanguage = "en"): Promise<void> {
    if (this.#saving || this.#job) return this.#job?.done ?? Promise.resolve();
    const job: Job = { abort: new AbortController(), done: Promise.resolve() };
    this.#job = job;
    job.done = Promise.resolve().then(async () => {
      let next: ImportSnapshot = idle;
      try {
        job.abort.signal.throwIfAborted();
        const imported = withOpening(await operation(job));
        job.abort.signal.throwIfAborted();
        if (!imported.body.trim()) throw ImportError.empty();
        const detectedLanguage = LanguageDetector.detect(imported.body);
        this.#languageChosen = false;
        const draft: ImportDraft = Object.freeze({ title: draftTitle(imported, source), body: imported.body,
          detectedLanguage, language: detectedLanguage ?? imported.language ?? fallbackLanguage, strictness: "verbatim",
          warnings: Object.freeze([...imported.warnings]) });
        next = { status: "review", source, draft, progress: progress && { completed: progress.total, total: progress.total } };
      } catch (error) {
        const typed = failure(error);
        next = { status: "error", source, error: typed, message: routeMessage(source, typed) };
      } finally {
        this.#job = undefined;
        this.#publish(job.abort.signal.aborted ? idle : next);
      }
    });
    this.#publish({ status: "importing", source, progress });
    return job.done;
  }
  fromText = (text: string): Promise<void> => this.#run("text", () => this.#backend.importer.fromText(text));
  // With no title of its own, a file is named after itself ("pidato BM final 2"); its first sentence makes a better one.
  fromFile = (file: File | ImportFile): Promise<void> => this.#run("file", job =>
    this.#backend.importer.fromFile(file, { loadPDF: cancellablePDF(job.abort.signal, this.#options.loadPDF) })
      .then(draft => {
        if (looksBinary(draft.body)) { const error = ImportError.unreadable("This file isn't text."); notText.add(error); throw error; }
        return draft.title !== undefined && draft.title === file.name.replace(/(?<=.)\.[^.\s]+$/u, "") ? { ...draft, title: undefined } : draft;
      }));
  fromImages = (images: readonly (Uint8Array | Blob)[], languages?: readonly ScriptLanguage[]): Promise<void> => {
    const pages = [...images];
    return this.#run("photos", async job => {
      const signal = job.abort.signal;
      const selected = languages && [...languages];
      const engine = this.#options.createOCR?.(selected) ?? new ImportOCREngine(selected);
      let completed = 0;
      const progressEngine: OCREngine = { lines: async (image, abort) => {
        signal.throwIfAborted();
        const lines = await untilAborted(engine.lines(image, abort), signal);
        signal.throwIfAborted();
        this.#publish({ ...this.#snapshot, progress: { completed: ++completed, total: pages.length } });
        return lines;
      } };
      try {
        const draft = await this.#backend.importer.fromImages(pages, { engine: progressEngine, signal });
        const misread = misreadWarning(draft.body);
        return misread ? { ...draft, warnings: [...draft.warnings, misread] } : draft;
      } finally { await engine.terminate?.(); }
    }, { completed: 0, total: pages.length }, languages?.[0]);
  };
  /** The answer to the online-speech question, asked in place when dictation needs it (as Rehearse asks). It is kept
   * as the device's speech choice, which Settings changes; either way dictation tries again, so a "no" ends in the
   * on-device message with its way to Settings. */
  answerSpeechConsent = async (choice: "allowed" | "onDeviceOnly", language: ScriptLanguage): Promise<void> => {
    await this.#backend.setSpeechConsent(choice);
    await this.fromSpeechSource(language);
  };
  /** Dictation stopped to ask whether online speech may be used. */
  get needsSpeechConsent(): boolean {
    const error = this.#snapshot.error;
    return error instanceof SpeechIOError && error.reason.kind === "needsConsent";
  }
  fromSpeechSource = (language: ScriptLanguage, localeIdentifier = ScriptLanguage.defaultLocaleIdentifier(language)): Promise<void> =>
    this.#run("dictation", async job => {
      const source = this.#options.createSpeech?.() ?? new LiveSpeechSource({ speechConsent: () => this.#backend.speechConsent() });
      let stopped: Promise<void> | undefined;
      const stop = () => stopped ??= source.stop();
      job.stop = stop;
      const request: RecognitionRequest = { language, localeIdentifier, contextualStrings: [] };
      const wrapped: SpeechSource = { start: async req => {
        const stream = await source.start(req);
        job.abort.signal.throwIfAborted();
        this.#publish({ status: "dictating", source: "dictation" });
        return this.#showingHeard(stream);
      }, stop };
      try { return await this.#backend.importer.fromSpeechSource(wrapped, request); }
      finally { await stop(); }
    }, undefined, language);
  #showingHeard(stream: AsyncStream<TranscriptEvent>): AsyncStream<TranscriptEvent> {
    const said: string[] = [];
    return new AsyncStream<TranscriptEvent>(out => void (async () => {
      try {
        for await (const event of stream) {
          if (event.kind === "final") said.push(...event.words.map(word => word.text));
          if ((event.kind === "final" || event.kind === "volatile") && this.#snapshot.status === "dictating") {
            const all = [...said, ...event.kind === "volatile" ? event.words.map(word => word.text) : []];
            const heard = (all.length > 14 ? "…" : "") + all.slice(-14).join(" ").replace(/(?<=\p{Script=Han}) (?=\p{Script=Han})/gu, "");
            if (heard !== this.#snapshot.heard) this.#publish({ ...this.#snapshot, heard });
          }
          out.yield(event);
        }
        out.finish();
      } catch (error) { out.finish(error); }
    })());
  }
  /** Finish preserves final words. Cancel discards all words and draft state. */
  finishDictation = async (): Promise<void> => {
    const job = this.#job;
    if (this.#snapshot.status !== "dictating" || !job?.stop) return;
    try { await job.stop(); } catch { /* The import stream/finally reports the typed error. */ }
    await job.done;
  };
  cancel = async (): Promise<void> => {
    if (this.#saving) return;
    const job = this.#job;
    if (!job) { this.#publish(idle); return; }
    if (!job.abort.signal.aborted) {
      job.abort.abort();
      this.#publish({ status: "cancelling", source: this.#snapshot.source });
      try { await job.stop?.(); } catch { /* A cancelled job never publishes a failure. */ }
    }
    await job.done;
  };
  edit = (edits: DraftEdits): void => {
    const { draft, source, status } = this.#snapshot;
    if (!draft || (status !== "review" && status !== "error")) return;
    if (edits.language !== undefined) this.#languageChosen = true;
    let next: ImportDraft = { ...draft, ...edits };
    if (edits.body !== undefined) {
      const detectedLanguage = LanguageDetector.detect(edits.body);
      next = { ...next, detectedLanguage, language: this.#languageChosen ? next.language : detectedLanguage ?? next.language };
    }
    this.#publish({ status: "review", source, draft: Object.freeze(next) });
  };
  /** Skips importing: a speech with one empty tab, to write in the workspace. */
  blank = (): Promise<string | undefined> => {
    if (this.#saving) return this.#saving;
    if (this.#job) return Promise.resolve(undefined);
    const task = createDocumentActions(this.#backend).createDocument({ kind: "empty" }).then(result => {
      if (!result.ok) { this.#error("text", result.error, undefined); return undefined; }
      const route = "#/doc/" + result.value.id + "/" + result.value.tabs[0]!.script.id;
      this.#publish({ status: "saved", source: "text", route });
      return route;
    }).finally(() => { this.#saving = undefined; });
    this.#saving = task;
    return task;
  };
  /** Concurrent saves and repeated clicks after success return the same route. */
  save = (): Promise<string | undefined> => {
    if (this.#saving) return this.#saving;
    const { draft, source, status, route } = this.#snapshot;
    if (status === "saved") return Promise.resolve(route);
    if (!draft || (status !== "review" && status !== "error") || this.#job) return Promise.resolve(undefined);
    if (!draft.body.trim()) { this.#error(source, ImportError.empty(), draft); return Promise.resolve(undefined); }
    const task = Promise.resolve().then(async () => {
      const result = await createDocumentActions(this.#backend).createDocument({ kind: "text", title: draft.title.trim() || titleFromText(draft.body),
        body: draft.body, language: draft.language, strictness: draft.strictness });
      if (!result.ok) { this.#error(source, result.error, draft); return undefined; }
      const tab = result.value.tabs[0]!;
      // A successful document creation always contains its first tab.
      const route = "#/doc/" + result.value.id + "/" + tab.script.id;
      // The saved draft stays on the sheet while it grows into the new speech's page.
      this.#publish({ status: "saved", source, draft, route });
      return route;
    }).finally(() => { this.#saving = undefined; });
    this.#saving = task;
    this.#publish({ status: "saving", source, draft });
    return task;
  };
  /** Defer disposal through StrictMode's synchronous cleanup/setup replay. */
  retain = (): (() => void) => {
    this.#owners++;
    return () => {
      this.#owners--;
      queueMicrotask(() => { if (!this.#owners && this.#job) void this.cancel(); });
    };
  };
}

export function useImportSnapshot(controller: ImportController): ImportSnapshot {
  return useSyncExternalStore(controller.subscribe, controller.getSnapshot, controller.getSnapshot);
}
export function useImport(): { controller: ImportController; state: ImportSnapshot } {
  const backend = useBackend();
  const controller = useMemo(() => new ImportController(backend), [backend]);
  useEffect(() => controller.retain(), [controller]);
  return { controller, state: useImportSnapshot(controller) };
}
