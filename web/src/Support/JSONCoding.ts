// The wire format. Records sync through Google Drive as this JSON, so every type the app
// persisted encodes here to the wire JSON, and decodes what any device
// wrote. Rules:
// - record: object keyed by property name; an undefined optional is left out; missing or null decodes as undefined.
// - enum with a string value: the string. Enum with fields: {"<case>": {"<field>": value}}, positional
//   fields as "_0", "_1"; a case without fields is {"<case>": {}}.
// - Date: seconds since 2001-01-01T00:00:00Z, a Double.
// - Bytes: base64 text. UUID: uppercase text. Range: [lowerBound, upperBound]. Set: an array.
// - Map with string or integer keys: an object (integer keys as text); any other key type: [key, value, key, value...].
import type { Range } from "./Range.ts";

export type JSONValue = null | boolean | number | string | JSONValue[] | { [key: string]: JSONValue };
export type JSONObject = { [key: string]: JSONValue };

/** Seconds between 1970-01-01 and the wire format's epoch, 2001-01-01. */
const referenceDateOffset = 978_307_200;

export class DecodingError extends Error {
  readonly path: string;
  constructor(path: string, message: string) {
    super(`${path || "value"}: ${message}`);
    this.name = "DecodingError";
    this.path = path;
  }
}

// Readers

export function asObject(value: unknown, path = ""): JSONObject {
  if (typeof value !== "object" || value === null || Array.isArray(value)) throw new DecodingError(path, "expected an object");
  return value as JSONObject;
}

export function asArray(value: unknown, path = ""): JSONValue[] {
  if (!Array.isArray(value)) throw new DecodingError(path, "expected an array");
  return value as JSONValue[];
}

export function asString(value: unknown, path = ""): string {
  if (typeof value !== "string") throw new DecodingError(path, "expected a string");
  return value;
}

export function asNumber(value: unknown, path = ""): number {
  if (typeof value !== "number" || !Number.isFinite(value)) throw new DecodingError(path, "expected a number");
  return value;
}

/** A 64-bit integer. A JavaScript number holds integers exactly only up to 2^53, so larger ones (which JSON.parse
 *  has already rounded) are rejected rather than silently changed; the format rejects anything past 64 bits. */
export function asInt(value: unknown, path = ""): number {
  const number = asNumber(value, path);
  if (!Number.isSafeInteger(number)) throw new DecodingError(path, "expected an integer");
  return number;
}

export function asBool(value: unknown, path = ""): boolean {
  if (typeof value !== "boolean") throw new DecodingError(path, "expected a boolean");
  return value;
}

/** A required key. */
export function field(object: JSONObject, key: string, path = ""): JSONValue {
  const value = object[key];
  if (value === undefined) throw new DecodingError(join(path, key), "missing");
  return value;
}

/** An optional key: missing or null is undefined. */
export function optionalField<T>(object: JSONObject, key: string, read: (value: JSONValue, path: string) => T, path = ""): T | undefined {
  const value = object[key];
  return value === undefined || value === null ? undefined : read(value, join(path, key));
}

export function requiredField<T>(object: JSONObject, key: string, read: (value: JSONValue, path: string) => T, path = ""): T {
  return read(field(object, key, path), join(path, key));
}

export const join = (path: string, key: string | number): string => (path ? `${path}.${key}` : String(key));

// Dates, data and UUIDs

export function encodeDate(date: Date): number {
  return (date.getTime() - referenceDateOffset * 1000) / 1000;
}

export function decodeDate(value: unknown, path = ""): Date {
  return new Date(asNumber(value, path) * 1000 + referenceDateOffset * 1000);
}

/** Wire dates keep sub-millisecond precision that a JS Date drops, so decoders keep the wire seconds next to the
 *  Date (`<field>ReferenceSeconds`). Encoding returns those seconds while the Date still names the same millisecond, so
 *  an untouched value round-trips exactly; a Date replaced within that same millisecond keeps them too (under 1 ms). */
export function encodePreciseDate(date: Date, seconds: number | undefined): number {
  if (seconds !== undefined && Object.is(date.getTime(), decodeDate(seconds).getTime())) return seconds;
  return encodeDate(date);
}

let lastPreciseNow = -Infinity;
/** Now as a wire date: seconds since 2001 with sub-millisecond precision, and strictly increasing within
 *  this page, so records made in the same millisecond keep their order. The milliseconds come from the wall clock;
 *  only the fraction comes from `performance.now()`, whose clock stops while the computer sleeps. */
export function preciseNow(): { date: Date; seconds: number } {
  const fraction = performance.now() % 1;
  let seconds = (Date.now() + fraction - referenceDateOffset * 1000) / 1000;
  if (seconds <= lastPreciseNow) seconds = lastPreciseNow + 1e-6;
  lastPreciseNow = seconds;
  return { date: decodeDate(seconds), seconds };
}

/** Compare persisted dates using their wire seconds when available, rather than their truncated Date views. */
export function comparePreciseDates(a: Date, aSeconds: number | undefined, b: Date, bSeconds: number | undefined): number {
  return encodePreciseDate(a, aSeconds) - encodePreciseDate(b, bSeconds);
}

export function encodeRange(r: Range): [number, number] {
  return [r.lowerBound, r.upperBound];
}

/** A range reads the first two elements of the array and ignores any after them. */
export function decodeRange(value: unknown, path = ""): Range {
  const pair = asArray(value, path);
  if (pair.length < 2) throw new DecodingError(path, "expected [lowerBound, upperBound]");
  const lowerBound = asInt(pair[0], join(path, 0));
  const upperBound = asInt(pair[1], join(path, 1));
  if (upperBound < lowerBound) throw new DecodingError(path, "range with upperBound < lowerBound");
  return { lowerBound, upperBound };
}

export function encodeData(bytes: Uint8Array): string {
  let binary = "";
  for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(binary);
}

export function decodeData(value: unknown, path = ""): Uint8Array {
  let binary: string;
  try {
    const text = asString(value, path);
    // The standard alphabet and complete padded groups are required; atob ignores whitespace and padding.
    if (text.length % 4 !== 0 || /[^A-Za-z0-9+/=]/.test(text) || !/^[A-Za-z0-9+/]*={0,2}$/.test(text)) {
      throw new DecodingError(path, "expected base64 data");
    }
    binary = atob(text);
  } catch {
    throw new DecodingError(path, "expected base64 data");
  }
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

// Enums with payloads

export function encodeCase(name: string, values: JSONObject = {}): JSONObject {
  return { [name]: values };
}

/** The case name and its values object. Keys that name no case are ignored and
 *  exactly one known case must be present; pass the type's case names. */
export function decodeCase(value: unknown, path = "", cases?: readonly string[]): [name: string, values: JSONObject, path: string] {
  const object = asObject(value, path);
  const keys = Object.keys(object).filter((key) => cases === undefined || cases.includes(key));
  if (keys.length !== 1) throw new DecodingError(path, "expected exactly one enum case");
  const name = keys[0] as string;
  return [name, asObject(object[name], join(path, name)), join(path, name)];
}

export function decodeRawValue<T extends string>(value: unknown, cases: readonly T[], path = ""): T {
  const raw = asString(value, path);
  if (!(cases as readonly string[]).includes(raw)) throw new DecodingError(path, `unknown case "${raw}"`);
  return raw as T;
}

// Text and bytes

/** Encoding with sorted keys: keys in Unicode scalar order (which matches UTF-16 order outside
 *  surrogates) and "/" escaped. */
export function encodeJSON(value: JSONValue): string {
  if (value === null || typeof value !== "object") {
    if (typeof value === "number" && !Number.isFinite(value)) throw new Error("Cannot encode a non-finite number");
    // The wire format keeps the sign of negative zero; JSON.stringify drops it.
    if (typeof value === "number" && Object.is(value, -0)) return "-0";
    return JSON.stringify(value).replaceAll("/", "\\/");
  }
  if (Array.isArray(value)) return `[${value.map(encodeJSON).join(",")}]`;
  const keys = Object.keys(value).filter((key) => value[key] !== undefined).sort(compareCanonicalStrings);
  return `{${keys.map((key) => `${encodeJSON(key)}:${encodeJSON(value[key] as JSONValue)}`).join(",")}}`;
}

export function compareCanonicalStrings(a: string, b: string): number {
  const x = [...a].map((c) => c.codePointAt(0) as number);
  const y = [...b].map((c) => c.codePointAt(0) as number);
  for (let i = 0; i < Math.min(x.length, y.length); i++) {
    if (x[i] !== y[i]) return (x[i] as number) - (y[i] as number);
  }
  return x.length - y.length;
}

export function encodeJSONBytes(value: JSONValue): Uint8Array {
  return new TextEncoder().encode(encodeJSON(value));
}

export function decodeJSONBytes(bytes: Uint8Array, path = ""): JSONValue {
  try {
    return JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes)) as JSONValue;
  } catch {
    throw new DecodingError(path, "expected JSON");
  }
}
