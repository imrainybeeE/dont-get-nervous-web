import { canonical } from "../Support/Text.ts";
import type { JSONObject, JSONValue } from "../Support/JSONCoding.ts";

/** A lenient JSON dialect: a leading UTF-8 BOM,
 * trailing commas, first duplicate key wins, and finite Double values. */
export function parseLenientJSON(input: string): JSONValue {
  let index = input.startsWith("\uFEFF") ? 1 : 0;
  const whitespace = /[\t\n\r ]*/y;
  const stringToken = /"(?:[^"\\\u0000-\u001f]|\\(?:["\\/bfnrt]|u[0-9a-fA-F]{4}))*"/y;
  const numberToken = /-?(?:0|[1-9][0-9]*)(?:\.[0-9]+)?(?:[eE][+-]?[0-9]+)?/y;
  const fail = (): never => { throw new SyntaxError("Invalid JSON at " + index); };
  const token = (pattern: RegExp): string | undefined => {
    pattern.lastIndex = index;
    const match = pattern.exec(input);
    if (!match) return undefined;
    index = pattern.lastIndex;
    return match[0];
  };
  const skip = () => { token(whitespace); };
  const take = (character: string): boolean => {
    skip();
    if (input[index] !== character) return false;
    index++;
    return true;
  };
  const readString = (validate = true): string => {
    const raw = token(stringToken);
    if (raw === undefined) return fail();
    const value = JSON.parse(raw) as string;
    if (validate && !value.isWellFormed()) return fail();
    return value;
  };
  const read = (validate = true): JSONValue => {
    skip();
    if (input[index] === '"') return readString(validate);
    if (take("{")) {
      const result: JSONObject = {};
      const keys = new Set<string>();
      if (take("}")) return result;
      do {
        skip();
        const key = readString(validate);
        if (!take(":")) return fail();
        const identity = canonical(key);
        // The decoder skips decoding subsequent duplicate values, but the
        // scanner still requires their JSON syntax to be complete.
        const value = read(validate && !keys.has(identity));
        if (!keys.has(identity)) {
          keys.add(identity);
          Object.defineProperty(result, key, { value, enumerable: true, configurable: true, writable: true });
        }
        if (take("}")) return result;
        if (!take(",")) return fail();
        if (take("}")) return result;
      } while (true);
    }
    if (take("[")) {
      const result: JSONValue[] = [];
      if (take("]")) return result;
      do {
        result.push(read(validate));
        if (take("]")) return result;
        if (!take(",")) return fail();
        if (take("]")) return result;
      } while (true);
    }
    for (const [literal, value] of [["true", true], ["false", false], ["null", null]] as const) {
      if (input.startsWith(literal, index)) {
        index += literal.length;
        return value;
      }
    }
    const raw = token(numberToken);
    if (raw === undefined) return fail();
    const value = Number(raw);
    if (validate && (!Number.isFinite(value) || (value === 0 && /[1-9]/.test(raw.split(/[eE]/)[0] ?? "")))) return fail();
    return value;
  };
  const result = read();
  skip();
  if (index !== input.length) return fail();
  return result;
}

/** A number's JSON spelling: shortest round-trip digits, signed zero and
 * a two-digit exponent (scientific notation outside exponents -4 to 15). */
export function lenientDoubleJSON(value: number): string {
  if (!Number.isFinite(value)) throw new RangeError("Number out of range");
  if (Object.is(value, -0)) return "-0";
  if (value !== 0 && (Math.abs(value) < 1e-4 || Math.abs(value) >= 1e16)) {
    return value.toExponential().replace(/e([+-])(\d)$/, "e$10$2");
  }
  return String(value);
}

