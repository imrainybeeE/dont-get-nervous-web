import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
// @ts-expect-error The standalone Node script has no TypeScript declarations.
import { checkTokens } from "../scripts/check-tokens.mjs";

let root: string;

function fixture(path: string, contents: string) {
  const file = join(root, path);
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, contents);
}

function check(...args: string[]) {
  const lines: string[] = [];
  const report = (line: string) => lines.push(line);
  const status: number = checkTokens(["--root", root, ...args], report, report);
  return { status, output: lines.join("\n") + "\n" };
}

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "design-tokens-"));
  mkdirSync(join(root, "app/src"), { recursive: true });
  fixture("app/scripts/token-allowlist.json", "{}");
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

describe("design token check", () => {
  it("reports CSS literals with precise source positions", () => {
    fixture("app/src/bad.css", [
      ".example {",
      "  color: #abc;",
      "  background: linear-gradient(RED, #123456, #12345678, #abcd);",
      "  color: rgb(0 0 0);",
      "  color: rgba(0, 0, 0, .5);",
      "  color: hsl(0 0% 0%);",
      "  color: hsla(0, 0%, 0%, .5);",
      "  color: oklch(.7 .1 200);",
      "  color: oklab(.7 .1 .2);",
      "  color: lab(50 0 0);",
      "  color: lch(50 0 0);",
      "  color: color(display-p3 0 0 0);",
      "  font-family: Arial, sans-serif;",
      "  transition: opacity 150ms cubic-bezier(.2, 0, .3, 1);",
      "  animation: fade .2s steps(2), other 1s linear(0, 1);",
      "  box-shadow: 0 4px 10px #abc;",
      "  text-shadow: 0 1px 2px blue;",
      "  filter: drop-shadow(0 2px 4px #abc);",
      "  z-index: 9;",
      "  border-radius: 9999px;",
      "  border-top-left-radius: 4px;",
      "  margin: 4px;",
      "  padding-inline: 1rem;",
      "  gap: 3px;",
      "  inset: 3px;",
      "  top: 3px; right: 3px; bottom: 3px; left: 3px;",
      "  font-size: 14px;",
      "  line-height: 1.5;",
      "  padding: var(--space-sm, 6px);",
      "  color: var(--ink, rebeccapurple);",
      "  font-family: var(--font-body, Arial);",
      "  border-radius: var(--radius-sm, 5px);",
      "  z-index: var(--z-menu, 2);",
      "  animation-duration: var(--duration, 1s);",
      "}",
    ].join("\n"));
    const result = check();
    expect(result.status).toBe(1);
    expect(result.output).toContain("app/src/bad.css:2:10: raw colour: #abc");
    const expected = [
      ["raw colour", ["RED", "#123456", "#12345678", "#abcd", "rgb", "rgba", "hsl", "hsla", "oklch", "oklab", "lab", "lch", "color", "rebeccapurple"]],
      ["raw font family", ["Arial", "sans-serif"]],
      ["raw duration", ["150ms", ".2s", "1s"]],
      ["raw easing", ["cubic-bezier", "steps", "linear"]],
      ["raw shadow", ["4px", "1px", "2px"]],
      ["raw z-index", ["9", "2"]],
      ["raw border radius", ["9999px", "4px", "5px"]],
      ["raw spacing", ["4px", "1rem", "3px", "6px"]],
      ["raw font-size", ["14px"]],
      ["raw line-height", ["1.5"]],
    ] as const;
    for (const [reason, values] of expected) {
      for (const value of values) expect(result.output).toContain(reason + ": " + value);
    }
    for (const line of [22, 23, 24, 25, 26, 27, 28, 29, 30, 31, 32, 33, 34]) {
      expect(result.output).toContain("app/src/bad.css:" + line + ":");
    }
  });

  it("checks React style objects, CSS templates, JSX paint and literal strings", () => {
    fixture("app/src/bad.tsx", [
      "// const fake = '#fff';",
      "const label = '汉😀'; const ink = '#abc';",
      "const tint = 'rgb(1 2 3)';",
      "const style = { color: 'red', fontFamily: 'Arial', transition: 'all 2s steps(3)',",
      "  boxShadow: '0 2px 5px blue', textShadow: '0 1px 2px red',",
      "  filter: 'drop-shadow(0 2px 4px red)', zIndex: 4, borderRadius: 8,",
      "  margin: 5, padding: '3rem', gap: 6, inset: 8, top: 4, right: 4, bottom: 4, left: 4,",
      "  fontSize: 16, lineHeight: 1.4, background: 'var(--ink, #fff)' };",
      "const element = <div style={{ padding: 10, fontSize: '14px' }}><svg fill='blue'/></div>;",
      "const sheet = css" + String.fromCharCode(96) + ".a { gap: 4px; color: red; animation-duration: 300ms; }" + String.fromCharCode(96) + ";",
      "const declarations = css" + String.fromCharCode(96) + "font-size: 12px; padding: var(--space-sm, 3px);" + String.fromCharCode(96) + ";",
      "const dynamic = css" + String.fromCharCode(96) + ".b { color: ${ink}; margin: 9px; }" + String.fromCharCode(96) + ";",
    ].join("\n"));
    const result = check();
    expect(result.status).toBe(1);
    expect(result.output).toContain("app/src/bad.tsx:2:35: raw colour: #abc");
    for (const reason of ["raw colour", "raw font family", "raw duration", "raw easing",
      "raw shadow", "raw z-index", "raw border radius", "raw spacing", "raw font-size", "raw line-height"]) {
      expect(result.output).toContain(reason);
    }
    for (const line of [3, 4, 5, 6, 7, 8, 9, 10, 11, 12]) {
      expect(result.output).toContain("app/src/bad.tsx:" + line + ":");
    }
    expect(result.output).not.toContain("app/src/bad.tsx:1:");
    expect(result.output.match(/raw colour: #fff/g)).toHaveLength(1);
  });

  it("accepts tokens, exceptions and non-value syntax; only exempts the three exact paths", () => {
    fixture("app/src/good.css", [
      "/* color: red; padding: 99px; */",
      "#abc, .red {",
      "  color: currentColor; background: transparent; outline-color: inherit;",
      "  border-color: initial; fill: unset; stroke: none;",
      "  background-image: url(#abc); content: 'red #abc';",
      "  font-family: var(--font-body), inherit;",
      "  transition: opacity var(--duration-fast) var(--ease-out);",
      "  animation: fade var(--duration-fast) var(--ease-out);",
      "  box-shadow: var(--shadow-card); text-shadow: none;",
      "  filter: drop-shadow(var(--shadow-card)); z-index: 0; z-index: -1; z-index: auto; z-index: var(--z-menu);",
      "  border-radius: 0 50% var(--radius-card);",
      "  margin: 0 1px 2px auto; padding: var(--space-sm);",
      "  gap: var(--space-sm, var(--space-xs)); inset: 0; top: 50%;",
      "  font-size: var(--text-body); line-height: var(--leading-body);",
      "}",
    ].join("\n"));
    fixture("app/src/good.tsx", "const style = { fontFamily: 'var(--font-body)', padding: 2, zIndex: -1, borderRadius: 0, gap: 'var(--space-sm)', fontSize: 'var(--text-body)', lineHeight: 'var(--leading-body)' }; const x = <div style={style}>#abc</div>;");
    fixture("app/src/theme/tokens.css", ".a { color: red; padding: 40px; }");
    fixture("app/src/theme/primitives.css", ".a { color: red; }");
    fixture("app/src/theme/themes.ts", "const value = '#abc';");
    expect(check()).toEqual({ status: 0, output: "Token check: 0 files, 0 violations; 0 over allowance, 0 stale allowances.\n" });
    fixture("app/src/nested/tokens.css", ".a { color: red; }");
    expect(check().output).toContain("app/src/nested/tokens.css:1:13: raw colour: red");
  });

  it("writes deterministic per-file allowances and rejects growth, new files and stale counts", () => {
    fixture("app/src/b.css", ".a { color: red; padding: 4px; }");
    fixture("app/src/a.ts", "const color = '#abc';");
    expect(check("--write-allowlist").status).toBe(0);
    const baseline = readFileSync(join(root, "app/scripts/token-allowlist.json"), "utf8");
    expect(JSON.parse(baseline)).toEqual({ "app/src/a.ts": 1, "app/src/b.css": 2 });
    expect(check().status).toBe(0);
    fixture("app/src/b.css", ".a { color: red; padding: 4px; gap: 6px; }");
    expect(check().output).toContain("3 violations exceeds allowance 2");
    fixture("app/src/new.css", ".a { color: red; }");
    expect(check().output).toContain("1 violations exceeds allowance 0");
    fixture("app/src/b.css", ".a { color: red; }");
    const lower = check();
    expect(lower.status).toBe(1);
    expect(lower.output).toContain("lower allowance from 2 to 1");
    rmSync(join(root, "app/src/a.ts"));
    expect(check().output).toContain("lower allowance from 1 to 0 (remove entry)");
    expect(readFileSync(join(root, "app/scripts/token-allowlist.json"), "utf8")).toBe(baseline);
  });
});
