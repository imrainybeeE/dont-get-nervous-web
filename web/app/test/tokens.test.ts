import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { colorRoles, contrastProblems, cssVariable, quietDesk, type Palette } from "../src/theme/themes.ts";

const css = readFileSync(new URL("../src/theme/tokens.css", import.meta.url), "utf8");

/** The colour roles one block of tokens.css sets, read straight from the file so the CSS stays the only source. */
function palette(selector: string): Palette {
  const start = css.indexOf(`${selector} {\n  color-scheme`);
  expect(start, `tokens.css has a "${selector}" colour block`).toBeGreaterThanOrEqual(0);
  const block = css.slice(start, css.indexOf("\n}", start));
  const entries = colorRoles.map((role) => {
    const match = new RegExp(`${cssVariable(role)}:\\s*(#[0-9a-fA-F]{6});`).exec(block);
    expect(match, `${selector} sets ${cssVariable(role)}`).not.toBeNull();
    return [role, match![1]!];
  });
  return Object.fromEntries(entries) as Palette;
}

describe("design tokens", () => {
  it("Quiet desk in themes.ts is exactly tokens.css", () => {
    expect(quietDesk.light).toEqual(palette(":root"));
    expect(quietDesk.dark).toEqual(palette(':root[data-scheme="dark"]'));
  });

  it("Quiet desk is readable in both schemes", () => {
    expect(contrastProblems({ light: palette(":root"), dark: palette(':root[data-scheme="dark"]') })).toEqual([]);
  });

  it("sets every colour role in both schemes", () => {
    expect(Object.keys(palette(":root"))).toEqual([...colorRoles]);
    expect(Object.keys(palette(':root[data-scheme="dark"]'))).toEqual([...colorRoles]);
  });
});
