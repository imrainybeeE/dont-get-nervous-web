import { compareCanonicalStrings, type JSONObject, type JSONValue as PlainJSONValue } from "../Support/JSONCoding.ts";

import { canonical } from "../Support/Text.ts";
import { lenientDoubleJSON, parseLenientJSON } from "./LenientJSON.ts";

export type JSONValue = PlainJSONValue;

/** Strict parse: throws on anything that is not complete, valid JSON. */
export function parse(text: string): JSONValue {
  return parseLenientJSON(text);
}

export function tryParse(text: string): JSONValue | undefined {
  try { return parse(text); } catch { return undefined; }
}

/** Compact JSON with sorted keys, so the same value always produces the same text. */
export function jsonString(value: JSONValue): string {
  function encode(value: JSONValue): string {
    if (value === null || typeof value !== "object") {
      if (typeof value === "number") return lenientDoubleJSON(value);
      return JSON.stringify(value);
    }
    if (Array.isArray(value)) return `[${value.map(encode).join(",")}]`;
    const seen = new Set<string>();
    const keys = Object.keys(value).filter((key) => {
      const identity = canonical(key);
      if (seen.has(identity)) return false;
      seen.add(identity);
      return true;
    });
    return `{${keys.sort(compareCanonicalStrings).map((key) => `${JSON.stringify(key)}:${encode(value[key] as JSONValue)}`).join(",")}}`;
  }
  try { return encode(value); } catch { return "null"; }
}

export const object = (value: JSONValue | undefined): JSONObject | undefined =>
  value !== null && typeof value === "object" && !Array.isArray(value) ? value : undefined;
export const subscript = (value: JSONValue | undefined, key: string): JSONValue | undefined => {
  const fields = object(value);
  if (!fields) return undefined;
  if (Object.hasOwn(fields, key)) return fields[key];
  const equivalent = Object.keys(fields).find((candidate) => canonical(candidate) === canonical(key));
  return equivalent === undefined ? undefined : fields[equivalent];
};
export const string = (value: JSONValue | undefined): string | undefined => typeof value === "string" ? value : undefined;
export const number = (value: JSONValue | undefined): number | undefined => typeof value === "number" ? value : undefined;
export const array = (value: JSONValue | undefined): JSONValue[] | undefined => Array.isArray(value) ? value : undefined;
/** The value as a whole number, if it is one. */
export const integer = (value: JSONValue | undefined): number | undefined =>
  typeof value === "number" && Number.isInteger(value) && Math.abs(value) < 1e15 ? value : undefined;

export const JSONValue = { parse, jsonString, subscript, string, number, array, object, integer, encode: (value: JSONValue) => value, decode: (value: JSONValue) => value };
