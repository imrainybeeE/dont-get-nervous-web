import type { Plugin, Rollup } from "vite";

/** V8's explicit compile hint at the top of each entry chunk: Chromium compiles the whole chunk on a background thread
 * while it downloads, instead of each function on the main thread the first time it is called. The comment must open
 * the file, so it goes in after Vite has added its own preamble, and the source map moves down a line to match. */
export function addCompileHints(bundle: Rollup.OutputBundle): void {
  for (const chunk of Object.values(bundle)) {
    if (chunk.type !== "chunk" || !chunk.isEntry) continue;
    chunk.code = "//# allFunctionsCalledOnLoad\n" + chunk.code;
    const map = bundle[chunk.fileName + ".map"];
    if (map?.type === "asset") {
      const parsed = JSON.parse(String(map.source)) as { mappings: string };
      map.source = JSON.stringify({ ...parsed, mappings: ";" + parsed.mappings });
    }
  }
}

export const compileHints: Plugin = {
  name: "compile-hints", apply: "build", enforce: "post",
  generateBundle: { order: "post", handler: (_, bundle) => addCompileHints(bundle) },
};
