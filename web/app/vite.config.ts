import prefresh from "@prefresh/vite";
import { readFileSync } from "node:fs";
import { defineConfig, type Plugin } from "vite";
import { compileHints } from "./compileHints.ts";
import { offlineShell } from "./pwa/build.ts";
import { localOCR } from "./pwa/ocr-assets.ts";
import { reactAliases } from "./reactAliases.ts";

const https = process.env.DGN_TLS_CERT && process.env.DGN_TLS_KEY
  ? { cert: readFileSync(process.env.DGN_TLS_CERT), key: readFileSync(process.env.DGN_TLS_KEY) }
  : undefined;

const coreSources = new URL("../src/", import.meta.url).pathname;

// prefresh skips its runtime when hot reload is off (the capture scripts' servers) but still turns on the JSX
// transform that calls it, so every component would throw.
const refreshOnlyWithHMR: Plugin = {
  name: "refresh-only-with-hmr",
  config: config => config.server?.hmr === false ? { oxc: { jsx: { refresh: false } } } : undefined,
};

export default defineConfig({
  root: new URL(".", import.meta.url).pathname,
  plugins: [await prefresh(), refreshOnlyWithHMR, compileHints, localOCR(), offlineShell()],
  // The app is written against React and runs on Preact (react.js); prefresh is Preact's hot reload.
  resolve: { alias: reactAliases },
  oxc: { jsx: { runtime: "automatic", importSource: "react" } },
  build: {
    outDir: "../dist-app", emptyOutDir: true, target: "es2023",
    // web/src modules only declare things, so one Home imports from a module's index.ts must not pull
    // that module's other files into the first page's code (the coach, rehearsal and sync code load later).
    rolldownOptions: { treeshake: { moduleSideEffects: id => !id.startsWith(coreSources) } },
  },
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
