import { expect, test } from "vitest";
import { decodeData, decodeDate, encodeDate } from "../../src/Support/JSONCoding.ts";

test("date encoding subtracts reference before dividing", () => {
  expect(encodeDate(new Date("2026-12-10T09:30:00.123Z"))).toBe(818587800.123);
});

test.each(["Y Q==", "YQ", "YQ=", "YQ==\n", "YQ==="])("invalid base 64 is rejected (%j)", (value) => {
  expect(() => decodeData(value)).toThrow();
});

test("millisecond date round trips without losing a millisecond", () => {
  const date = new Date("2026-12-11T00:00:00.002Z");
  expect(decodeDate(encodeDate(date)).getTime()).toBe(date.getTime());
});
