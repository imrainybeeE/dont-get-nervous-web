import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import type { Plugin } from "vite";

const publicFiles = ["manifest.webmanifest", "icon.svg", "icon-192.png", "icon-512.png", "apple-touch-icon.png"];

export function offlineShell(): Plugin {
  return {
    name: "dgn-offline-shell",
    apply: "build",
    enforce: "post",
    buildStart() {
      this.emitFile({ type: "chunk", id: fileURLToPath(new URL("./worker.ts", import.meta.url)), fileName: "sw.js" });
    },
    writeBundle(options, bundle) {
      const worker = bundle["sw.js"];
      if (!worker || worker.type !== "chunk" || worker.imports.length || worker.dynamicImports.length) {
        throw new Error("Expected a self-contained service worker");
      }
      // Rolldown can still rewrite chunk references after generateBundle.
      // Hash the actual final output bytes, including lazy OCR/PDF chunks.
      if (!options.dir) throw new Error("Expected an app output directory");
      const workerPath = join(options.dir, "sw.js");
      const workerCode = readFileSync(workerPath, "utf8");
      const hash = createHash("sha256").update(workerCode);
      const files = Object.keys(bundle).filter(name => name !== "sw.js" && !name.endsWith(".map")).sort();
      const digests: Record<string, string> = {};
      const record = (name: string, bytes: string | Uint8Array) => {
        const digest = createHash("sha256").update(bytes).digest("hex");
        digests["/" + name] = digest;
        hash.update(name).update(digest);
      };
      if (!files.includes("index.html")) throw new Error("Missing built app shell");
      for (const name of files) {
        record(name, readFileSync(join(options.dir, name)));
      }
      for (const name of publicFiles) {
        record(name, readFileSync(join(options.dir, name)));
        files.push(name);
      }
      // Hosts serve these headers (the CSP among them) with the shell. A change to
      // them alone must still be a new release, so cached copies are replaced.
      hash.update("_headers").update(readFileSync(join(options.dir, "_headers")));
      writeFileSync(workerPath, "const __DGN_BUILD__ = " + JSON.stringify({
        version: hash.digest("hex").slice(0, 24),
        files: files.map(name => "/" + name),
        digests,
      }) + ";\n" + workerCode);
    },
  };
}
