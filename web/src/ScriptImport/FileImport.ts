import type * as PDFJS from "pdfjs-dist/legacy/build/pdf.mjs";
import type { PDFDocumentProxy, TextContent } from "pdfjs-dist/types/src/display/api.js";
import { isWhitespace, graphemes, trimmingWhitespacesAndNewlines } from "../Support/Text.ts";
import { PageLayout, PageLine } from "./PageLayout.ts";
import { fromText, ImportError, type ImportedDraft } from "./ScriptImporter.ts";

/** A file to import, from a file picker (`File`) or anywhere else. */
export interface ImportFile {
  name: string;
  /** The MIME type, used when the name has no extension. */
  type?: string | undefined;
  data: Uint8Array | Blob;
}

export interface FileImportOptions {
  /** Loads pdf.js; tests and apps that bundle it differently can pass their own. */
  loadPDF?: (() => Promise<typeof PDFJS>) | undefined;
}

export async function fromFile(file: File | ImportFile, options: FileImportOptions = {}): Promise<ImportedDraft> {
  const read = async (): Promise<Uint8Array> =>
    file instanceof Blob ? new Uint8Array(await file.arrayBuffer())
    : file.data instanceof Uint8Array ? file.data : new Uint8Array(await file.data.arrayBuffer());
  let text: string;
  try {
    switch (format(file)) {
      case "txt": case "text": case "md": case "markdown": text = decodeText(await read()); break;
      case "html": case "htm": text = await htmlText(decodeText(await read())); break;
      case "rtf": case "rtfd": text = await richText(await read()); break;
      case "docx": text = (await import("./WordDocument.ts")).WordDocumentReader.text(await read()); break;
      case "pdf": text = await pdfText(await read(), options.loadPDF ?? loadPDFJS); break;
      case "pages": throw ImportError.unsupported("Pages files can't be opened directly. In Pages, choose File > Export To > Word, then import that.");
      default: throw ImportError.unsupported("This kind of file can't be opened. Try a text, Word, RTF, web page or PDF file instead.");
    }
  } catch (error) {
    if (error instanceof ImportError) throw error;
    throw ImportError.unreadable("This file couldn't be read. Check that it opens on this device, then try again.");
  }
  const draft = fromText(text);
  if (draft.body === "") throw ImportError.empty();
  if (draft.title === undefined) draft.title = splitName(file.name).base;
  return draft;
}

/** A file name's extension and stem: a hidden file's leading dot starts no extension, and
 *  an extension is never empty or spaced. */
function splitName(name: string): { base: string; extension: string } {
  const dot = name.lastIndexOf(".");
  const extension = name.slice(dot + 1);
  if (dot <= 0 || extension === "" || /\s/u.test(extension)) return { base: name, extension: "" };
  return { base: name.slice(0, dot), extension };
}

/** The usual filename extension for a MIME type. */
const extensionForType: Record<string, string> = {
  "text/plain": "txt",
  "text/markdown": "md",
  "text/x-markdown": "md",
  "text/html": "html",
  "text/rtf": "rtf",
  "application/rtf": "rtf",
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document": "docx",
  "application/pdf": "pdf",
  "application/vnd.apple.pages": "pages",
  "application/x-iwork-pages-sffpages": "pages",
};

/** The file's extension, or the extension its type usually has when the name has none. */
function format(file: File | ImportFile): string {
  const { extension } = splitName(file.name);
  if (extension !== "") return extension.toLowerCase();
  return extensionForType[(file.type ?? "").split(";")[0]?.trim().toLowerCase() ?? ""] ?? "";
}

function decode(data: Uint8Array, encoding: string): string | undefined {
  try {
    return new TextDecoder(encoding, { fatal: true }).decode(data);
  } catch {
    return undefined;
  }
}

function decodeText(data: Uint8Array): string {
  if ((data[0] === 0xfe && data[1] === 0xff) || (data[0] === 0xff && data[1] === 0xfe)) {
    const text = decode(data, data[0] === 0xfe ? "utf-16be" : "utf-16le");
    if (text !== undefined) return text;
  }
  // UTF-16 English text without a byte-order mark is also valid UTF-8, but full of zero bytes.
  const zero = data.subarray(0, 128).indexOf(0);
  if (data.length % 2 === 0 && zero >= 0) {
    const text = decode(data, zero % 2 === 0 ? "utf-16be" : "utf-16le");
    if (text !== undefined) return text;
  }
  const utf8 = decode(data, "utf-8");
  if (utf8 !== undefined) return utf8;
  // Strict Windows-1252 has no characters for these bytes, where TextDecoder maps them to C1 controls.
  if (![0x81, 0x8d, 0x8f, 0x90, 0x9d].some((byte) => data.includes(byte))) return new TextDecoder("windows-1252").decode(data);
  throw ImportError.unreadable("This text file couldn't be read. Save it as UTF-8 text and try again.");
}

/** A browser hands over a single file, never an .rtfd package folder; a single .rtfd file that holds plain RTF is
 *  read as RTF, and any other fails as unreadable. */
async function richText(data: Uint8Array): Promise<string> {
  return scriptParagraphs((await import("./RichText.ts")).rtfText(data));
}

/** HTML import never loads anything, remote content included. */
async function htmlText(html: string): Promise<string> {
  return scriptParagraphs((await import("./RichText.ts")).htmlText(html));
}

/** Rich text ends each paragraph with one newline (line breaks inside one are U+2028); a script needs a blank line. */
function scriptParagraphs(text: string): string {
  return text.replaceAll("￼", "").replaceAll("\n", "\n\n");
}

/** pdf.js, loaded only when a PDF is imported. Its legacy build runs in browsers, workers and Node alike (the main
 *  build needs newer JavaScript than Node 24 has). When the app has set no worker URL, pdf.js runs in this thread. */
async function loadPDFJS(): Promise<typeof PDFJS> {
  const pdfjs = await import("pdfjs-dist/legacy/build/pdf.mjs");
  if (!pdfjs.GlobalWorkerOptions.workerSrc) await import("pdfjs-dist/legacy/build/pdf.worker.mjs");
  return pdfjs;
}

async function pdfText(data: Uint8Array, loadPDF: () => Promise<typeof PDFJS>): Promise<string> {
  const pdfjs = await loadPDF();
  const task = pdfjs.getDocument({ data: data.slice(), verbosity: pdfjs.VerbosityLevel.ERRORS });
  try {
    let document: PDFDocumentProxy;
    try {
      document = await task.promise;
    } catch (error) {
      if (error instanceof Error && error.name === "PasswordException") {
        throw ImportError.unreadable("This PDF is password-protected. Remove the password, then import it again.");
      }
      throw ImportError.unreadable("This PDF couldn't be opened. Check that it opens on this device, then try again.");
    }
    const pages: string[] = [];
    for (let number = 1; number <= document.numPages; number++) {
      const page = await document.getPage(number);
      const content = await page.getTextContent();
      pages.push(PageLayout.paragraphs(pdfLines(content, page.getViewport({ scale: 1 }).transform)));
    }
    const text = pages.join("\n\n");
    if (graphemes(text).every(isWhitespace)) {
      throw ImportError.unreadable("This PDF has no text to copy, only pictures of pages. Take photos of the pages and import those instead.");
    }
    return text;
  } finally {
    await task.destroy();
  }
}

/** Reconstruct visual lines rather than trusting PDF drawing order or pdf.js hasEOL hints.
 * Project the viewport coordinates onto the text's reading axes so a rotated page still reads
 * across the glyphs and then down the lines. */
function pdfLines(content: TextContent, transform: number[]): PageLine[] {
  const [a = 1, b = 0, c = 0, d = -1, e = 0, f = 0] = transform;
  const items = content.items.filter((item) => "str" in item && item.str !== "");
  const first = items.find((item) => "str" in item && item.str.trim() !== "");
  const [tx = 1, ty = 0] = first && "transform" in first ? first.transform as number[] : [];
  const vx = a * tx + c * ty;
  const vy = b * tx + d * ty;
  const magnitude = Math.hypot(vx, vy) || 1;
  const ux = vx / magnitude;
  const uy = vy / magnitude;
  const scale = Math.hypot(a, b) || 1;
  type Run = { text: string; x: number; baseline: number; width: number; height: number; descent: number };
  const runs: Run[] = [];
  for (const item of items) {
    if (!("str" in item)) continue;
    const [, , , , x = 0, y = 0] = item.transform as number[];
    const px = a * x + c * y + e;
    const py = b * x + d * y + f;
    const style = content.styles[item.fontName];
    const fontHeight = item.height * scale;
    // Use the full font line box, not just the visible glyph bounds.
    const height = fontHeight * Math.max(1, (style?.ascent ?? 0.8) - (style?.descent ?? -0.2));
    runs.push({
      text: item.str, x: px * ux + py * uy, baseline: -px * uy + py * ux,
      width: item.width * scale, height, descent: (style?.descent ?? -0.2) * fontHeight,
    });
  }
  runs.sort((left, right) => left.baseline - right.baseline || left.x - right.x);
  const lines: PageLine[] = [];
  let row: Run[] = [];
  let baseline = 0;
  let rowHeight = 0;
  const endLine = (): void => {
    if (row.length === 0) return;
    row.sort((left, right) => left.x - right.x);
    let text = "";
    let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
    let previous: Run | undefined;
    for (const run of row) {
      if (previous && !/\s$/u.test(text) && !/^\s/u.test(run.text)
        && run.x - (previous.x + previous.width) > Math.max(1, Math.min(previous.height, run.height) * 0.1)) text += " ";
      text += run.text;
      minX = Math.min(minX, run.x);
      maxX = Math.max(maxX, run.x + run.width);
      if (run.height > 0) {
        minY = Math.min(minY, -run.baseline + run.descent);
        maxY = Math.max(maxY, -run.baseline + run.descent + run.height);
      }
      previous = run;
    }
    text = trimmingWhitespacesAndNewlines(text);
    if (text !== "" && Number.isFinite(minY)) {
      lines.push(PageLine.make(text, { x: minX, y: minY, width: maxX - minX, height: maxY - minY }));
    }
    row = [];
  };
  for (const run of runs) {
    if (row.length > 0 && Math.abs(run.baseline - baseline) > Math.max(1, Math.min(rowHeight, run.height || rowHeight) * 0.3)) endLine();
    if (row.length === 0) {
      baseline = run.baseline;
      rowHeight = run.height;
    }
    rowHeight = Math.max(rowHeight, run.height);
    row.push(run);
  }
  endLine();
  return lines;
}
