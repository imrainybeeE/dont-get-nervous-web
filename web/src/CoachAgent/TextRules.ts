import { canonical, fold, graphemes, fullLowercased } from "../Support/Text.ts";

/** A prefix check that compares complete, canonically equivalent characters. */
export function characterPrefix(text: string, prefix: string): boolean {
  const source = graphemes(canonical(text));
  return graphemes(canonical(prefix)).every((character, index) => source[index] === character);
}

/** Find nonoverlapping matches without splitting a grapheme. */
export function exactOccurrences(text: string, query: string): number {
  const source = graphemes(canonical(text));
  const needle = graphemes(canonical(query));
  if (!needle.length) return 0;
  let count = 0;
  for (let index = 0; index + needle.length <= source.length;) {
    if (needle.every((character, offset) => source[index + offset] === character)) {
      count++;
      index += needle.length;
    } else index++;
  }
  return count;
}

// A case/diacritic-insensitive search expands case folds (ß -> ss), but does not
// let a match start or end halfway through that expansion or a grapheme.
// The shared folding tables also fold width; this search does
// not. Preserve width forms while still using the shared case/diacritic fold.
function searchKey(character: string): string {
  const first = character.codePointAt(0);
  let key: string;
  if (first !== undefined && first >= 0xff01 && first <= 0xff5e) {
    const folded = fold(String.fromCodePoint(first - 0xfee0) + character.slice(1));
    key = String.fromCodePoint((folded.codePointAt(0) ?? first - 0xfee0) + 0xfee0) + folded.slice(1);
  } else if (/[\u3000\uff00-\uffef]/u.test(character)) {
    key = fullLowercased(character);
  } else {
    key = fold(character);
  }
  // Range matching ignores attached variation selectors, but an
  // isolated selector or combining mark can still match itself.
  if (/[^\p{Variation_Selector}]/u.test(key)) key = key.replace(/\p{Variation_Selector}/gu, "");
  return canonical(key);
}

export function containsFolded(text: string, query: string): boolean {
  const needle = graphemes(query).map(searchKey).join("");
  if (!needle) return false;
  let source = "";
  const boundaries = new Set([0]);
  for (const character of graphemes(text)) {
    source += searchKey(character);
    boundaries.add(source.length);
  }
  for (let index = source.indexOf(needle); index >= 0; index = source.indexOf(needle, index + 1)) {
    if (boundaries.has(index) && boundaries.has(index + needle.length)) return true;
  }
  return false;
}

