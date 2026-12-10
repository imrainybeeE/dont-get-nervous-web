/** Canonical number readings, so "forty two", "42", "empat puluh dua" and "四十二" all compare equal. Each parser looks
 *  at a run of folded words starting at `start` and returns the canonical value and how many words it used. */
export interface NumberMatch {
  /** Canonical text: digits with an optional decimal part ("2026", "3.5"), or "ord21" for ordinals. */
  value: string;
  length: number;
}

type Kind = "small" | "tens" | "hundred" | "scale";

interface Cardinal {
  value: number;
  length: number;
  lastKind: Kind;
}

const enOnes = new Map<string, number>([
  ["zero", 0], ["one", 1], ["two", 2], ["three", 3], ["four", 4], ["five", 5], ["six", 6], ["seven", 7], ["eight", 8],
  ["nine", 9], ["ten", 10], ["eleven", 11], ["twelve", 12], ["thirteen", 13], ["fourteen", 14], ["fifteen", 15],
  ["sixteen", 16], ["seventeen", 17], ["eighteen", 18], ["nineteen", 19],
]);
const enTens = new Map<string, number>([
  ["twenty", 20], ["thirty", 30], ["forty", 40], ["fifty", 50], ["sixty", 60], ["seventy", 70], ["eighty", 80], ["ninety", 90],
]);
const enScales = new Map<string, number>([["thousand", 1_000], ["million", 1_000_000], ["billion", 1_000_000_000]]);
const enOrdinals = new Map<string, number>([
  ["first", 1], ["second", 2], ["third", 3], ["fourth", 4], ["fifth", 5], ["sixth", 6], ["seventh", 7], ["eighth", 8],
  ["ninth", 9], ["tenth", 10], ["eleventh", 11], ["twelfth", 12], ["thirteenth", 13], ["fourteenth", 14],
  ["fifteenth", 15], ["sixteenth", 16], ["seventeenth", 17], ["eighteenth", 18], ["nineteenth", 19], ["twentieth", 20],
  ["thirtieth", 30], ["fortieth", 40], ["fiftieth", 50], ["sixtieth", 60], ["seventieth", 70], ["eightieth", 80],
  ["ninetieth", 90], ["hundredth", 100], ["thousandth", 1_000],
]);

const msDigits = new Map<string, number>([
  ["kosong", 0], ["sifar", 0], ["satu", 1], ["dua", 2], ["tiga", 3], ["empat", 4], ["lima", 5], ["enam", 6], ["tujuh", 7],
  ["lapan", 8], ["sembilan", 9],
]);
const msCompounds = new Map<string, number>([["sepuluh", 10], ["sebelas", 11], ["seratus", 100]]);
const msScaleSingles = new Map<string, number>([["seribu", 1_000], ["sejuta", 1_000_000]]);
const msScales = new Map<string, number>([["ribu", 1_000], ["juta", 1_000_000], ["bilion", 1_000_000_000]]);
const msOrdinals = new Map<string, number>([
  ["pertama", 1], ["kedua", 2], ["ketiga", 3], ["keempat", 4], ["kelima", 5], ["keenam", 6], ["ketujuh", 7],
  ["kelapan", 8], ["kesembilan", 9], ["kesepuluh", 10],
]);

const zhDigits = new Map<string, number>([
  ["零", 0], ["〇", 0], ["一", 1], ["二", 2], ["两", 2], ["兩", 2], ["三", 3], ["四", 4], ["五", 5], ["六", 6], ["七", 7],
  ["八", 8], ["九", 9],
]);
const zhUnits = new Map<string, number>([["十", 10], ["百", 100], ["千", 1_000]]);
const zhBigUnits = new Map<string, number>([["万", 10_000], ["萬", 10_000], ["亿", 100_000_000], ["億", 100_000_000]]);

function cardinalEnglish(words: readonly string[], start: number): Cardinal | undefined {
  let total = 0;
  let current = 0;
  let i = start;
  let last: Kind | undefined;
  let consumedEnd = start;
  while (i < words.length) {
    const w = words[i] as string;
    const following = words[i + 1];
    if (w === "a" && last === undefined && following !== undefined && (following === "hundred" || enScales.has(following))) {
      current = 1;
      last = "small";
      i += 1;
      continue;
    }
    if (w === "and" && (last === "hundred" || last === "scale") && following !== undefined && (enOnes.has(following) || enTens.has(following))) {
      i += 1;
      continue;
    }
    const one = enOnes.get(w);
    const ten = enTens.get(w);
    const scale = enScales.get(w);
    if (one !== undefined) {
      if (last === "small") break;
      if (last === "tens" && (one >= 10 || one === 0)) break;
      current += one;
      last = "small";
    } else if (ten !== undefined) {
      if (last === "small" || last === "tens") break;
      current += ten;
      last = "tens";
    } else if (w === "hundred") {
      if (last === "hundred") break;
      current = (current === 0 ? 1 : current) * 100;
      last = "hundred";
    } else if (scale !== undefined) {
      if (last === undefined && current === 0) current = 1;
      if (last === "scale") break;
      total += current * scale;
      current = 0;
      last = "scale";
    } else {
      break;
    }
    i += 1;
    consumedEnd = i;
  }
  if (last === undefined || consumedEnd <= start) return undefined;
  return { value: total + current, length: consumedEnd - start, lastKind: last };
}

/** Parses a decimal text ("2026", "3.5", "1."): the longest numeric prefix. */
function parseDecimal(text: string): { digits: bigint; scale: number } | undefined {
  const match = /^(\d+)(?:\.(\d*))?/.exec(text) ?? /^\.(\d+)/.exec(text);
  if (!match) return undefined;
  const whole = match[0].startsWith(".") ? "0" : (match[1] as string);
  const fraction = match[0].startsWith(".") ? (match[1] as string) : (match[2] ?? "");
  return { digits: BigInt(whole + fraction), scale: fraction.length };
}

/** Decimal arithmetic for `scaled`: value times an integer scale, rounded to 6 places (half up for positive values),
 *  written with no trailing zeros. */
function multiplyDecimal(value: string, scale: number): string | undefined {
  const parsed = parseDecimal(value);
  if (!parsed) return undefined;
  let digits = parsed.digits * BigInt(scale);
  let places = parsed.scale;
  if (places > 6) {
    const divisor = 10n ** BigInt(places - 6);
    const remainder = digits % divisor;
    digits = digits / divisor + (remainder * 2n >= divisor ? 1n : 0n);
    places = 6;
  }
  const text = digits.toString().padStart(places + 1, "0");
  const whole = text.slice(0, text.length - places);
  const fraction = text.slice(text.length - places).replace(/0+$/, "");
  return fraction ? `${whole}.${fraction}` : whole;
}

export const NumberWords = {
  isEnglishNumberWord(w: string): boolean {
    return enOnes.has(w) || enTens.has(w) || enScales.has(w) || w === "hundred" || enOrdinals.has(w);
  },

  english(words: readonly string[], start: number): NumberMatch | undefined {
    if (start >= words.length) return undefined;
    // "second" is far more often the unit of time or "a second chance"; only treat ordinals as numbers after a tens word.
    const first = cardinalEnglish(words, start);
    if (!first) {
      const ordinal = enOrdinals.get(words[start] as string);
      if (ordinal !== undefined && words[start] !== "second") return { value: `ord${ordinal}`, length: 1 };
      return undefined;
    }
    let value = first.value;
    let length = first.length;
    let end = start + length;

    // Ordinal tail: "twenty first" -> ord21.
    if (end < words.length) {
      const ordinal = enOrdinals.get(words[end] as string);
      if (ordinal !== undefined && ordinal < 10 && first.lastKind === "tens") return { value: `ord${value + ordinal}`, length: length + 1 };
    }

    // Year reading: "nineteen ninety nine", "twenty twenty six", "nineteen oh five".
    if (value >= 11 && value <= 29 && first.lastKind !== "scale" && first.length <= 2 && end < words.length) {
      if (words[end] === "oh" && end + 1 < words.length) {
        const digit = enOnes.get(words[end + 1] as string);
        if (digit !== undefined && digit >= 1 && digit <= 9) return { value: String(value * 100 + digit), length: length + 2 };
      }
      const second = cardinalEnglish(words, end);
      if (second && second.value >= 10 && second.value <= 99 && second.length <= 2 && second.lastKind !== "scale") {
        value = value * 100 + second.value;
        length += second.length;
        end = start + length;
        return { value: String(value), length };
      }
    }

    // Decimal: "three point one four".
    if (end + 1 < words.length && words[end] === "point") {
      let digits = "";
      let k = end + 1;
      while (k < words.length) {
        const word = words[k] as string;
        const d = enOnes.get(word) ?? (word === "oh" ? 0 : undefined);
        if (d === undefined || d >= 10) break;
        digits += String(d);
        k += 1;
      }
      if (digits !== "") return { value: `${value}.${digits}`, length: k - start };
    }
    return { value: String(value), length };
  },

  malay(words: readonly string[], start: number): NumberMatch | undefined {
    if (start >= words.length) return undefined;
    const ordinal = msOrdinals.get(words[start] as string);
    if (ordinal !== undefined) return { value: `ord${ordinal}`, length: 1 };
    let total = 0;
    let current = 0;
    let pending: number | undefined;
    let i = start;
    let used = false;
    while (i < words.length) {
      const w = words[i] as string;
      const digit = msDigits.get(w);
      const compound = msCompounds.get(w);
      const scaleSingle = msScaleSingles.get(w);
      const scale = msScales.get(w);
      if (digit !== undefined) {
        if (pending !== undefined) break;
        pending = digit;
      } else if (compound !== undefined) {
        if (pending !== undefined) break;
        current += compound;
      } else if (w === "puluh") {
        if (pending === undefined || pending <= 0) break;
        current += pending * 10;
        pending = undefined;
      } else if (w === "belas") {
        if (pending === undefined || pending <= 0) break;
        current += 10 + pending;
        pending = undefined;
      } else if (w === "ratus") {
        if (pending === undefined || pending <= 0) break;
        current += pending * 100;
        pending = undefined;
      } else if (scaleSingle !== undefined) {
        if (pending !== undefined || current !== 0) break;
        total += scaleSingle;
      } else if (scale !== undefined) {
        const base = current + (pending ?? 0);
        if (base <= 0) break;
        total += base * scale;
        current = 0;
        pending = undefined;
      } else {
        break;
      }
      used = true;
      i += 1;
    }
    if (!used) return undefined;
    let value = total + current + (pending ?? 0);
    let length = i - start;
    if (i + 1 < words.length && words[i] === "perpuluhan") {
      let digits = "";
      let k = i + 1;
      while (k < words.length) {
        const d = msDigits.get(words[k] as string);
        if (d === undefined) break;
        digits += String(d);
        k += 1;
      }
      if (digits !== "") return { value: `${value}.${digits}`, length: k - start };
    }
    if (value < 0) value = 0;
    length = Math.max(length, 1);
    return { value: String(value), length };
  },

  zhDigits,
  zhUnits,
  zhBigUnits,

  /** Scale words that multiply a written number before them ("3 million", "40 ribu"). */
  latinScales: new Map<string, number>([
    ["hundred", 100], ["thousand", 1_000], ["million", 1_000_000], ["billion", 1_000_000_000],
    ["ratus", 100], ["ribu", 1_000], ["juta", 1_000_000], ["bilion", 1_000_000_000],
  ]),
  zhScales: new Map<string, number>([
    ["十", 10], ["百", 100], ["千", 1_000], ["万", 10_000], ["萬", 10_000], ["亿", 100_000_000], ["億", 100_000_000],
  ]),

  scaled(value: string, scale: number): string | undefined {
    return multiplyDecimal(value, scale);
  },

  isChineseNumeral(c: string): boolean {
    return zhDigits.has(c) || zhUnits.has(c) || zhBigUnits.has(c);
  },

  /** Parses a run of Chinese numeral characters starting at `start`. */
  chinese(chars: readonly string[], start: number): NumberMatch | undefined {
    let end = start;
    while (end < chars.length && NumberWords.isChineseNumeral(chars[end] as string)) end += 1;
    if (end <= start) return undefined;
    const run = chars.slice(start, end);
    const hasUnits = run.some((c) => zhUnits.has(c) || zhBigUnits.has(c));

    let integerValue: string;
    if (!hasUnits) {
      integerValue = run.map((c) => String(zhDigits.get(c) ?? 0)).join("");
      if (run.length === 1) integerValue = String(zhDigits.get(run[0] as string) ?? 0);
    } else {
      let total = 0;
      let section = 0;
      let digit = 0;
      for (const c of run) {
        const d = zhDigits.get(c);
        const unit = zhUnits.get(c);
        const big = zhBigUnits.get(c);
        if (d !== undefined) {
          digit = d;
        } else if (unit !== undefined) {
          section += (digit === 0 ? 1 : digit) * unit;
          digit = 0;
        } else if (big !== undefined) {
          section += digit;
          total += (section === 0 ? 1 : section) * big;
          section = 0;
          digit = 0;
        }
      }
      integerValue = String(total + section + digit);
    }

    let length = end - start;
    if (end + 1 < chars.length && (chars[end] === "点" || chars[end] === "點") && zhDigits.has(chars[end + 1] as string)) {
      let k = end + 1;
      let digits = "";
      while (k < chars.length) {
        const d = zhDigits.get(chars[k] as string);
        if (d === undefined) break;
        digits += String(d);
        k += 1;
      }
      return { value: `${integerValue}.${digits}`, length: k - start };
    }
    length = Math.max(length, 1);
    return { value: integerValue, length };
  },
};
