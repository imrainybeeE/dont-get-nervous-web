// ScriptModel: scripts, their parsed structure, and the units the trackers compare.
// Words come from Intl.Segmenter (WordTokenizer, ScriptDocument); English content words from a measured word list
// (EnglishLexicon.ts); Chinese readings from a generated table (HanTable.generated.ts).
export { Script, ScriptLanguage, ScriptRevision, Strictness } from "./Script.ts";
export { WordTokenizer, type WordSpan } from "./WordTokenizer.ts";
export {
  ScriptDocument,
  isFunctionWord,
  type ScriptParagraph,
  type ScriptSection,
  type ScriptSentence,
  type ScriptToken,
} from "./ScriptDocument.ts";
export { HanReading, MatchUnit, Unitizer, type MatchUnitKind } from "./MatchUnit.ts";
export { TokenRemap } from "./TokenRemap.ts";
