// Wire-format encoding and decoding rules.
import { describe, expect, test } from "vitest";
import { asInt, decodeDate, encodeDate, encodeJSON } from "../../src/Support/JSONCoding.ts";
import { canonical, fullLowercased } from "../../src/Support/Text.ts";

describe("JSONCoding", () => {
  test("integers outside the 64-bit range are rejected", () => {
    expect(asInt(JSON.parse("42"))).toBe(42);
    expect(() => asInt(JSON.parse("1e100"))).toThrow();
    expect(() => asInt(JSON.parse("18446744073709551616"))).toThrow();
    expect(() => asInt(JSON.parse("1.5"))).toThrow();
  });

  test("integers a JavaScript number cannot hold exactly are rejected instead of rounded", () => {
    expect(asInt(JSON.parse("9007199254740991"))).toBe(9007199254740991);
    expect(() => asInt(JSON.parse("9007199254740993"))).toThrow();
    expect(() => asInt(JSON.parse("9223372036854775807"))).toThrow();
  });

  test("negative zero keeps its sign", () => {
    expect(encodeJSON({ at: -0 })).toBe('{"at":-0}');
    expect(Object.is(JSON.parse("-0"), -0)).toBe(true);
    expect(encodeJSON({ at: 0 })).toBe('{"at":0}');
  });

  test("dates are seconds since 2001", () => {
    expect(encodeDate(new Date(Date.UTC(2001, 0, 1)))).toBe(0);
    expect(decodeDate(1).toISOString()).toBe("2001-01-01T00:00:01.000Z");
  });

  test("slashes are escaped and keys sorted", () => {
    expect(encodeJSON({ b: "a/b", a: 1 })).toBe('{"a":1,"b":"a\\/b"}');
  });
});

describe("string identity", () => {
  test("lowercased has no final-sigma rule", () => {
    expect(fullLowercased("ΟΣ")).toBe("οσ");
    expect("ΟΣ".toLowerCase()).toBe("ος");
  });

  test("canonically equivalent spellings compare equal", () => {
    expect(canonical("Café")).toBe(canonical("Café"));
  });
});

test("preciseNow follows the wall clock, not performance.now's clock", async () => {
  const { preciseNow } = await import("../../src/Support/JSONCoding.ts");
  const { vi } = await import("vitest");
  // performance.now stops while a computer sleeps, so it can fall hours behind the wall clock.
  vi.spyOn(performance, "now").mockReturnValue(5.25);
  vi.useFakeTimers({ toFake: ["Date"], now: new Date("2026-12-10T08:00:00.000Z") });
  try {
    const { date, seconds } = preciseNow();
    expect(date.toISOString()).toBe("2026-12-10T08:00:00.000Z");
    expect(seconds).toBeCloseTo(Date.parse("2026-12-10T08:00:00.000Z") / 1000 - 978_307_200 + 0.00025, 6);
  } finally {
    vi.useRealTimers();
    vi.restoreAllMocks();
  }
});
