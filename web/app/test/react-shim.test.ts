import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test } from "vitest";

// The app typechecks against React's types but runs on Preact's compat layer, so a React-only API compiles and
// then fails in the browser. Every value the app imports from React must exist in the shim.
test("every value the app imports from react or react-dom exists at runtime", async () => {
  const shim: Record<string, unknown> = await import(new URL("../react.js", import.meta.url).href);
  const source = new URL("../src/", import.meta.url).pathname;
  const files = (readdirSync(source, { recursive: true }) as string[]).filter(name => /\.tsx?$/.test(name));
  const missing: string[] = [];
  let checked = 0;
  for (const name of files) {
    const text = readFileSync(join(source, name), "utf8");
    for (const [, kind, names] of text.matchAll(/^import (type )?\{([^}]*)\} from "react(?:-dom)?";/gm)) {
      if (kind || !names) continue;
      for (const part of names.split(",").map(item => item.trim()).filter(Boolean)) {
        if (part.startsWith("type ")) continue;
        const imported = part.split(/\s+as\s+/)[0]!;
        checked++;
        if (!(imported in shim)) missing.push(`${name}: ${imported}`);
      }
    }
  }
  expect(checked).toBeGreaterThan(50);
  expect(missing).toEqual([]);
});
