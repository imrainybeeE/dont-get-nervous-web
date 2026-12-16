import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, test } from "vitest";
import { durationMs } from "../src/motion/duration.ts";

const style = (value: string) => ({ getPropertyValue: () => value }) as unknown as CSSStyleDeclaration;

test("a duration token reads in milliseconds whether the build wrote ms or s", () => {
  expect(durationMs(style(" 583ms"), "--d")).toBe(583);
  expect(durationMs(style(".583s"), "--d")).toBe(583);
  expect(durationMs(style("0s"), "--d")).toBe(0);
  expect(durationMs(style(""), "--d")).toBeNaN();
});

test("no source reads a duration token with a bare parseFloat, which the minified build's seconds break", () => {
  const src = fileURLToPath(new URL("../src/", import.meta.url));
  const files = readdirSync(src, { recursive: true, encoding: "utf8" }).filter(file => /\.tsx?$/.test(file));
  const offenders = files.filter(file => /parseFloat\([^;]*getPropertyValue\("--duration-/.test(readFileSync(join(src, file), "utf8")));
  expect(offenders).toEqual([]);
});
