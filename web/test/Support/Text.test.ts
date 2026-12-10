import { expect, test } from "vitest";
import { trimmingWhitespaces, trimmingWhitespacesAndNewlines } from "../../src/Support/Text.ts";

// Measured: whitespace is General Category Zs, tab and U+200B ZERO WIDTH SPACE.
test("whitespace includes zero width space", () => {
  expect(trimmingWhitespaces("​\t　 a ​")).toBe("a");
  expect(trimmingWhitespacesAndNewlines("​\n a ")).toBe("a");
  expect(trimmingWhitespaces("‌ a")).toBe("‌ a");
});
