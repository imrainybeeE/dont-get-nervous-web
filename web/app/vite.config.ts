import react from "@vitejs/plugin-react";
import { readFileSync } from "node:fs";
import { defineConfig } from "vite";
import { offlineShell } from "./pwa/build.ts";
import { localOCR } from "./pwa/ocr-assets.ts";

const https = process.env.DGN_TLS_CERT && process.env.DGN_TLS_KEY
  ? { cert: readFileSync(process.env.DGN_TLS_CERT), key: readFileSync(process.env.DGN_TLS_KEY) }
  : undefined;

export default defineConfig({
  root: new URL(".", import.meta.url).pathname,
  plugins: [react(), localOCR(), offlineShell()],
  build: { outDir: "../dist-app", emptyOutDir: true, target: "es2023" },
  server: { https, port: 5173, strictPort: false, fs: { allow: [new URL("../..", import.meta.url).pathname] } },
  preview: {
    https,
    // Use the deployment policy verbatim. Vite serves all preview files with
    // no-cache; the host applies the path-specific caching rules in _headers.
    headers: {
      ...Object.fromEntries(
        readFileSync(new URL("./public/_headers", import.meta.url), "utf8")
          .split(/\r?\n\r?\n/u)[0]?.split(/\r?\n/u).slice(1).map(line => {
            const separator = line.indexOf(":");
            return [line.slice(0, separator).trim(), line.slice(separator + 1).trim()];
          }) ?? [],
      ),
      // Preview-only workaround: Vite treats every .gz file as HTTP-encoded
      // gzip, including the OCR files which must retain their gzip bytes.
      // preview.headers is global; production lets the host set its actual
      // transport encoding and requests no transformation of the models.
      "Content-Encoding": "identity",
    },
  },
});
