import type { ScriptDocument, ScriptToken } from "../ScriptModel/index.ts";
import { canonical, graphemes, isIdeographic, isLetter, isNumber, fullLowercased } from "../Support/Text.ts";

/** Words from the script the recogniser is likely to get wrong unless told to expect them. */
export const ContextualStrings = {
  from(document: ScriptDocument, limit = 100): string[] {
    const sentenceStarts = new Set(document.sentences.map((s) => s.tokenRange.lowerBound));
    const seen = new Set<string>();
    const result: string[] = [];
    for (const token of document.tokens) {
      if (result.length >= limit) break;
      if (!isHard(token, sentenceStarts.has(token.index))) continue;
      const key = canonical(fullLowercased(token.text));
      if (!seen.has(key)) {
        seen.add(key);
        result.push(token.text);
      }
    }
    return result;
  },
};

function isHard(token: ScriptToken, atSentenceStart: boolean): boolean {
  const characters = graphemes(token.text);
  const letters = characters.filter(isLetter);
  if (letters.length === 0) return false;

  if (characters.some(isIdeographic)) {
    const isNumberWord = characters.every((c) => chineseNumerals.has(c));
    return token.isContentWord && characters.length >= 2 && !isNumberWord;
  }
  const first = characters[0];
  const isName = first !== undefined && isUppercase(first) && !atSentenceStart && letters.length >= 2;
  const isMixedCase = characters.slice(1).some(isUppercase);
  const isAlphanumeric = characters.some(isNumber);
  const isLongContentWord = token.isContentWord && letters.length >= 8;
  return isName || isMixedCase || isAlphanumeric || isLongContentWord;
}

const chineseNumerals = new Set(graphemes("零〇一二三四五六七八九十百千万亿两"));

/** `isUppercase`: a single Uppercase scalar, or a cased character its uppercase mapping leaves
 *  unchanged. */
function isUppercase(character: string): boolean {
  const singleScalar = [...character].length === 1;
  if (singleScalar && /\p{Uppercase}/u.test(character)) return true;
  if (character !== character.toUpperCase()) return false;
  return (singleScalar && /\p{Cased}/u.test(character)) || character !== character.toLowerCase();
}
