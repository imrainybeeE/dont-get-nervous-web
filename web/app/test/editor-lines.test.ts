import { expect, test } from "vitest";
import { lineAt, lineKinds, offsetOf } from "../src/editor/lines.ts";
import { ScriptDocument } from "../../src/ScriptModel/index.ts";
import { Script } from "../../src/ScriptModel/index.ts";

test("a heading is the first line of a block starting with #, as the script model reads it", () => {
  const text = "# Opening\n\nGood morning.\n#2 is a number here\n\n  ## Close\nThank you.\n\n";
  expect(lineKinds(text.split("\n"))).toEqual(["heading", "blank", "text", "text", "blank", "heading", "text", "blank", "blank"]);
  const document = new ScriptDocument(Script.make({ title: "t", body: text, language: "en" }));
  expect(document.sections.map(section => section.title)).toEqual(["Opening", "Close"]);
});

test("offsets and line positions round-trip, and past the end lands at the end", () => {
  const lines = ["# A", "", "Hello there", "x"];
  for (let offset = 0; offset <= lines.join("\n").length; offset++) {
    const { line, column } = lineAt(lines, offset);
    expect(offsetOf(lines, line, column)).toBe(offset);
  }
  expect(lineAt(lines, 999)).toEqual({ line: 3, column: 1 });
  expect(lineAt([""], 0)).toEqual({ line: 0, column: 0 });
});
