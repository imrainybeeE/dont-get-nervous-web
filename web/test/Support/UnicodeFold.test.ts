import { readFileSync } from "node:fs";
import { expect, test } from "vitest";
import { fold } from "../../src/Support/Text.ts";

const fixtures = JSON.parse(readFileSync(new URL("../../fixtures/unicode-fold.json", import.meta.url), "utf8")) as {
  input: string; folded: string;
}[];

for (const { input, folded } of fixtures) {
  test(`fold ${JSON.stringify(input)}`, () => {
    expect(fold(input)).toBe(folded);
  });
}
