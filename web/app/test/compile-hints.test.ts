import type { Rollup } from "vite";
import { describe, expect, it } from "vitest";
import { addCompileHints } from "../compileHints.ts";

describe("compile hints", () => {
  it("open each entry chunk and move its source map down a line; other chunks stay as they are", () => {
    const chunk = (fileName: string, isEntry: boolean) => ({ type: "chunk", fileName, isEntry, code: "const a=1;" });
    const map = { type: "asset", fileName: "assets/index-a.js.map", source: JSON.stringify({ version: 3, mappings: "AAAA" }) };
    const bundle = { "assets/index-a.js": chunk("assets/index-a.js", true), "assets/index-a.js.map": map,
      "assets/Lazy-b.js": chunk("assets/Lazy-b.js", false) } as unknown as Rollup.OutputBundle;
    addCompileHints(bundle);
    expect((bundle["assets/index-a.js"] as Rollup.OutputChunk).code).toBe("//# allFunctionsCalledOnLoad\nconst a=1;");
    expect(JSON.parse(String((bundle["assets/index-a.js.map"] as Rollup.OutputAsset).source))).toEqual({ version: 3, mappings: ";AAAA" });
    expect((bundle["assets/Lazy-b.js"] as Rollup.OutputChunk).code).toBe("const a=1;");
  });
});
