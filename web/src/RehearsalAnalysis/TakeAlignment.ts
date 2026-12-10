import { TokenRemap, type ScriptDocument } from "../ScriptModel/index.ts";
import { TokenStatus } from "../ScriptTracking/index.ts";
import { overlaps, range, type Range } from "../Support/Range.ts";
import { canonical, graphemes, fullLowercased } from "../Support/Text.ts";
import type { TokenOutcome } from "../Memorise/index.ts";
import type { TakeDetail } from "./Types.ts";

/** Read a take using this device's word boundaries, without modifying the stored recording. */
export function alignTake(take: TakeDetail, document: ScriptDocument): TakeDetail {
  const localTexts = document.tokens.map(t => t.text);
  const { tokenTexts } = take;
  if (tokenTexts === undefined || (tokenTexts.length === localTexts.length
    && tokenTexts.every((text, i) => canonical(text) === canonical(localTexts[i]!)))) return take;

  const count = localTexts.length;
  let coverage = overlappingStoredWords(tokenTexts, document);
  if (coverage === undefined) {
    // If the saved text cannot be found in order, retain only words that survive a text diff.
    const remap = TokenRemap.map(tokenTexts.map(fullLowercased), localTexts.map(fullLowercased));
    coverage = Array.from({ length: count }, () => []);
    const matched = coverage;
    remap.forEach((local, old) => { if (local !== undefined) matched[local]!.push(old); });
  }

  // Select one source word for every per-word array. Ties keep the first word in script order.
  const ranks: Record<TokenOutcome, number> = { missed: 0, hintedFull: 1, hintedInitial: 2, unclear: 3, notReached: 4, clean: 5 };
  const outcomeRank = (old: number): number => ranks[take.outcomes[old] ?? "notReached"];
  const scope = take.mode.kind === "drill" ? take.mode.tokens : undefined;
  const localToOld = coverage.map(words => {
    const scoped = scope ? words.filter(old => old >= scope.lowerBound && old < scope.upperBound) : words;
    return (scoped.length ? scoped : words).reduce<number | undefined>((worst, old) =>
      worst === undefined || outcomeRank(old) < outcomeRank(worst) ? old : worst, undefined);
  });

  // Use every overlap for ranges and event anchors, independently of outcome selection.
  const extents = new Array<Range | undefined>(tokenTexts.length).fill(undefined);
  coverage.forEach((words, local) => {
    for (const old of words) extents[old] = range(extents[old]?.lowerBound ?? local, local + 1);
  });

  const reindex = <T>(values: readonly T[], padding: T): T[] =>
    localToOld.map(old => old === undefined ? padding : (values[old] ?? padding));
  const word = (old: number): number | undefined => extents[old]?.lowerBound;
  // Restart positions can be the cursor just past the last word.
  const cursor = (old: number): number | undefined => old === tokenTexts.length ? count : word(old);

  const alignedRange = (tokens: Range): Range => {
    const lower = Math.min(Math.max(tokens.lowerBound, 0), tokenTexts.length);
    const upper = Math.min(Math.max(tokens.upperBound, lower), tokenTexts.length);
    let first = count;
    let last = -1;
    for (let i = lower; i < upper; i++) {
      const extent = extents[i];
      if (extent === undefined) continue;
      first = Math.min(first, extent.lowerBound);
      last = Math.max(last, extent.upperBound);
    }
    if (last >= 0) return range(first, last);
    const boundary = extents.slice(lower).find(extent => extent !== undefined)?.lowerBound ?? count;
    return range(boundary, boundary);
  };

  return {
    ...take,
    tokenTexts: localTexts,
    statuses: reindex(take.statuses, TokenStatus.pending),
    visibility: reindex(take.visibility, "shown"),
    outcomes: reindex(take.outcomes, "notReached"),
    tokenTimes: reindex(take.tokenTimes, undefined),
    mode: take.mode.kind === "drill" ? { ...take.mode, tokens: alignedRange(take.mode.tokens) } : take.mode,
    events: take.events.flatMap((event): TakeDetail["events"] => {
      switch (event.kind) {
        case "restart": {
          const fromToken = cursor(event.fromToken);
          const toToken = cursor(event.toToken);
          return fromToken === undefined || toToken === undefined ? [] : [{ ...event, fromToken, toToken }];
        }
        case "skip": return [{ ...event, tokens: alignedRange(event.tokens) }];
        case "reachedEnd": return [event];
      }
    }),
    extraWords: take.extraWords.map(extra => ({ ...extra, afterToken: extra.afterToken === undefined ? undefined : word(extra.afterToken) })),
    // An unlocatable hint or restart cannot be attributed to a different word.
    hints: take.hints.flatMap(hint => {
      const tokenIndex = word(hint.tokenIndex);
      return tokenIndex === undefined ? [] : [{ ...hint, tokenIndex }];
    }),
  };
}

/** Find the stored words in order, ignoring headings and stage directions, which were never spoken.
 * Both sets of ranges use NFC UTF-16 offsets so canonically equivalent spellings compare equally. */
function takeWordRanges(texts: readonly string[], document: ScriptDocument): { stored: Range[]; local: Range[] } | undefined {
  const body = canonical(document.body);
  const offsets: number[] = [];
  if (body !== document.body) {
    offsets.push(0);
    let base = 0;
    for (const character of graphemes(document.body)) {
      const normal = canonical(character);
      for (let i = 1; i <= character.length; i++) {
        offsets.push(base + (normal.length === character.length ? i : canonical(character.slice(0, i)).length));
      }
      base += normal.length;
    }
  }
  const translated = (r: Range): Range => offsets.length === 0 ? r : range(offsets[r.lowerBound]!, offsets[r.upperBound]!);
  const local = document.tokens.map(t => translated(t.utf16Range));
  const excluded = [...document.cues, ...document.sections.flatMap(s => s.headingUTF16Range === undefined ? [] : [s.headingUTF16Range])]
    .map(translated).sort((a, b) => a.lowerBound - b.lowerBound);
  let excludedIndex = 0;
  let offset = 0;
  const stored: Range[] = [];
  for (const text of texts) {
    const word = canonical(text);
    if (word.length === 0) return undefined;
    while (true) {
      const start = body.indexOf(word, offset);
      if (start === -1) return undefined;
      const found = range(start, start + word.length);
      while (excludedIndex < excluded.length && excluded[excludedIndex]!.upperBound <= start) excludedIndex++;
      const exclusion = excluded[excludedIndex];
      if (exclusion !== undefined && overlaps(exclusion, found)) {
        offset = exclusion.upperBound;
        continue;
      }
      stored.push(found);
      offset = found.upperBound;
      break;
    }
  }
  return { stored, local };
}

/** Each local word's overlapping stored word indices, in script order. */
export function overlappingStoredWords(texts: readonly string[], document: ScriptDocument): number[][] | undefined {
  const ranges = takeWordRanges(texts, document);
  if (ranges === undefined) return undefined;
  let first = 0;
  return ranges.local.map(local => {
    while (first < ranges.stored.length && ranges.stored[first]!.upperBound <= local.lowerBound) first++;
    const matches: number[] = [];
    for (let i = first; i < ranges.stored.length && ranges.stored[i]!.lowerBound < local.upperBound; i++) {
      if (overlaps(ranges.stored[i]!, local)) matches.push(i);
    }
    return matches;
  });
}
