import { mkdtemp, readdir, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "vite";
import { expect, test } from "vitest";

const src = fileURLToPath(new URL("../src/", import.meta.url));
const stylesheets = (code: string) => [...code.matchAll(/^import\s+"([^"]+)";/gm)].map(match => match[1]!)
  .filter(path => path.endsWith(".css") || !path.startsWith("."));
const key = (from: string, path: string) => path.startsWith(".") ? resolve(dirname(from), path) : path;

test("every stylesheet a release uses loads with the first page, in styles.ts's order", async () => {
  const outDir = await mkdtemp(join(tmpdir(), "dgn-styles-"));
  const shipped = new Set<string>();
  const previous = process.env.NODE_ENV;
  process.env.NODE_ENV = "production";
  try {
    await build({
      configFile: fileURLToPath(new URL("../vite.config.ts", import.meta.url)), logLevel: "error", build: { outDir },
      plugins: [{ name: "shipped-modules", generateBundle(_, bundle) {
        for (const chunk of Object.values(bundle)) if (chunk.type === "chunk") for (const id of chunk.moduleIds) if (id.startsWith(src)) shipped.add(id);
      } }],
    });
    const sheets = (await readdir(join(outDir, "assets"))).filter(name => name.endsWith(".css"));
    expect(sheets).toHaveLength(1);
    expect(await readFile(join(outDir, "index.html"), "utf8")).toContain(`/assets/${sheets[0]}`);
  } finally {
    if (previous === undefined) delete process.env.NODE_ENV; else process.env.NODE_ENV = previous;
    await rm(outDir, { recursive: true, force: true });
  }
  const main = await readFile(join(src, "main.tsx"), "utf8");
  expect(/^import\s.*$/m.exec(main)?.[0], "styles.ts must be main.tsx's first import, so its order is the cascade's").toBe('import "./styles.ts";');
  const styles = join(src, "styles.ts");
  const listed = new Set(stylesheets(await readFile(styles, "utf8")).map(path => key(styles, path)));
  const missing: string[] = [];
  for (const file of [...shipped].filter(id => /\.tsx?$/.test(id))) {
    for (const path of stylesheets(await readFile(file, "utf8"))) if (!listed.has(key(file, path))) missing.push(`${relative(src, file)} imports ${path}`);
  }
  expect(shipped.size).toBeGreaterThan(50);
  expect(missing, "add each to styles.ts at its place in the cascade").toEqual([]);
}, 120_000);
