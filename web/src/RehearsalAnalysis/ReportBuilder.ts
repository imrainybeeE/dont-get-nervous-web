import { HintLevel, type HintRecord, type TokenOutcome, type Visibility } from "../Memorise/index.ts";
import type { ScriptDocument, ScriptLanguage, ScriptToken } from "../ScriptModel/index.ts";
import { TokenStatus, type HeardWord } from "../ScriptTracking/index.ts";
import { clamped, contains, count, indices, isEmpty, overlaps, range, type Range } from "../Support/Range.ts";
import { isPunctuationScalar, fullLowercased, trimming } from "../Support/Text.ts";
import { TakeDetail, type Pause, type TakeMode, type TakeReport, type TroubleSpot } from "./Types.ts";

/** Turns one recorded take into the report the speaker sees afterwards.
 * A drill is graded on its drilled range only; every other take on the whole script. */
export const ReportBuilder = {
  /** Roughly how long saying a word takes; a pause is the gap between two words' start times minus this. */
  wordDuration: 0.4,
  longMidSentencePause: 1.5,
  longSentenceEndPause: 3,
  maxTroubleSpots: 5,

  report(original: TakeDetail, document: ScriptDocument): TakeReport {
    const take = TakeDetail.aligned(original, document);
    const tokenCount = document.tokens.length;
    const statuses = fitted(take.statuses, tokenCount, TokenStatus.pending);
    const visibility = fitted<Visibility>(take.visibility, tokenCount, "shown");
    const outcomes = fitted<TokenOutcome>(take.outcomes, tokenCount, "notReached");
    const times = fitted(take.tokenTimes, tokenCount, undefined);
    const scope = gradedRange(take.mode, tokenCount);

    const scopedTokens = indices(scope);
    const lastReached = scopedTokens.findLast((index) => statuses[index]!.kind !== "pending");
    const reachedEnd = lastReached === undefined ? scope.lowerBound : lastReached + 1;
    const reachedTokens = indices(range(scope.lowerBound, reachedEnd));
    const fromMemoryCount = scopedTokens.filter((index) => visibility[index] !== "shown" && (outcomes[index] === "clean" || outcomes[index] === "hintedInitial")).length;
    const gradedForMemory = scopedTokens.filter((index) => outcomes[index] !== "unclear").length;

    const restartTargets = take.events.flatMap((event) => event.kind === "restart" ? [event.toToken] : []);
    const skips = take.events.filter((event) => event.kind === "skip").length;

    const paragraphs = document.paragraphs.filter((paragraph) => overlapsRange(paragraph.tokenRange, scope)).map((paragraph) => {
      const tokens = clamped(paragraph.tokenRange, scope);
      const span = timeSpan(tokens, times);
      return {
        paragraph: paragraph.index,
        duration: span === undefined ? undefined : span.last - span.first,
        pace: pace(tokens, statuses, times, document),
        errors: indices(tokens).filter((index) => TokenStatus.isError(statuses[index]!)).length,
        hints: take.hints.filter((hint) => contains(tokens, hint.tokenIndex)).length,
        restarts: restartTargets.filter((index) => contains(tokens, index)).length,
      };
    });

    const fillers = new Map<string, { text: string; count: number }>();
    for (const extra of take.extraWords) {
      if (!extra.isFiller) continue;
      const text = trimming(fullLowercased(extra.word.text), isPunctuationScalar);
      // Map keys compare canonically equivalent spellings as equal.
      const key = text.normalize("NFC");
      const bucket = fillers.get(key);
      if (bucket === undefined) fillers.set(key, { text, count: 1 });
      else bucket.count += 1;
    }

    const targetDelta = take.mode.kind === "timed" ? take.duration - take.mode.target : undefined;

    return {
      fromMemory: ratio(fromMemoryCount, gradedForMemory),
      accuracy: ratio(reachedTokens.filter((index) => TokenStatus.isSaid(statuses[index]!)).length, reachedTokens.length),
      reached: ratio(reachedTokens.length, count(scope)),
      duration: take.duration,
      pace: pace(scope, statuses, times, document),
      targetDelta,
      paragraphs,
      troubleSpots: troubleSpots(scope, document, outcomes, take.hints, restartTargets),
      restarts: restartTargets.length,
      skips,
      hintsUsed: take.hints.length,
      fillers: Object.fromEntries([...fillers.values()].map(({ text, count }) => [text, count])),
      longPauses: take.heardWords.length >= 2
        ? longPausesHeard(take.heardWords, scope, times, document)
        : longPauses(scope, times, document),
    };
  },
};

export function gradedRange(mode: TakeMode, tokenCount: number): Range {
  const all = range(0, tokenCount);
  return mode.kind === "drill" ? clamped(mode.tokens, all) : all;
}

/** Said words per minute between the earliest and latest word times; Mandarin counts Han characters. */
function pace(tokens: Range, statuses: readonly TokenStatus[], times: readonly (number | undefined)[], document: ScriptDocument): number | undefined {
  const span = timeSpan(tokens, times);
  if (span === undefined || !(span.last > span.first)) return undefined;
  const said = indices(tokens).filter((index) => TokenStatus.isSaid(statuses[index]!))
    .reduce((total, index) => total + spokenUnits(document.tokens[index]!, document.language), 0);
  return said / ((span.last - span.first) / 60);
}

function spokenUnits(token: ScriptToken, language: ScriptLanguage): number {
  if (language !== "zh") return 1;
  return [...token.text].filter((scalar) => /\p{Ideographic}/u.test(scalar)).length;
}

function timeSpan(tokens: Range, times: readonly (number | undefined)[]): { first: number; last: number } | undefined {
  let first: number | undefined;
  let last: number | undefined;
  for (let index = tokens.lowerBound; index < tokens.upperBound; index++) {
    const time = times[index];
    if (time === undefined) continue;
    if (first === undefined || time < first) first = time;
    if (last === undefined || time > last) last = time;
  }
  return first === undefined || last === undefined ? undefined : { first, last };
}

/** Gaps between heard words in the order they were said, from one word's end to the next word's start,
 * so going back to repeat a part never looks like a pause. */
function longPausesHeard(heard: readonly HeardWord[], scope: Range, times: readonly (number | undefined)[], document: ScriptDocument): Pause[] {
  const words = heard.flatMap(({ start, end }) => start === undefined || end === undefined ? [] : [{ start, end }]);
  words.sort((a, b) => a.start - b.start);
  const saidAt = indices(scope).flatMap((token) => {
    const time = times[token];
    return time === undefined ? [] : [{ time, token }];
  });
  saidAt.sort((a, b) => a.time - b.time);
  const pauses: Pause[] = [];
  for (let index = 1; index < words.length; index++) {
    const previous = words[index - 1]!;
    const next = words[index]!;
    const seconds = next.start - previous.end;
    const token = saidAt.findLast(({ time }) => time <= previous.start)?.token;
    if (token === undefined) continue;
    // A stage direction anywhere up to the next said word excuses the gap. Meaning mode times only key words,
    // and the recogniser can drop the word just before a direction.
    const nextToken = Math.max(token + 1, saidAt.find(({ time }) => time >= next.start)?.token ?? token + 1);
    if (hasCue(document, token + 1, nextToken)) continue;
    const sentence = document.sentences[document.tokens[token]!.sentence]!;
    const atSentenceEnd = token === sentence.tokenRange.upperBound - 1;
    if (seconds >= (atSentenceEnd ? ReportBuilder.longSentenceEndPause : ReportBuilder.longMidSentencePause)) {
      pauses.push({ afterToken: token, seconds, atSentenceEnd });
    }
  }
  return pauses;
}

/** For takes without word timings: compares each said word with the previous one in script order. */
function longPauses(scope: Range, times: readonly (number | undefined)[], document: ScriptDocument): Pause[] {
  const pauses: Pause[] = [];
  let previous: { token: number; time: number } | undefined;
  for (const index of indices(scope)) {
    const time = times[index];
    if (time === undefined) continue;
    if (previous !== undefined && !hasCue(document, previous.token + 1, index)) {
      const seconds = time - previous.time - ReportBuilder.wordDuration;
      const atSentenceEnd = document.tokens[index]!.sentence !== document.tokens[previous.token]!.sentence;
      if (seconds >= (atSentenceEnd ? ReportBuilder.longSentenceEndPause : ReportBuilder.longMidSentencePause)) {
        pauses.push({ afterToken: previous.token, seconds, atSentenceEnd });
      }
    }
    previous = { token: index, time };
  }
  return pauses;
}

function hasCue(document: ScriptDocument, first: number, last: number): boolean {
  for (const token of document.tokensAfterCues) if (token >= first && token <= last) return true;
  return false;
}

function troubleSpots(
  scope: Range, document: ScriptDocument, outcomes: readonly TokenOutcome[], hints: readonly HintRecord[], restartTargets: readonly number[],
): TroubleSpot[] {
  const spots = document.sentences.filter((sentence) => overlapsRange(sentence.tokenRange, scope)).map((sentence) => {
    const tokens = sentence.tokenRange;
    const missed = indices(tokens).filter((index) => outcomes[index] === "missed").length;
    const fullHints = hints.filter((hint) => contains(tokens, hint.tokenIndex) && hint.level === HintLevel.full).length;
    const initialHints = hints.filter((hint) => contains(tokens, hint.tokenIndex) && hint.level === HintLevel.initial).length;
    const restarts = restartTargets.filter((index) => contains(tokens, index)).length;
    return {
      sentence: sentence.index,
      score: missed * 3 + fullHints * 2 + initialHints + restarts * 2,
      missedWords: missed,
      hints: fullHints + initialHints,
      restarts,
    };
  });
  return spots.filter((spot) => spot.score > 0)
    .sort((a, b) => b.score - a.score || a.sentence - b.sentence).slice(0, ReportBuilder.maxTroubleSpots);
}

function ratio(part: number, whole: number): number { return whole === 0 ? 0 : part / whole; }

function overlapsRange(a: Range, b: Range): boolean {
  return !isEmpty(a) && !isEmpty(b) && overlaps(a, b);
}

/** Stored takes should match their document; this keeps a mismatched one from crashing the report. */
export function fitted<T>(items: readonly T[], count: number, padding: T): T[] {
  return items.length >= count ? items.slice(0, count) : items.concat(Array<T>(count - items.length).fill(padding));
}
