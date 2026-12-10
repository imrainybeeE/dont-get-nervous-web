// Importing picked files in real engines: pdf.js and its worker, Word's DEFLATE, RTF and HTML, from browser Files.
import { describe, expect, test } from "vitest";
import { ScriptImporter } from "../../src/ScriptImport/index.ts";

// Text fixtures come in raw: fetching an .html file from Vite's dev server reloads the test page.
const text = import.meta.glob<string>("../ScriptImport/fixtures/export.{html,rtf}", { query: "?raw", import: "default", eager: true });

async function picked(name: string, type = ""): Promise<File> {
  const raw = text[`../ScriptImport/fixtures/${name}`];
  if (raw !== undefined) return new File([raw], name, { type });
  const response = await fetch(new URL(`../ScriptImport/fixtures/${name}`, import.meta.url));
  return new File([await response.blob()], name, { type });
}

describe("importing picked files in this engine", () => {
  test("a PDF keeps its lines and paragraphs", async () => {
    const draft = await ScriptImporter.fromFile(await picked("Recital.pdf", "application/pdf"));
    expect(draft.title).toBe("Recital");
    expect(draft.body).toBe("Good morning, everyone.\nToday I will tell you about our garden.\n\nIt started last year.\n\nThank you.");
  });

  test("Word, RTF and web pages exported from the same document read the same", async () => {
    for (const format of ["docx", "rtf", "html"]) {
      const draft = await ScriptImporter.fromFile(await picked(`export.${format}`));
      expect(draft.title, format).toBe("My speech");
      expect(draft.body, format).toBe("# My speech\n\nOur class planted a tree.");
    }
  });
});
