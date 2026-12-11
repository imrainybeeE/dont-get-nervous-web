import { ReportBuilder, TakeDetail, TrendBuilder, type TakeReport, type TrendReport, type TroubleSpot, type PersistentTrouble } from "../../../src/RehearsalAnalysis/index.ts";
import { ScriptDocument, type ScriptLanguage } from "../../../src/ScriptModel/index.ts";

export type { TakeDetail };
export type PaceUnit = "wordsPerMinute" | "charactersPerMinute";
/** The builder's ranking weights are implementation details, not student scores. */
export type EvidenceReport = Omit<TakeReport, "troubleSpots"> & { troubleSpots: Omit<TroubleSpot, "score">[] };
export type EvidenceTrend = Omit<TrendReport, "persistentTrouble"> & { persistentTrouble: Omit<PersistentTrouble, "totalScore">[] };

export interface SentencePosition {
  readonly sentence: number;
  readonly tokenRange: { readonly lowerBound: number; readonly upperBound: number };
  readonly text: string;
}

export interface ReportEvidence {
  readonly takeID: string;
  readonly demo: boolean | undefined;
  /** True only when positions refer to the displayed script revision. */
  readonly matchesScript: boolean;
  readonly report: EvidenceReport;
  /** said: clean words the script had hidden. When nothing was hidden (hidden 0), spoken counts the clean words said with the script on screen. */
  /** Counted in characters for Mandarin (`unit`), like its pace; in words otherwise. */
  readonly memoryWords: { readonly said: number; readonly total: number; readonly hidden?: number; readonly spoken?: number; readonly unit?: "characters" } | undefined;
  readonly paceUnit: PaceUnit | undefined;
  readonly troublePositions: readonly SentencePosition[];
  /** A drill's passes: how many, and the clean run in a row it ended on, against the runs it asked for. */
  readonly drill: { readonly passes: number; readonly streak: number; readonly needed: number } | undefined;
  /** Every word of the take and how it went. */
  readonly speech: readonly SpeechParagraph[];
}

function drillOf(detail: TakeDetail): ReportEvidence["drill"] {
  if (detail.mode.kind !== "drill") return undefined;
  const passes = detail.drillPasses;
  let streak = 0;
  for (let i = passes.length - 1; i >= 0 && passes[i]!.clean; i--) streak++;
  return { passes: passes.length, streak, needed: detail.mode.cleanPassesNeeded };
}

function position(document: ScriptDocument, sentence: number): SentencePosition | undefined {
  const item = document.sentences[sentence];
  return item && { sentence, tokenRange: { ...item.tokenRange }, text: document.textOfSentence(sentence) };
}

/** Keep the builder's evidence and ordering, without its internal ranking weights.
 * An edited script must not reinterpret a historic take; show the saved report without current-script links. */
export function buildReport(detail: TakeDetail, document: ScriptDocument, options: { demo?: boolean; savedReport?: TakeReport } = {}): ReportEvidence {
  const matchesScript = detail.revision === document.revision;
  if (!matchesScript && !options.savedReport) throw new Error("The original take report is required for an edited script.");
  const aligned = matchesScript ? TakeDetail.aligned(detail, document) : detail;
  const originalReport = matchesScript ? ReportBuilder.report(aligned, document) : options.savedReport!;
  const report: EvidenceReport = {
    ...originalReport, troubleSpots: originalReport.troubleSpots.map(({ score, ...spot }) => spot),
  };
  let memoryWords: ReportEvidence["memoryWords"];
  if (matchesScript) {
    const range = aligned.mode.kind === "drill" ? aligned.mode.tokens : { lowerBound: 0, upperBound: document.tokens.length };
    const characters = document.language === "zh";
    let said = 0, total = 0, hidden = 0, spoken = 0;
    for (let i = Math.max(0, range.lowerBound); i < Math.min(range.upperBound, document.tokens.length); i++) {
      const outcome = aligned.outcomes[i];
      const clean = outcome === "clean" || outcome === "hintedInitial";
      const unseen = aligned.visibility[i] !== undefined && aligned.visibility[i] !== "shown";
      const size = characters ? Math.max(1, document.tokens[i]!.text.match(/\p{Script=Han}/gu)?.length ?? 0) : 1;
      if (outcome !== "unclear") total += size;
      if (outcome !== "unclear" && unseen) hidden += size;
      if (clean) spoken += size;
      if (unseen && clean) said += size;
    }
    memoryWords = characters ? { said, total, hidden, spoken, unit: "characters" } : { said, total, hidden, spoken };
  }
  return {
    takeID: detail.id, demo: options.demo, matchesScript, report, memoryWords, drill: drillOf(detail),
    speech: speechOf(aligned, document, matchesScript),
    paceUnit: matchesScript ? paceUnit(document.language) : undefined,
    troublePositions: matchesScript ? report.troubleSpots.flatMap(spot => {
      const link = position(document, spot.sentence);
      return link ? [link] : [];
    }) : [],
  };
}

/** How one word went, as the report shows it. "memory": said while hidden or reduced to its first letter, even after a
 *  first-letter peek, as the headline counts it; "hinted": said only after the whole word was shown. */
export type WordKind = "memory" | "read" | "hinted" | "missed" | "unheard";
/** Consecutive words that went the same way, with the text between them, so a highlight runs unbroken. */
export interface SpeechRun { readonly kind: WordKind | undefined; readonly pieces: readonly { readonly text: string; readonly token?: number }[] }
export interface SpeechParagraph { readonly heading: string | undefined; readonly runs: readonly SpeechRun[] }

export function wordKind(detail: TakeDetail, token: number): WordKind {
  const outcome = detail.outcomes[token] ?? "notReached";
  if (outcome === "missed") return "missed";
  if (outcome === "hintedFull") return "hinted";
  if (outcome !== "clean" && outcome !== "hintedInitial") return "unheard";
  return (detail.visibility[token] ?? "shown") === "shown" ? "read" : "memory";
}

function runsOf(pieces: readonly { text: string; token?: number; kind?: WordKind }[]): SpeechRun[] {
  const runs: { kind: WordKind | undefined; pieces: { text: string; token?: number }[] }[] = [];
  const add = (kind: WordKind | undefined, item: { text: string; token?: number }) => {
    const last = runs.at(-1);
    if (last && last.kind === kind) last.pieces.push(item);
    else runs.push({ kind, pieces: [item] });
  };
  pieces.forEach((piece, index) => {
    if (piece.token !== undefined) return add(piece.kind, { text: piece.text, token: piece.token });
    const before = runs.at(-1)?.kind, after = pieces[index + 1]?.kind;
    // Text between two words that went the same way joins their run. Otherwise a full stop or comma takes its word's
    // colour, but a highlight stays tight on the word itself.
    if (before === after) return add(before, { text: piece.text });
    const clinging = before === "missed" || before === "hinted" ? "" : piece.text.match(/^\S*/u)![0];
    if (clinging) add(before, { text: clinging });
    if (piece.text.length > clinging.length) add(undefined, { text: piece.text.slice(clinging.length) });
  });
  return runs;
}

/** The take's words in the script's own layout: its paragraphs, section headings and punctuation. A drill shows only
 *  its part. A take of an earlier revision can't use today's script, so it shows the words it recorded, if it has them. */
export function speechOf(detail: TakeDetail, document: ScriptDocument, matchesScript: boolean): SpeechParagraph[] {
  if (!matchesScript) {
    const texts = detail.tokenTexts;
    if (!texts?.length) return [];
    const gap = document.language === "zh" ? "" : " ";
    const pieces = texts.flatMap((text, token) => [...(token ? [{ text: gap }] : []), { text, token, kind: wordKind(detail, token) }]);
    return [{ heading: undefined, runs: runsOf(pieces) }];
  }
  const scope = detail.mode.kind === "drill" ? detail.mode.tokens : { lowerBound: 0, upperBound: document.tokens.length };
  return document.paragraphs.flatMap(paragraph => {
    const first = Math.max(paragraph.tokenRange.lowerBound, scope.lowerBound);
    const end = Math.min(paragraph.tokenRange.upperBound, scope.upperBound);
    if (first >= end) return [];
    const pieces: { text: string; token?: number; kind?: WordKind }[] = [];
    const whole = first === paragraph.tokenRange.lowerBound;
    // Before the first word: the paragraph's opening text, or for a part starting mid-paragraph only what clings to it.
    const lead = document.text({ lowerBound: whole ? paragraph.utf16Range.lowerBound : document.tokens[first - 1]!.utf16Range.upperBound, upperBound: document.tokens[first]!.utf16Range.lowerBound });
    const leading = whole ? lead : lead.match(/\S*$/u)![0];
    if (leading) pieces.push({ text: leading });
    for (let token = first; token < end; token++) {
      const item = document.tokens[token]!;
      pieces.push({ text: document.text(item.utf16Range), token, kind: wordKind(detail, token) });
      const continues = token + 1 < paragraph.tokenRange.upperBound;
      const after = document.text({ lowerBound: item.utf16Range.upperBound, upperBound: continues ? document.tokens[token + 1]!.utf16Range.lowerBound : paragraph.utf16Range.upperBound });
      // After the part's last word, only what clings to it (its full stop), not the gap to a word outside the part.
      const trailing = token + 1 < end ? after : continues ? after.match(/^\S*/u)![0] : after.trimEnd();
      if (trailing) pieces.push({ text: trailing });
    }
    const section = document.sections[paragraph.section];
    const heading = whole && section?.title !== undefined && section.paragraphRange.lowerBound === paragraph.index ? section.title : undefined;
    return [{ heading, runs: runsOf(pieces) }];
  });
}

function paceUnit(language: ScriptLanguage): PaceUnit {
  return language === "zh" ? "charactersPerMinute" : "wordsPerMinute";
}

export interface TrendEvidence {
  readonly trend: EvidenceTrend;
  readonly troublePositions: readonly SentencePosition[];
  readonly paceUnit: PaceUnit;
}

/** One tab and revision only; TrendBuilder excludes drills and orders the takes chronologically. */
export function buildTrends(takes: readonly TakeDetail[], document: ScriptDocument, scriptID: string): TrendEvidence {
  const originalTrend = TrendBuilder.trend(takes.filter(take => take.scriptID === scriptID), document);
  const trend: EvidenceTrend = {
    ...originalTrend, persistentTrouble: originalTrend.persistentTrouble.map(({ totalScore, ...spot }) => spot),
  };
  return {
    trend, paceUnit: paceUnit(document.language),
    troublePositions: trend.persistentTrouble.flatMap(spot => {
      const link = position(document, spot.sentence);
      return link ? [link] : [];
    }),
  };
}
