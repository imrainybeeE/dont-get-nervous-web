// How often the web's English content words (a measured word list, src/ScriptModel/EnglishLexicon.ts) agree with
// The tagger's reading, on real speech scripts: the public pitches and, when present, the private recording's script.
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { expect, test } from "vitest";
import { ScriptDocument } from "../../src/ScriptModel/ScriptDocument.ts";
import type { ScriptLanguage } from "../../src/ScriptModel/Script.ts";

const root = new URL("../../fixtures/", import.meta.url);
const files = [
  ...(existsSync(new URL("tracking/", root)) ? readdirSync(new URL("tracking/", root)).map((f) => `tracking/${f}`) : []),
  "private/tracking-tear-the-paper.json",
].filter((file) => existsSync(new URL(file, root)));

interface Fixture {
  language: ScriptLanguage;
  script: string;
  contentWords: boolean[];
}

test.skipIf(files.length === 0)("English content words agree with the recorded flags on at least 99% of real script words", () => {
  for (const file of files) {
    const fixture = JSON.parse(readFileSync(new URL(file, root), "utf8")) as Fixture;
    if (fixture.language !== "en") continue;
    const document = new ScriptDocument(fixture.script, fixture.language);
    expect(document.tokens.length, file).toBe(fixture.contentWords.length);
    const differing = document.tokens.filter((token, i) => token.isContentWord !== fixture.contentWords[i]);
    const agreement = 1 - differing.length / document.tokens.length;
    expect(agreement, `${file}: ${differing.map((t) => `${t.text}#${t.index}`).join(", ")}`).toBeGreaterThanOrEqual(0.99);
  }
});
