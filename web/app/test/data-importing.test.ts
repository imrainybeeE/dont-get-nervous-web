import { readFileSync } from "node:fs";
import { IDBFactory } from "fake-indexeddb";
import { act } from "preact/test-utils";
import { createElement, StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, test, vi } from "vitest";
import { Backend } from "../src/backend/Backend.ts";
import { useBackend } from "../src/backend/BackendContext.tsx";
import { ImportController, useImport } from "../src/data/importing.ts";
import { resolveDocumentRoute } from "../src/data/documents.ts";
import { looksBinary } from "../src/data/importing.ts";
import { ImportError, type TextObservation } from "../../src/ScriptImport/index.ts";
import { SpeechIOError } from "../../src/SpeechIO/index.ts";
import type { SpeechSource, TranscriptEvent } from "../../src/ScriptTracking/index.ts";
import { AsyncStream } from "../../src/Support/AsyncStream.ts";
import { DocumentError } from "../../src/Storage/index.ts";

vi.mock("../src/backend/BackendContext.tsx", () => ({ useBackend: vi.fn() }));
const opened: Backend[] = [];
const fetch = vi.fn<typeof globalThis.fetch>(async () => { throw new Error("Unexpected network request"); });
async function open(factory = new IDBFactory()) {
  const backend = await Backend.open({ indexedDB: factory, documentStorage: { getItem: () => null }, fetch });
  opened.push(backend);
  return backend;
}
afterEach(() => {
  for (const backend of opened.splice(0)) backend.close();
  expect(fetch).not.toHaveBeenCalled();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});
const fixture = (name: string) => new Uint8Array(readFileSync(new URL(`../../test/ScriptImport/fixtures/${name}`, import.meta.url)));
const file = (name: string, data: Uint8Array | string = fixture(name)) => ({ name, data: typeof data === "string" ? new TextEncoder().encode(data) : data });
const speech = {
  en: "Good morning, teachers and friends. Today I want to tell you about our garden.",
  ms: "Selamat pagi semua guru dan rakan. Hari ini saya ingin bercerita tentang sekolah kita.",
  zh: "早上好，各位老师和同学。今天我想和大家分享我们学校的花园。",
} as const;

test("write or paste detects all three languages; edits save one document and open its actual tab", async () => {
  const backend = await open();
  const controller = new ImportController(backend);
  for (const [language, body] of Object.entries(speech)) {
    await controller.fromText(`Title: Garden\n\n${body}`);
    expect(controller.getSnapshot()).toMatchObject({ status: "review", source: "text", draft: { title: "Garden", body, language, detectedLanguage: language, strictness: "verbatim" } });
    expect(backend.documents.getSnapshot().documents).toHaveLength(0);
  }
  controller.edit({ title: "My speech", body: speech.ms, language: "ms", strictness: "meaning" });
  const first = controller.save();
  expect(controller.save()).toBe(first);
  const route = await first;
  expect(route).toMatch(/^#\/doc\/[A-F0-9-]+\/[A-F0-9-]+$/);
  expect(await controller.save()).toBe(route);
  const snapshot = backend.documents.getSnapshot();
  expect(snapshot.documents).toHaveLength(1);
  expect(resolveDocumentRoute(snapshot, route!)).toMatchObject({ kind: "live", document: { title: "My speech" }, tab: { script: { body: speech.ms, language: "ms", strictness: "meaning", localeIdentifier: "ms-MY" } } });
  const reopened = await open(backend.database.factory);
  expect(resolveDocumentRoute(reopened.documents.getSnapshot(), route!)).toMatchObject({ kind: "live", document: { title: "My speech" } });
});

test("the language follows the script as it is edited, until the student picks one", async () => {
  const backend = await open();
  const controller = new ImportController(backend);
  await controller.fromText("wda");
  expect(controller.getSnapshot().draft).toMatchObject({ language: "en", detectedLanguage: undefined });
  controller.edit({ body: speech.ms });
  expect(controller.getSnapshot().draft).toMatchObject({ language: "ms", detectedLanguage: "ms" });
  controller.edit({ body: speech.zh });
  expect(controller.getSnapshot().draft).toMatchObject({ language: "zh", detectedLanguage: "zh" });
  controller.edit({ language: "en" });
  controller.edit({ body: speech.ms });
  expect(controller.getSnapshot().draft).toMatchObject({ language: "en", detectedLanguage: "ms" });
  await controller.cancel();
  await controller.fromText(speech.zh);
  controller.edit({ body: speech.ms });
  expect(controller.getSnapshot().draft, "a new draft starts unchosen").toMatchObject({ language: "ms" });
});

test("skipping makes a speech with one empty tab and opens it", async () => {
  const backend = await open();
  const controller = new ImportController(backend);
  const route = await controller.blank();
  expect(route).toMatch(/^#\/doc\/[A-F0-9-]+\/[A-F0-9-]+$/);
  expect(controller.getSnapshot()).toMatchObject({ status: "saved", route });
  expect(resolveDocumentRoute(backend.documents.getSnapshot(), route!)).toMatchObject({ kind: "live", document: { title: "Untitled speech" }, tab: { script: { body: "" } } });
});

test("file route uses real Word, RTF, HTML, text and PDF fixtures; PDF loader remains lazy", async () => {
  const backend = await open();
  const loadPDF = vi.fn(async () => {
    const pdf = await import("pdfjs-dist/legacy/build/pdf.mjs");
    await import("pdfjs-dist/legacy/build/pdf.worker.mjs");
    return pdf;
  });
  const controller = new ImportController(backend, { loadPDF });
  for (const name of ["export.docx", "export.rtf", "export.html"]) {
    await controller.fromFile(file(name));
    expect(controller.getSnapshot()).toMatchObject({ status: "review", draft: { title: "My speech", body: "# My speech\n\nOur class planted a tree." } });
  }
  await controller.fromFile(new File([speech.ms], "speech.txt"));
  expect(controller.getSnapshot()).toMatchObject({ status: "review", draft: { language: "ms", body: speech.ms } });
  expect(loadPDF).not.toHaveBeenCalled();
  await controller.fromFile(file("Recital.pdf"));
  expect(loadPDF).toHaveBeenCalledTimes(1);
  expect(controller.getSnapshot()).toMatchObject({ status: "review", draft: { title: "Our garden", language: "en", body: "Good morning, everyone.\nToday I will tell you about our garden.\n\nIt started last year.\n\nThank you." } });
  const production = new ImportController(backend);
  await production.fromFile(file("Recital.pdf"));
  expect(production.getSnapshot()).toEqual(controller.getSnapshot());
});

const observation = (text: string, confidence = 0.4): TextObservation => ({ text, confidence, box: { x: 0, y: 100, width: 300, height: 15 } });
test("photo fixtures pass through OCR in order, report progress, warnings, and release engine", async () => {
  const backend = await open();
  const english = fixture("english.png"), blank = fixture("blank.png"), chinese = fixture("chinese.png");
  const lines = vi.fn(async (bytes: Uint8Array) => bytes === english ? [observation(speech.en)] : bytes === chinese ? [observation(speech.zh)] : []);
  const terminate = vi.fn(async () => {});
  const createOCR = vi.fn(() => ({ lines, terminate }));
  const controller = new ImportController(backend, { createOCR });
  const progress: number[] = [];
  const off = controller.subscribe(() => { const value = controller.getSnapshot().progress; if (value) progress.push(value.completed); });
  await controller.fromImages([english, blank]);
  expect(progress).toEqual([0, 1, 2, 2]);
  expect(controller.getSnapshot()).toMatchObject({ status: "review", draft: { language: "en", body: speech.en, warnings: ["No text was found in photo 2.", "Some words were hard to read. Check the draft against your photos."] } });
  expect(terminate).toHaveBeenCalledTimes(1);
  await controller.fromImages([chinese], ["zh"]);
  expect(createOCR).toHaveBeenLastCalledWith(["zh"]);
  expect(controller.getSnapshot()).toMatchObject({ status: "review", draft: { language: "zh", body: speech.zh } });
  off();
});

test("a draft is titled from its first sentence, not a section heading, unless a heading sits on a heading", async () => {
  const controller = new ImportController(await open());
  const title = async (text: string) => { await controller.fromText(text); return controller.getSnapshot().draft?.title; };
  expect(await title(readFileSync(new URL("../../../samples/pitch-en.txt", import.meta.url), "utf8"))).toBe("A problem every student has");
  expect(await title("# The garden\n# Opening\nGood morning, everyone. Thank you for coming.")).toBe("The garden");
  expect(await title("Title: Our school garden\n\n# Opening\nGood morning.")).toBe("Our school garden");
  expect(await title("# Opening\n\n# The idea\nWe planted trees.")).toBe("Opening");
  expect(await title("Good morning, judges. Today I want to tell you about a problem every student has.")).toBe("A problem every student has");
  expect(await title("# Our school garden\n\nGood morning. We planted three trees.")).toBe("Our school garden");
});

test("photos with no text say so in words about photos, not files", async () => {
  const controller = new ImportController(await open(), { createOCR: () => ({ lines: async () => [], terminate: async () => {} }) });
  await controller.fromImages([fixture("blank.png")]);
  expect(controller.getSnapshot().message).toMatchObject({ text: "No text was found in the photos.", fix: expect.stringContaining("good light") });
});

test("a photo read with a stray symbol where a letter belongs gets a warning that names it", async () => {
  const backend = await open();
  const lines = vi.fn(async () => [observation("Good morning, teachers and friends.", .93), observation("Today | want to tell you about the garden.", .91)]);
  const controller = new ImportController(backend, { createOCR: () => ({ lines, terminate: async () => {} }) });
  await controller.fromImages([fixture("english.png")]);
  expect(controller.getSnapshot().draft?.warnings).toEqual([
    "A letter may be misread: “|” in “Today | want”, which is probably “I”. Check the draft against your photos."]);
  expect(controller.getSnapshot().draft?.title, "the suggested title reads the likely letter").toBe("The garden");
  lines.mockResolvedValueOnce([observation("Today | want to say | can.", .9), observation("Then | stop.", .9)]);
  await controller.fromImages([fixture("english.png")]);
  expect(controller.getSnapshot().draft?.warnings, "the count covers every line").toEqual([
    "3 letters may be misread, such as “|” in “Today | want”, which is probably “I”. Check the draft against your photos."]);
  // Typed or pasted text is the student's own: a "|" there is left alone.
  await controller.fromText("Pros | cons of homework");
  expect(controller.getSnapshot().draft?.warnings).toEqual([]);
  expect(controller.getSnapshot().draft?.title).toBe("Pros | cons of homework");
});

test("cancel during OCR aborts the engine, skips remaining photos, clears draft, and permits retry", async () => {
  const backend = await open();
  const started = Promise.withResolvers<void>();
  const lines = vi.fn((_bytes: Uint8Array, signal?: AbortSignal) => new Promise<TextObservation[]>((_resolve, reject) => {
    signal?.addEventListener("abort", () => reject(signal.reason), { once: true });
    started.resolve();
  }));
  const terminate = vi.fn(async () => {});
  const controller = new ImportController(backend, { createOCR: () => ({ lines, terminate }) });
  const job = controller.fromImages([fixture("english.png"), fixture("chinese.png")]);
  await started.promise;
  await controller.cancel();
  await job;
  expect(lines).toHaveBeenCalledTimes(1);
  expect(lines.mock.calls[0]?.[1]?.aborted).toBe(true);
  expect(terminate).toHaveBeenCalledTimes(1);
  expect(controller.getSnapshot()).toEqual({ status: "idle" });
  await controller.fromText(speech.en);
  expect(controller.getSnapshot().status).toBe("review");
});

test("OCR cancellation awaits engine shutdown even when recognition itself never replies", async () => {
  const started = Promise.withResolvers<void>();
  const recognition = Promise.withResolvers<TextObservation[]>();
  const shutdownStarted = Promise.withResolvers<void>();
  const shutdown = Promise.withResolvers<void>();
  const lines = vi.fn(() => { started.resolve(); return recognition.promise; });
  const terminate = vi.fn(() => { shutdownStarted.resolve(); return shutdown.promise; });
  const controller = new ImportController(await open(), { createOCR: () => ({ lines, terminate }) });
  const job = controller.fromImages([fixture("english.png"), fixture("chinese.png")]);
  await started.promise;
  const cancelled = controller.cancel();
  await shutdownStarted.promise;
  expect(controller.getSnapshot().status).toBe("cancelling");
  shutdown.resolve();
  await cancelled;
  await job;
  expect(controller.getSnapshot()).toEqual({ status: "idle" });
  expect(terminate).toHaveBeenCalledTimes(1);
  recognition.resolve([observation(speech.en)]);
  await controller.fromText(speech.zh);
  expect(lines).toHaveBeenCalledTimes(1);
  expect(controller.getSnapshot()).toMatchObject({ status: "review", draft: { language: "zh" } });
});

test("cancel PDF while loading destroys its task once and does not publish a late draft", async () => {
  const backend = await open();
  const pdf = await import("pdfjs-dist/legacy/build/pdf.mjs");
  const created = Promise.withResolvers<void>();
  const pending = Promise.withResolvers<Awaited<ReturnType<typeof pdf.getDocument>["promise"]>>();
  const destroy = vi.fn(async () => {});
  const getDocument = vi.fn(() => {
    created.resolve();
    return { promise: pending.promise, destroy } as unknown as ReturnType<typeof pdf.getDocument>;
  });
  const controller = new ImportController(backend, { loadPDF: async () => ({ ...pdf, getDocument }) });
  const job = controller.fromFile(file("Recital.pdf"));
  await created.promise;
  await controller.cancel();
  await job;
  expect(destroy).toHaveBeenCalledTimes(1);
  expect(controller.getSnapshot()).toEqual({ status: "idle" });
  pending.reject(new Error("Worker terminated"));
  await controller.fromText(speech.en);
  expect(controller.getSnapshot().status).toBe("review");
});

test("cancel PDF during page extraction stops later pages even if the worker never replies", async () => {
  const pdf = await import("pdfjs-dist/legacy/build/pdf.mjs");
  const started = Promise.withResolvers<void>();
  const pending = Promise.withResolvers<never>();
  const page = { getTextContent: () => { started.resolve(); return pending.promise; } };
  const getPage = vi.fn(async () => page);
  const destroy = vi.fn(async () => {});
  const getDocument = () => ({ promise: Promise.resolve({ numPages: 3, getPage }), destroy }) as unknown as ReturnType<typeof pdf.getDocument>;
  const controller = new ImportController(await open(), { loadPDF: async () => ({ ...pdf, getDocument }) });
  const job = controller.fromFile(file("Recital.pdf"));
  await started.promise;
  await controller.cancel();
  await job;
  expect(getPage).toHaveBeenCalledTimes(1);
  expect(destroy).toHaveBeenCalledTimes(1);
  expect(controller.getSnapshot()).toEqual({ status: "idle" });
  pending.reject(new Error("Worker terminated"));
});

function dictation() {
  const stream = new AsyncStream<TranscriptEvent>();
  const start = vi.fn<SpeechSource["start"]>(async () => stream);
  const stop = vi.fn(async () => { stream.continuation.finish(); });
  return { stream, start, stop };
}
test("dictation captures confirmed words only, respects locale, and stops without recording", async () => {
  const backend = await open();
  const source = dictation();
  const controller = new ImportController(backend, { createSpeech: () => source });
  const job = controller.fromSpeechSource("ms");
  await vi.waitFor(() => expect(controller.getSnapshot().status).toBe("dictating"));
  expect(source.start).toHaveBeenCalledWith({ language: "ms", localeIdentifier: "ms-MY", contextualStrings: [] });
  source.stream.continuation.yield({ kind: "volatile", words: [{ text: "ignored" }], at: 1 });
  // What it hears shows while it listens: the live guess, then the confirmed words that replace it.
  await vi.waitFor(() => expect(controller.getSnapshot().heard).toBe("ignored"));
  source.stream.continuation.yield({ kind: "final", words: speech.ms.split(" ").map(text => ({ text })), at: 2 });
  await vi.waitFor(() => expect(controller.getSnapshot().heard).toBe((speech.ms.split(" ").length > 14 ? "…" : "") + speech.ms.split(" ").slice(-14).join(" ")));
  await controller.finishDictation();
  await job;
  expect(source.stop).toHaveBeenCalledTimes(1);
  expect(controller.getSnapshot()).toMatchObject({ status: "review", draft: { body: speech.ms, language: "ms", detectedLanguage: "ms" } });
  expect(backend.documents.getSnapshot().documents).toHaveLength(0);
});

test("dictation that hears nothing says so, instead of asking for a file", async () => {
  const source = dictation();
  const controller = new ImportController(await open(), { createSpeech: () => source });
  const job = controller.fromSpeechSource("en");
  await vi.waitFor(() => expect(controller.getSnapshot().status).toBe("dictating"));
  await controller.finishDictation();
  await job;
  expect(controller.getSnapshot()).toMatchObject({ status: "error", message: { text: "Nothing was heard." } });
});

test("cancel dictation releases the microphone and discards confirmed words", async () => {
  const source = dictation();
  const controller = new ImportController(await open(), { createSpeech: () => source });
  const job = controller.fromSpeechSource("en");
  await vi.waitFor(() => expect(controller.getSnapshot().status).toBe("dictating"));
  source.stream.continuation.yield({ kind: "final", words: [{ text: "hello" }], at: 1 });
  await controller.cancel();
  await job;
  expect(source.stop).toHaveBeenCalledTimes(1);
  expect(controller.getSnapshot()).toEqual({ status: "idle" });
});

test("dictation asks the online-speech question in place, keeps the answer, and tries again", async () => {
  const backend = await open();
  const starts: string[] = [];
  const createSpeech = () => ({
    start: async () => {
      const consent = await backend.speechConsent();
      starts.push(consent);
      if (consent === "notAsked") throw new SpeechIOError({ kind: "needsConsent", locale: "en-SG" });
      if (consent === "onDeviceOnly") throw new SpeechIOError({ kind: "onDeviceUnavailable", locale: "en-SG" });
      throw new SpeechIOError({ kind: "noRecognizer" });
    },
    stop: async () => {},
  });
  const controller = new ImportController(backend, { createSpeech });
  await controller.fromSpeechSource("en");
  expect(controller.needsSpeechConsent).toBe(true);
  await controller.answerSpeechConsent("onDeviceOnly", "en");
  expect(await backend.speechConsent()).toBe("onDeviceOnly");
  expect(controller.needsSpeechConsent).toBe(false);
  expect(controller.getSnapshot()).toMatchObject({ status: "error", error: { reason: { kind: "onDeviceUnavailable" } }, message: { action: "openSettings.speech" } });
  await backend.setSpeechConsent("notAsked" as never);
  await controller.fromSpeechSource("en");
  await controller.answerSpeechConsent("allowed", "en");
  expect(await backend.speechConsent()).toBe("allowed");
  expect(starts).toEqual(["notAsked", "onDeviceOnly", "notAsked", "allowed"]);
});

test("empty, unsupported, unreadable and speech errors use typed student messages", async () => {
  const backend = await open();
  const controller = new ImportController(backend, { createSpeech: () => ({ start: async () => { throw new SpeechIOError({ kind: "needsConsent", locale: "en-SG" }); }, stop: async () => {} }) });
  for (const [name, data, kind] of [["empty.txt", "", "empty"], ["invalid.docx", "invalid", "unreadable"], ["unknown.xyz", "data", "unsupported"]]) {
    await controller.fromFile(file(name!, data!));
    const state = controller.getSnapshot();
    expect(state.error).toBeInstanceOf(ImportError);
    expect(state).toMatchObject({ status: "error", error: { reason: { kind } }, message: { action: "chooseFile" } });
  }
  await controller.fromText("   ");
  expect(controller.getSnapshot().message?.text).toBe("No speech text was found.");
  await controller.fromSpeechSource("en");
  expect(controller.getSnapshot()).toMatchObject({ status: "error", error: { reason: { kind: "needsConsent" } }, message: { action: "openSettings.speech" } });
  expect(await controller.save()).toBeUndefined();
  expect(backend.documents.getSnapshot().documents).toHaveLength(0);
});

test("a failed save retains edits for correction and retries without duplicate documents", async () => {
  const backend = await open();
  const controller = new ImportController(backend);
  await controller.fromText(speech.en);
  controller.edit({ body: "" });
  expect(await controller.save()).toBeUndefined();
  expect(controller.getSnapshot()).toMatchObject({ status: "error", draft: { body: "" }, error: { reason: { kind: "empty" } } });
  controller.edit({ body: speech.zh, language: "zh" });
  vi.spyOn(backend.documents, "create").mockRejectedValueOnce(new DocumentError("persistenceFailed"));
  expect(await controller.save()).toBeUndefined();
  expect(controller.getSnapshot()).toMatchObject({ status: "error", draft: { body: speech.zh }, message: { action: "retry" } });
  expect(await controller.save()).toMatch(/^#\/doc\//);
  expect(backend.documents.getSnapshot().documents).toHaveLength(1);
});

// The app's renderer runs the real lifecycle, but the probe renders no elements.
function nullRoot() {
  const addEventListener = () => undefined;
  const removeEventListener = () => undefined;
  const doc = { nodeType: 9, addEventListener, removeEventListener, activeElement: null, body: null };
  const win = { document: doc, HTMLIFrameElement: class {}, event: undefined };
  Object.assign(doc, { defaultView: win });
  const container = { nodeType: 1, nodeName: "DIV", tagName: "DIV", namespaceURI: "http://www.w3.org/1999/xhtml", ownerDocument: doc, addEventListener, removeEventListener, textContent: "" };
  vi.stubGlobal("window", win);
  vi.stubGlobal("document", doc);
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  return createRoot(container as unknown as HTMLElement);
}
test("the hook is stable, performs no work on mount, and reflects explicit changes", async () => {
  const backend = await open();
  vi.mocked(useBackend).mockReturnValue(backend);
  const root = nullRoot();
  let view: ReturnType<typeof useImport> | undefined;
  function Probe() { view = useImport(); return null; }
  try {
    await act(async () => root.render(createElement(StrictMode, null, createElement(Probe))));
    expect(view?.state.status).toBe("idle");
    const controller = view!.controller;
    expect(backend.documents.getSnapshot().documents).toHaveLength(0);
    await act(async () => { await controller.fromText(speech.en); });
    expect(view?.controller).toBe(controller);
    expect(view?.state.status).toBe("review");
    await act(async () => { await controller.save(); });
    expect(view?.state.status).toBe("saved");
    expect(backend.documents.getSnapshot().documents).toHaveLength(1);
  } finally {
    try { await act(async () => root.unmount()); }
    finally { vi.unstubAllGlobals(); }
  }
});

test("unmounting cancels pending work and prevents a late draft", async () => {
  const backend = await open();
  const started = Promise.withResolvers<void>();
  const pending = Promise.withResolvers<void>();
  vi.spyOn(backend.importer, "fromFile").mockImplementation(async (_file, options) => {
    started.resolve();
    await pending.promise;
    await options?.loadPDF?.();
    return { title: "Late draft", body: speech.en, warnings: [] };
  });
  vi.mocked(useBackend).mockReturnValue(backend);
  const root = nullRoot();
  let view: ReturnType<typeof useImport> | undefined;
  function Probe() { view = useImport(); return null; }
  try {
    await act(async () => root.render(createElement(StrictMode, null, createElement(Probe))));
    const controller = view!.controller;
    let job: Promise<void> | undefined;
    await act(async () => { job = controller.fromFile(file("Recital.pdf")); await started.promise; });
    expect(controller.getSnapshot().status).toBe("importing");
    await act(async () => root.unmount());
    expect(controller.getSnapshot().status).toBe("cancelling");
    pending.resolve();
    await job;
    expect(controller.getSnapshot()).toEqual({ status: "idle" });
    expect(backend.documents.getSnapshot().documents).toHaveLength(0);
  } finally {
    try { await act(async () => root.unmount()); }
    finally { vi.unstubAllGlobals(); }
  }
});

test("a title line or opening heading is cut like any other title", async () => {
  const controller = new ImportController(await open());
  await controller.fromText("# 各位评委、各位老师、亲爱的同学们，大家早上好，今天我想和大家谈谈每个学生都有却没人谈的问题\n\n今天我想谈谈。");
  expect((controller.getSnapshot() as { draft: { title: string } }).draft.title).toBe("各位评委、各位老师、亲爱的同学们，大家早上好");
});

test("an opening line that greets, addresses or announces the topic never becomes the title by itself", async () => {
  const controller = new ImportController(await open());
  const titleOf = async (text: string) => {
    await controller.fromText(text);
    return (controller.getSnapshot() as { draft: { title: string } }).draft.title;
  };
  expect(await titleOf("尊敬的评委，各位老师，同学们：\n\n大家好！今天我演讲的题目是《保护环境，从我做起》。环境是我们共同的家园。"))
    .toBe("保护环境，从我做起");
  expect(await titleOf("Para hakim yang dihormati.\n\nSelamat pagi semua. Hari ini saya ingin bercakap tentang kepentingan sukan di sekolah."))
    .toBe("Kepentingan sukan di sekolah");
  expect(await titleOf("My topic today is: why recess should be longer\n\nRecess gives us time to rest and talk with friends."))
    .toBe("Why recess should be longer");
  expect(await titleOf("Hari ini, saya akan bercakap tentang tajuk: Kepentingan Membaca.\n\nMembaca membuka minda kita."))
    .toBe("Kepentingan Membaca");
  expect(await titleOf("Selamat pagi, para hakim dan rakan-rakan. 大家早上好。 அனைவருக்கும் காலை வணக்கம். سلامت ڤاڬي.\n\n"
    + "Hari ini saya ingin bercakap tentang kepentingan membaca setiap hari. Membaca membuka minda."), "greetings in other languages")
    .toBe("Kepentingan membaca setiap hari");
  expect(await titleOf("Plastic in our canteen\n\nEvery day our canteen throws away two hundred plastic cups."), "a real title line stays")
    .toBe("Plastic in our canteen");
  await controller.fromText("尊敬的评委，各位老师，同学们：\n\n大家好！今天我演讲的题目是《保护环境，从我做起》。");
  expect((controller.getSnapshot() as { draft: { body: string } }).draft.body, "the opening stays in the speech")
    .toMatch(/^尊敬的评委，各位老师，同学们：\n/u);
});

test("a binary file read as text is refused; a speech, however short, is not", () => {
  expect(looksBinary("銖 â")).toBe(true);
  expect(looksBinary("\u0001\u0002PK\u0003\u0004 some\uFFFD\uFFFDbytes")).toBe(true);
  // 40 bytes of noise, as a file read as two-byte text gives them: letters from many writing systems at once.
  let seed = 7;
  const noise = Uint8Array.from({ length: 40 }, () => (seed = (seed * 1103515245 + 12345) % 2147483648) % 256);
  expect(looksBinary(new TextDecoder("utf-16le").decode(noise)), "noise read as two-byte text").toBe(true);
  expect(looksBinary(new TextDecoder("utf-8").decode(noise)), "noise read as UTF-8").toBe(true);
  expect(looksBinary("Good morning, judges. 大家好。 Selamat pagi. வணக்கம்.")).toBe(false);
  expect(looksBinary("Selamat pagi semua. 大家早上好。 வணக்கம் நண்பர்களே. السلام عليكم. Hari ini saya ingin bercakap tentang perpaduan."),
    "a speech greeting in Malay, Mandarin, Tamil and Jawi").toBe(false);
  expect(looksBinary("Good morning, judges.")).toBe(false);
  expect(looksBinary("大家好。")).toBe(false);
  expect(looksBinary("Selamat pagi semua.\n\nHari ini saya ingin bercakap.")).toBe(false);
});
