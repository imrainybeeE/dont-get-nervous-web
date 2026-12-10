import { mkdirSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, describe, expect, test, vi } from "vitest";
import {
  ImportError,
  ScriptImporter,
  TesseractEngine,
  type ImportedDraft,
  type OCREngine,
  type TextObservation,
} from "../../src/ScriptImport/index.ts";
import { isIdeographic, isLetter, isNumber, graphemes } from "../../src/Support/Text.ts";
import { isImage } from "../../src/ScriptImport/ImageImport.ts";

// These pages were drawn as images and read by an OCR engine. The fixtures are the same pages, drawn by
// the same code; the unit tests read them with a fake engine that returns the lines where the drawing put them, and
// COACH_OCR_TESTS=1 also reads them with Tesseract (provision models with the app build first).
const english = [
  ["Good morning, teachers and friends.", "Today I want to tell you about the", "garden behind our school library."],
  ["Last year we planted three young trees", "and now the birds come back every day."],
];
const chinese = [["早上好，各位老师和同学。", "今天我想和大家分享我们学校的花园。"], ["去年我们种了三棵小树，", "现在每天都有小鸟飞回来。"]];
const handwritingFirst = [["We are the green team.", "We look after the garden."]];
const handwritingSecond = [["Thank you for listening."]];

const fixture = (name: string): Uint8Array => new Uint8Array(readFileSync(new URL(`fixtures/${name}`, import.meta.url)));
const pages = {
  english: fixture("english.png"),
  chinese: fixture("chinese.png"),
  handwritingFirst: fixture("handwriting-1.png"),
  handwritingSecond: fixture("handwriting-2.png"),
  blank: fixture("blank.png"),
};

/** The lines as the fixtures' drawing code lays them out: 44-point text, lines 1.35 sizes apart, and two extra lines
 *  between paragraphs, on a 1,000-pixel-high page with the origin at the bottom left. */
function drawnLines(paragraphs: string[][]): TextObservation[] {
  const size = 44;
  const lineHeight = size * 1.35;
  const lines: TextObservation[] = [];
  let y = 1000 - 120;
  for (const paragraph of paragraphs) {
    for (const text of paragraph) {
      lines.push({ text, box: { x: 80, y: y - size * 0.25, width: text.length * size * 0.5, height: size }, confidence: 0.9 });
      y -= lineHeight;
    }
    y -= lineHeight * 2;
  }
  return lines;
}

class FakeEngine implements OCREngine {
  readonly pages = new Map<Uint8Array, TextObservation[]>([
    [pages.english, drawnLines(english)],
    [pages.chinese, drawnLines(chinese)],
    [pages.handwritingFirst, drawnLines(handwritingFirst)],
    [pages.handwritingSecond, drawnLines(handwritingSecond)],
    [pages.blank, []],
  ]);

  async lines(image: Uint8Array): Promise<TextObservation[]> {
    const lines = this.pages.get(image);
    if (!lines) throw new Error("Not an image.");
    return lines;
  }
}

function imageTests(name: string, engine: () => OCREngine, timeout?: number): void {
  describe(name, { timeout }, () => {
    test("English page", async () => {
      const draft = await ScriptImporter.fromImages([pages.english], { engine: engine() });
      expectReadBack(draft, english, "English print", words);
      expect(draft.language).toBe("en");
    });

    test("Chinese page", async () => {
      const draft = await ScriptImporter.fromImages([pages.chinese], { engine: engine() });
      expectReadBack(draft, chinese, "Chinese print", hanCharacters);
      expect(draft.language).toBe("zh");
    });

    test("handwriting style and several pages", async () => {
      const draft = await ScriptImporter.fromImages([pages.handwritingFirst, pages.handwritingSecond], { engine: engine() });
      expectReadBack(draft, [...handwritingFirst, ...handwritingSecond], "Handwriting-style font, two photos", words);
    });

    test("bad photos", async () => {
      const reason = async (images: Uint8Array[]): Promise<ImportError["reason"]> => {
        const error = await ScriptImporter.fromImages(images, { engine: engine() }).then(() => undefined, (e: unknown) => e);
        if (!(error instanceof ImportError)) throw new Error(`Expected an ImportError, got ${String(error)}`);
        return error.reason;
      };
      expect(await reason([])).toEqual({ kind: "empty" });
      expect(await reason([new TextEncoder().encode("not an image")]))
        .toEqual({ kind: "unreadable", message: "Photo 1 couldn't be opened. Choose the photo again." });
      expect(await reason([pages.blank])).toEqual({ kind: "empty" });
    });
  });
}

imageTests("Image", () => new FakeEngine());

describe("Image import", () => {
  test("browser OCR always uses the pinned same-origin worker, core and models", () => {
    const origin = "https://scripts.example.test";
    vi.stubGlobal("window", { location: { origin } });
    try {
      const options = new TesseractEngine(undefined, {
        workerPath: "https://untrusted.example.test/worker.js",
        corePath: "https://untrusted.example.test/",
        langPath: "https://untrusted.example.test/",
        workerBlobURL: true, legacyCore: true, cacheMethod: "write",
      }).workerOptions;
      expect(options).toMatchObject({
        workerPath: origin + "/ocr/v7/worker.min.js",
        corePath: origin + "/ocr/v7/",
        langPath: origin + "/ocr/v7/",
        workerBlobURL: false, legacyCore: false, legacyLang: false, cacheMethod: "none", gzip: true,
      });
    } finally {
      vi.unstubAllGlobals();
    }
  });

  test("blurry photos warn, and a blank photo among others is named", async () => {
    const blurry: OCREngine = {
      lines: async (image) => (image === pages.blank ? [] : drawnLines(english).map((line) => ({ ...line, confidence: 0.4 }))),
    };
    const draft = await ScriptImporter.fromImages([pages.english, pages.blank], { engine: blurry });
    expect(draft.warnings).toEqual(["No text was found in photo 2.", "Some words were hard to read. Check the draft against your photos."]);
  });

  test("an aborted import throws the abort, not a photo error", async () => {
    const controller = new AbortController();
    const engine: OCREngine = {
      lines: async () => {
        controller.abort();
        throw new Error("Stopped.");
      },
    };
    await expect(ScriptImporter.fromImages([pages.english], { engine, signal: controller.signal })).rejects.toMatchObject({ name: "AbortError" });
  });

  test("10 OCR result after cancellation is discarded", async () => {
    const controller = new AbortController();
    const engine: OCREngine = {
      lines: async () => {
        controller.abort();
        return [{ text: "Hello.", box: { x: 0, y: 0, width: 1, height: 1 }, confidence: 1 }];
      },
    };
    await expect(ScriptImporter.fromImages([pages.english], { engine, signal: controller.signal })).rejects.toBe(controller.signal.reason);
  });

  test("10 Tesseract initialization cancellation skips recognition and terminates worker", async () => {
    const controller = new AbortController();
    const reason = new DOMException("Stopped during initialization.", "AbortError");
    const { default: tesseract } = await import("tesseract.js");
    const worker = {
      recognize: vi.fn(async () => ({ data: { blocks: [{ paragraphs: [{ lines: [{
        text: "Hello.", bbox: { x0: 0, y0: 0, x1: 1, y1: 1 }, confidence: 100,
      }] }] }] } })),
      terminate: vi.fn(async () => undefined),
    };
    const factory = vi.spyOn(tesseract, "createWorker").mockImplementation(async () => {
      controller.abort(reason);
      return worker as unknown as Awaited<ReturnType<typeof tesseract.createWorker>>;
    });
    const engine = new TesseractEngine();
    try {
      await expect(engine.lines(pages.english, controller.signal)).rejects.toBe(reason);
      expect(worker.recognize).not.toHaveBeenCalled();
      expect(worker.terminate).toHaveBeenCalledTimes(1);
    } finally {
      await engine.terminate();
      factory.mockRestore();
    }
  });
});

test("a file that isn't an image fails at once, before Tesseract loads", async () => {
  const { default: tesseract } = await import("tesseract.js");
  const factory = vi.spyOn(tesseract, "createWorker");
  try {
    for (const bytes of [new Uint8Array(), new TextEncoder().encode("Good morning, judges.")]) {
      await expect(ScriptImporter.fromImages([bytes])).rejects.toThrow("couldn't be opened");
    }
    expect(factory).not.toHaveBeenCalled();
    expect(isImage(new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a]))).toBe(true);
    expect(isImage(new Uint8Array([0xff, 0xd8, 0xff, 0xe0]))).toBe(true);
    expect(isImage(new TextEncoder().encode("\u0000\u0000\u0000\u0018ftypheic"))).toBe(true);
  } finally {
    factory.mockRestore();
  }
});

if (process.env.COACH_OCR_TESTS === "1") {
  // tesseract.js caches language data in this folder but does not create it.
  const cachePath = join(tmpdir(), "coach-tesseract-cache");
  mkdirSync(cachePath, { recursive: true });
  const langPath = fileURLToPath(new URL("../../dist-app/ocr/v7/", import.meta.url));
  const engine = new TesseractEngine(undefined, { cachePath, langPath, cacheMethod: "none" });
  imageTests("Image with Tesseract", () => engine, 300_000);
  afterAll(() => engine.terminate());
}

/** Checks that the draft has one paragraph per rendered paragraph and at least 90% of the words, in order. */
function expectReadBack(draft: ImportedDraft, paragraphs: string[][], label: string, units: (text: string) => string[]): void {
  const found = draft.body.split("\n\n");
  const expected = paragraphs.map((paragraph) => paragraph.join("\n"));
  const all = units(expected.join("\n"));
  const accuracy = commonSubsequence(units(draft.body), all) / all.length;
  console.log(`OCR ${label}: ${Math.round(accuracy * 100)}% of words in order, ${found.length}/${expected.length} paragraphs`);
  expect(accuracy, `${label}: ${draft.body}`).toBeGreaterThanOrEqual(0.9);
  expect(found.length, `${label}: ${JSON.stringify(draft.body)}`).toBe(expected.length);
  for (const [index, paragraph] of found.entries()) {
    const words = units(expected[index] as string);
    expect(commonSubsequence(units(paragraph), words), `${label}: ${paragraph}`).toBeGreaterThanOrEqual(0.9 * words.length);
  }
}

function words(text: string): string[] {
  const result: string[] = [];
  let word = "";
  for (const character of graphemes(text.toLowerCase())) {
    if (isLetter(character) || isNumber(character)) {
      word += character;
    } else if (word !== "") {
      result.push(word);
      word = "";
    }
  }
  if (word !== "") result.push(word);
  return result;
}

function hanCharacters(text: string): string[] {
  return [...text].filter(isIdeographic);
}

function commonSubsequence(a: string[], b: string[]): number {
  let previous = new Array<number>(b.length + 1).fill(0);
  for (const x of a) {
    const current = [0];
    for (const [j, y] of b.entries()) {
      current.push(x === y ? (previous[j] as number) + 1 : Math.max(previous[j + 1] as number, current[j] as number));
    }
    previous = current;
  }
  return previous[b.length] as number;
}
