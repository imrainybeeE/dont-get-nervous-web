import { createHash, randomUUID } from "node:crypto";
import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { join } from "node:path";
import type { Plugin } from "vite";
import { ocrAssetDirectory } from "../../src/ScriptImport/OCRAssets.ts";

const modules = fileURLToPath(new URL("../../node_modules/", import.meta.url));
const cache = join(modules, ".cache", "dgn-ocr");
const version = "7.0.0";
const modelVersion = "1.0.0";
const modelVariant = "4.0.0_best_int";
// The exact compressed LSTM models used by Tesseract 7. Size and SHA-256
// come from the versioned npm package file metadata, not a mutable latest URL.
const models = [
  { lang: "eng", size: 2952873, sha256: "RbTLNGckrBd08cNvQvGCuIe82yjr5j5v/5CsQfP8/5E=" },
  { lang: "msa", size: 1177136, sha256: "Na5JC5lGLQTPTip5hdmPC6XhDKYq2xOu2gcMbxeD8Jc=" },
  { lang: "chi_sim", size: 1718768, sha256: "uKI/EMfeUAiR60WKitycxYq38kLwi30Un16a6krV23w=" },
] as const;

async function optionalFile(path: string): Promise<Buffer | undefined> {
  try { return await readFile(path); }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    return undefined;
  }
}

function verifyModel(model: typeof models[number], bytes: Buffer): Buffer {
  if (bytes.length !== model.size || createHash("sha256").update(bytes).digest("base64") !== model.sha256) {
    throw new Error("OCR model integrity mismatch: " + model.lang);
  }
  return bytes;
}

async function languageModel(model: typeof models[number]): Promise<Buffer> {
  const name = model.lang + ".traineddata.gz";
  const installed = await optionalFile(join(modules, "@tesseract.js-data", model.lang, modelVariant, name));
  if (installed) return verifyModel(model, installed);
  const destination = join(cache, name);
  const cached = await optionalFile(destination);
  if (cached) return verifyModel(model, cached);
  // Build-time provisioning only. Download precisely the pinned 5.85 MB
  // of compressed language data, without the much larger legacy models.
  const response = await fetch(
    `https://unpkg.com/@tesseract.js-data/${model.lang}@${modelVersion}/${modelVariant}/${name}`,
    { redirect: "error", signal: AbortSignal.timeout(30_000) },
  );
  if (!response.ok) throw new Error("Cannot provision OCR model " + model.lang + ": " + response.status);
  const bytes = verifyModel(model, Buffer.from(await response.arrayBuffer()));
  await mkdir(cache, { recursive: true });
  const temporary = destination + "." + randomUUID();
  try {
    await writeFile(temporary, bytes);
    await rename(temporary, destination);
  } finally {
    await rm(temporary, { force: true });
  }
  return bytes;
}

function replaceOnce(code: string, original: string, replacement: string): string {
  if (code.split(original).length !== 2) throw new Error("Unexpected Tesseract 7 bundle; review OCR patch");
  return code.replace(original, () => replacement);
}

function noCDN(code: string): string {
  if (/cdn\.jsdelivr\.net|unpkg\.com/i.test(code)) throw new Error("Unexpected CDN reference in OCR code");
  return code.replace(/\n\/\/# sourceMappingURL=.*(?:\n|$)/, "\n");
}

function vendorCode(file: string): string {
  return readFileSync(join(modules, "tesseract.js", "dist", file), "utf8");
}

function clientCode(): string {
  return noCDN(replaceOnce(vendorCode("tesseract.esm.min.js"),
    '"https://cdn.jsdelivr.net/npm/tesseract.js@v".concat(c,"/dist/worker.min.js")',
    JSON.stringify(ocrAssetDirectory + "worker.min.js")));
}

function workerCode(): string {
  let code = replaceOnce(vendorCode("worker.min.js"),
    '"https://cdn.jsdelivr.net/npm/tesseract.js-core@v".concat(h.substring(1))',
    '(()=>{throw Error("Missing local OCR core path")})()');
  code = replaceOnce(code,
    '"https://cdn.jsdelivr.net/npm/@tesseract.js-data/".concat(i,m?"/4.0.0_best_int":"/4.0.0")',
    '(()=>{throw Error("Missing local OCR language path")})()');
  // Preserve feature detection (relaxed SIMD, SIMD, baseline), but use
  // separate WASM files instead of the larger base64-embedded variants.
  for (const core of ["tesseract-core-lstm", "tesseract-core-simd-lstm", "tesseract-core-relaxedsimd-lstm"]) {
    code = replaceOnce(code, core + ".wasm.js", core + ".js");
  }
  // Tesseract prints "Warning: Parameter not found" through console.error for settings its models don't use; they
  // are not errors, and a normal photo import should log none.
  code = 'const dgnError=console.error;console.error=(...a)=>{if(!/^Warning: Parameter not found: /.test(String(a[0])))dgnError(...a)};' + code;
  return noCDN(code);
}

export function localOCR(): Plugin {
  const virtual = "\0dgn-local-tesseract";
  let building = false;
  for (const pkg of ["tesseract.js", "tesseract.js-core"]) {
    const metadata = JSON.parse(readFileSync(join(modules, pkg, "package.json"), "utf8")) as { version: string };
    if (metadata.version !== version) throw new Error("Review local OCR assets for " + pkg + " " + metadata.version);
  }
  let pending: Promise<Map<string, Buffer>> | undefined;
  const assets = () => pending ??= (async () => {
    const files = new Map<string, Buffer>([["worker.min.js", Buffer.from(workerCode())]]);
    for (const core of ["tesseract-core-lstm", "tesseract-core-simd-lstm", "tesseract-core-relaxedsimd-lstm"]) {
      for (const ext of [".js", ".wasm"]) {
        const name = core + ext;
        files.set(name, await readFile(join(modules, "tesseract.js-core", name)));
      }
    }
    for (const model of models) files.set(model.lang + ".traineddata.gz", await languageModel(model));
    files.set("tesseract-license.txt", await readFile(join(modules, "tesseract.js", "LICENSE.md")));
    files.set("core-license.txt", await readFile(join(modules, "tesseract.js-core", "LICENSE")));
    files.set("worker-notices.txt", await readFile(join(modules, "tesseract.js", "dist", "worker.min.js.LICENSE.txt")));
    files.set("client-notices.txt", await readFile(join(modules, "tesseract.js", "dist", "tesseract.min.js.LICENSE.txt")));
    return files;
  })();
  return {
    name: "dgn-local-ocr",
    enforce: "pre",
    config: () => ({ optimizeDeps: { exclude: ["tesseract.js"] } }),
    configResolved(config) { building = config.command === "build"; },
    resolveId(id) { return id === "tesseract.js" ? virtual : undefined; },
    load(id) { return id === virtual ? clientCode() : undefined; },
    async buildStart() {
      // Emitted files are included in the existing digest-verified shell manifest.
      if (!building) return;
      for (const [name, source] of await assets()) {
        this.emitFile({ type: "asset", fileName: ocrAssetDirectory.slice(1) + name, source });
      }
    },
    async configureServer(server) {
      const files = await assets();
      server.middlewares.use((request, response, next) => {
        const path = request.url ?? "";
        if (!path.startsWith(ocrAssetDirectory)) return next();
        const file = path.slice(ocrAssetDirectory.length);
        const bytes = files.get(file);
        if (!bytes) { response.statusCode = 404; response.end(); return; }
        response.setHeader("Content-Type", file.endsWith(".js") ? "text/javascript" :
          file.endsWith(".wasm") ? "application/wasm" : "application/octet-stream");
        response.end(bytes);
      });
    },
  };
}
