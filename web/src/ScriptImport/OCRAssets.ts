import type { WorkerOptions } from "tesseract.js";

// The production PWA serves this immutable, build-owned directory at its origin.
export const ocrAssetDirectory = "/ocr/v7/";

export function browserOCROptions(origin: string): Partial<WorkerOptions> {
  const directory = new URL(ocrAssetDirectory, origin);
  return {
    workerPath: new URL("worker.min.js", directory).href,
    corePath: directory.href,
    langPath: directory.href,
    // Use a same-origin Worker, including for its relative WASM loads.
    workerBlobURL: false,
    legacyCore: false,
    legacyLang: false,
    gzip: true,
    // The PWA already verifies and caches the compressed models. Never reuse
    // an unversioned model from Tesseract's old, CDN-populated IndexedDB cache.
    cacheMethod: "none",
  };
}
