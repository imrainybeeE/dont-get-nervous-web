import type { ImageLike, Worker, WorkerOptions } from "tesseract.js";
import { ScriptLanguage } from "../ScriptModel/index.ts";
import { trimmingWhitespacesAndNewlines } from "../Support/Text.ts";
import { PageLayout, PageLine, type Rect } from "./PageLayout.ts";
import { fromText, ImportError, type ImportedDraft } from "./ScriptImporter.ts";
import { browserOCROptions } from "./OCRAssets.ts";

export const lowConfidence = 0.65;

/** One line of text an OCR engine read: the best candidate's text
 *  and confidence from 0 to 1, and the line's box with its origin at the bottom left, in any unit. */
export interface TextObservation {
  text: string;
  box: Rect;
  confidence: number;
}

/** Reads printed or handwritten lines from a photo of a page. `TesseractEngine` by
 *  default on the web. */
export interface OCREngine {
  /** The page's lines in reading order. Throws when the image can't be opened. */
  lines(image: Uint8Array, signal?: AbortSignal): Promise<TextObservation[]>;
}

export interface ImageImportOptions {
  /** Defaults to a `TesseractEngine` for `languages`, stopped when the import ends. */
  engine?: OCREngine | undefined;
  /** The languages the default engine reads. Pass the script's language when known to limit OCR memory.
   *  Defaults to all three. */
  languages?: ScriptLanguage[] | undefined;
  signal?: AbortSignal | undefined;
}

export async function fromImages(images: (Uint8Array | Blob)[], options: ImageImportOptions = {}): Promise<ImportedDraft> {
  if (images.length === 0) throw ImportError.empty();
  if (options.engine) return readPages(images, options.engine, options.signal);
  const engine = new TesseractEngine(options.languages);
  try {
    return await readPages(images, engine, options.signal);
  } finally {
    await engine.terminate();
  }
}

async function readPages(images: (Uint8Array | Blob)[], engine: OCREngine, signal: AbortSignal | undefined): Promise<ImportedDraft> {
  const pages: string[] = [];
  const warnings: string[] = [];
  const confidences: number[] = [];
  for (const [index, image] of images.entries()) {
    let lines: PageLine[];
    try {
      signal?.throwIfAborted();
      const bytes = image instanceof Uint8Array ? image : new Uint8Array(await image.arrayBuffer());
      lines = (await engine.lines(bytes, signal)).flatMap((observation) => pageLine(observation) ?? []);
      signal?.throwIfAborted();
    } catch {
      if (signal?.aborted) throw signal.reason;
      throw ImportError.unreadable(`Photo ${index + 1} couldn't be opened. Choose the photo again.`);
    }
    if (lines.length === 0) {
      warnings.push(`No text was found in photo ${index + 1}.`);
    } else {
      pages.push(PageLayout.paragraphs(lines));
      confidences.push(...lines.map((line) => line.confidence));
    }
  }
  if (pages.length === 0) throw ImportError.empty();
  if (confidences.reduce((sum, confidence) => sum + confidence, 0) / confidences.length < lowConfidence) {
    warnings.push("Some words were hard to read. Check the draft against your photos.");
  }
  const draft = fromText(pages.join("\n\n"));
  draft.warnings.push(...warnings);
  return draft;
}

function pageLine(observation: TextObservation): PageLine | undefined {
  return observation.text === "" ? undefined : PageLine.make(observation.text, observation.box, observation.confidence);
}

const tesseractLanguages: Record<ScriptLanguage, string> = { en: "eng", ms: "msa", zh: "chi_sim" };

/** Han characters and CJK punctuation, which Tesseract separates with spaces that print doesn't have. */
const spacedCJK = /(?<=[\p{Script=Han}\u3000-\u303F\uFF00-\uFFEF])\s+(?=[\p{Script=Han}\u3000-\u303F\uFF00-\uFFEF])/gu;

/** The default page reader (`PageReader`): Tesseract, loaded only when a photo is read.
 *  Browser code and models are self-hosted and precached by the PWA. Node tests can inject local paths. */
export class TesseractEngine implements OCREngine {
  readonly languages: ScriptLanguage[];
  readonly workerOptions: Partial<WorkerOptions>;
  #worker: Promise<Worker> | undefined;

  constructor(languages: ScriptLanguage[] = [...ScriptLanguage.allCases], workerOptions: Partial<WorkerOptions> = {}) {
    this.languages = languages;
    this.workerOptions = typeof window === "undefined" ? workerOptions :
      { ...workerOptions, ...browserOCROptions(window.location.origin) };
  }

  async lines(image: Uint8Array, signal?: AbortSignal): Promise<TextObservation[]> {
    signal?.throwIfAborted();
    // A file that isn't an image fails now, not after Tesseract loads its language models (tens of MB on first use).
    if (!isImage(image)) throw new Error("Not an image file.");
    this.#worker ??= import("tesseract.js").then(({ default: tesseract }) =>
      // Without an error handler, tesseract.js also throws a failed job's error outside its promise.
      tesseract.createWorker(this.languages.map((language) => tesseractLanguages[language]), undefined,
        { errorHandler: () => undefined, ...this.workerOptions }));
    const worker = await this.#worker;
    if (signal?.aborted) {
      await this.terminate();
      throw signal.reason;
    }
    // Both of Tesseract's image loaders read a Uint8Array as is; its type leaves it out.
    const recognised = worker.recognize(image as unknown as ImageLike, {}, { blocks: true });
    const { data } = await untilAborted(recognised, signal, () => this.terminate());
    signal?.throwIfAborted();
    return (data.blocks ?? []).flatMap((block) => block.paragraphs.flatMap((paragraph) => paragraph.lines)).map((line) => ({
      text: trimmingWhitespacesAndNewlines(line.text).replace(spacedCJK, ""),
      box: { x: line.bbox.x0, y: -line.bbox.y1, width: line.bbox.x1 - line.bbox.x0, height: line.bbox.y1 - line.bbox.y0 },
      confidence: line.confidence / 100,
    }));
  }

  async terminate(): Promise<void> {
    const worker = this.#worker;
    this.#worker = undefined;
    await worker?.then((started) => started.terminate(), () => undefined);
  }
}

/** The signatures of the image formats a photo can arrive in: PNG, JPEG, GIF, WebP, BMP, TIFF, HEIC/AVIF. */
export function isImage(bytes: Uint8Array): boolean {
  const ascii = (start: number, text: string) => [...text].every((char, i) => bytes[start + i] === char.charCodeAt(0));
  return (bytes[0] === 0x89 && ascii(1, "PNG")) || (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) ||
    ascii(0, "GIF8") || (ascii(0, "RIFF") && ascii(8, "WEBP")) || ascii(0, "BM") ||
    ascii(0, "II*\u0000") || ascii(0, "MM\u0000*") || ascii(4, "ftyp");
}

function untilAborted<T>(promise: Promise<T>, signal: AbortSignal | undefined, onAbort: () => Promise<void>): Promise<T> {
  if (!signal) return promise;
  return new Promise<T>((resolve, reject) => {
    const abort = (): void => {
      void onAbort().catch(() => undefined);
      reject(signal.reason);
    };
    signal.addEventListener("abort", abort, { once: true });
    promise.then(resolve, reject).finally(() => signal.removeEventListener("abort", abort));
    if (signal.aborted) abort();
  });
}
