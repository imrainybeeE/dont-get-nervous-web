import { FadeEngine, FadeSettings, MasterySnapshot, TokenMastery, TokenOutcome } from "../Memorise/index.ts";
import { overlappingStoredWords, TakeMode, type TakeDetail } from "../RehearsalAnalysis/index.ts";
import { TokenRemap, type Script, type ScriptDocument, type ScriptRevision } from "../ScriptModel/index.ts";
import {
  asArray, asObject, asString, decodeJSONBytes, DecodingError, encodeJSONBytes, join, optionalField, requiredField, type JSONObject, type JSONValue,
} from "../Support/JSONCoding.ts";
import { canonical, fullLowercased } from "../Support/Text.ts";
import { parseUUID, type UUID } from "../Support/UUID.ts";

export type StorageErrorReason =
  | { kind: "notFound" }
  /** The take was recorded without audio. */
  | { kind: "noAudio" }
  /** The proposal was already accepted or rejected. */
  | { kind: "proposalNotPending" }
  /** The text the proposal replaces no longer occurs exactly once in the script. */
  | { kind: "proposalNoLongerApplies" };

export class StorageError extends Error {
  readonly reason: StorageErrorReason;
  constructor(reason: StorageErrorReason) {
    super(`StorageError.${reason.kind}`);
    this.name = "StorageError";
    this.reason = reason;
  }

  static readonly notFound = (): StorageError => new StorageError({ kind: "notFound" });
  static readonly noAudio = (): StorageError => new StorageError({ kind: "noAudio" });
  static readonly proposalNotPending = (): StorageError => new StorageError({ kind: "proposalNotPending" });
  static readonly proposalNoLongerApplies = (): StorageError => new StorageError({ kind: "proposalNoLongerApplies" });
}

/** Mastery as stored and synced: the snapshot and the words it was measured on, so it can follow the text through edits
 *  made on any device. */
export interface StoredMastery {
  snapshot: MasterySnapshot;
  tokenTexts: string[];
  /** Optional web evidence, initialized from the existing snapshot on the first new take.
   * Older records continue to decode; their historical baseline is never counted twice. */
  evidence?: MasteryEvidence | undefined;
}

interface MasteryTake {
  id: UUID;
  at: string;
  outcomes: TokenOutcome[];
  fade: FadeSettings;
}
interface MasteryEvidence {
  base: MasterySnapshot;
  takes: MasteryTake[];
}

function encodeMasteryTake(take: MasteryTake): JSONObject {
  return {id: take.id, at: take.at, outcomes: take.outcomes, fade: FadeSettings.encode(take.fade)};
}
function decodeMasteryEvidence(value: JSONValue, path: string): MasteryEvidence {
  const object = asObject(value, path);
  const base = requiredField(object, "base", MasterySnapshot.decode, path);
  const takes = requiredField(object, "takes", (items, p) => asArray(items, p).map((item, index) => {
    const row = asObject(item, join(p, index));
    const id = parseUUID(requiredField(row, "id", asString));
    const at = requiredField(row, "at", asString);
    if (!id || !SyncTime.parse(at)) throw new DecodingError(p, "invalid mastery event identity");
    return {id, at, outcomes: requiredField(row, "outcomes", (values, q) => asArray(values, q).map(v => TokenOutcome.decode(v))),
      fade: requiredField(row, "fade", FadeSettings.decode)};
  }), path);
  if (new Set(takes.map(take => take.id)).size !== takes.length || takes.some(take => take.outcomes.length !== base.tokens.length)) {
    throw new DecodingError(path, "invalid mastery evidence");
  }
  return {base, takes};
}
function replayMastery(base: MasterySnapshot, takes: MasteryTake[], document: ScriptDocument): StoredMastery {
  const ordered = [...takes].sort((a, b) => SyncTime.parse(a.at)!.getTime() - SyncTime.parse(b.at)!.getTime()
    || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  const snapshot = ordered.reduce((current, take) => FadeEngine.applying(take.outcomes, current, document, take.fade), base);
  return {snapshot, tokenTexts: document.tokens.map(token => token.text), evidence: {base, takes: ordered}};
}

export const StoredMastery = {
  /** The snapshot moved to `document`'s text: words that survived the edits keep their history. The same revision
   *  is not enough to reuse it as it is: Mandarin word boundaries come from the platform's segmenter, which differs
   *  between browsers and can change between versions. */
  snapshotFor(stored: StoredMastery, document: ScriptDocument): MasterySnapshot | undefined {
    const { snapshot, tokenTexts } = stored;
    if (tokenTexts.length !== snapshot.tokens.length) return undefined;
    if (snapshot.revision === document.revision && sameTexts(tokenTexts, document.tokens.map((token) => token.text))) {
      return snapshot;
    }
    if (snapshot.revision === document.revision) {
      const coverage = overlappingStoredWords(tokenTexts, document);
      if (coverage !== undefined) {
        // Keep the entire weakest word's history, never sum counters or invent a clean streak.
        const tokens = coverage.map(words => {
          const weakest = words.reduce<TokenMastery | undefined>((worst, old) => {
            const token = snapshot.tokens[old]!;
            return worst === undefined || token.cleanStreak < worst.cleanStreak ? token : worst;
          }, undefined);
          return weakest === undefined ? TokenMastery.make() : { ...weakest };
        });
        return { revision: document.revision, tokens, rounds: snapshot.rounds };
      }
    }
    const tokens = document.tokens.map(() => TokenMastery.make());
    const remap = TokenRemap.map(tokenTexts.map(fullLowercased), document.tokens.map((token) => fullLowercased(token.text)));
    remap.forEach((newIndex, oldIndex) => {
      if (newIndex !== undefined) tokens[newIndex] = snapshot.tokens[oldIndex]!;
    });
    return { revision: document.revision, tokens, rounds: snapshot.rounds };
  },
  encode(value: StoredMastery): JSONObject {
    const object: JSONObject = { snapshot: MasterySnapshot.encode(value.snapshot), tokenTexts: value.tokenTexts };
    if (value.evidence) object.evidence = {base: MasterySnapshot.encode(value.evidence.base), takes: value.evidence.takes.map(encodeMasteryTake)};
    return object;
  },
  decode(value: JSONValue, path = ""): StoredMastery {
    const object = asObject(value, path);
    const stored: StoredMastery = {
      snapshot: requiredField(object, "snapshot", MasterySnapshot.decode, path),
      tokenTexts: requiredField(object, "tokenTexts", (items, p) => asArray(items, p).map((item, index) => asString(item, join(p, index))), path),
    };
    const evidence = optionalField(object, "evidence", decodeMasteryEvidence, path);
    if (evidence) {
      if (evidence.base.revision !== stored.snapshot.revision || evidence.base.tokens.length !== stored.tokenTexts.length
          || evidence.base.rounds < 0 || evidence.base.tokens.some(t => Math.min(t.cleanTotal,t.cleanStreak,t.missTotal,t.hintTotal) < 0)
          || evidence.base.rounds + evidence.takes.length !== stored.snapshot.rounds) throw new DecodingError(path, "invalid mastery baseline");
      stored.evidence = evidence;
    }
    return stored;
  },
  applyingTake(stored: StoredMastery | undefined, document: ScriptDocument, id: UUID, outcomes: TokenOutcome[], fade: FadeSettings, at: Date): StoredMastery {
    const sameRevision = stored?.snapshot.revision === document.revision
      && sameTexts(stored.tokenTexts, document.tokens.map(token => token.text));
    const evidence = sameRevision ? stored?.evidence : undefined;
    const base = evidence?.base ?? (stored && StoredMastery.snapshotFor(stored, document)) ?? MasterySnapshot.fresh(document);
    const takes = evidence?.takes ?? [];
    if (takes.some(take => take.id === id)) return stored!;
    const last = takes.reduce((latest, take) => Math.max(latest, SyncTime.parse(take.at)!.getTime()), 0);
    return replayMastery(base, [...takes, {id, outcomes, fade, at: SyncTime.text(new Date(Math.max(at.getTime(), last + 1)))}], document);
  },
  /** Only replay histories with an identical revision, tokenization and historical base.
   * Independent legacy snapshots have no take identities and cannot safely be added. */
  mergeEvidence(a: StoredMastery, b: StoredMastery, document: ScriptDocument): StoredMastery | undefined {
    if (a.snapshot.revision !== document.revision || b.snapshot.revision !== document.revision
        || !sameTexts(a.tokenTexts, b.tokenTexts) || !sameTexts(a.tokenTexts, document.tokens.map(token => token.text))) return undefined;
    const ea = a.evidence ?? {base: a.snapshot, takes: []};
    const eb = b.evidence ?? {base: b.snapshot, takes: []};
    if (!a.evidence && !b.evidence || JSON.stringify(MasterySnapshot.encode(ea.base)) !== JSON.stringify(MasterySnapshot.encode(eb.base))) return undefined;
    const takes = new Map(ea.takes.map(take => [take.id, take]));
    for (const take of eb.takes) {
      const prior = takes.get(take.id);
      if (prior && JSON.stringify(encodeMasteryTake(prior)) !== JSON.stringify(encodeMasteryTake(take))) {
        throw new DecodingError("evidence", "conflicting mastery take");
      }
      takes.set(take.id, take);
    }
    return replayMastery(ea.base, [...takes.values()], document);
  },
  /** Legacy aggregates have no identities for their historical rounds. A
   * snapshot and a set of unique takes are independent lower bounds, not
   * disjoint contributions. The maximum per counter is safe even when the
   * histories overlap; clean, missed and hinted outcomes on a word are
   * mutually exclusive in one round, so their sum also bounds rounds.
   *
   * Keep an existing snapshot's streak when it accounts for all known
   * outcomes. If branches establish additional slips/cleans but no snapshot
   * accounts for them all, the order and historical fade policy are unknown:
   * zero is the safe streak, and the last outcome is unknown. No synthetic
   * evidence events are created. An unmodified exact history keeps its IDs.
   */
  reconcileLegacy(winner: StoredMastery, other: StoredMastery | undefined, document: ScriptDocument,
    scriptID: UUID, details: readonly TakeDetail[]): StoredMastery | undefined {
    const texts = document.tokens.map(token => token.text);
    if (!alignedHistory(winner, document, texts)) return undefined;
    const histories = [winner, ...(other && alignedHistory(other, document, texts) ? [other] : [])];
    const byID = new Map<UUID, readonly TokenOutcome[]>();
    const explicitIDs = new Set<UUID>();
    const disputed = new Set<UUID>();
    const add = (id: UUID, outcomes: readonly TokenOutcome[]) => {
      if (outcomes.length !== texts.length || disputed.has(id)) return;
      const prior = byID.get(id);
      if (prior && prior.some((outcome, i) => outcome !== outcomes[i])) {
        byID.delete(id);
        disputed.add(id);
      } else byID.set(id, outcomes);
    };
    for (const history of histories) for (const take of history.evidence?.takes ?? []) {
      explicitIDs.add(take.id);
      add(take.id, take.outcomes);
    }
    for (const detail of details) {
      if (detail.scriptID !== scriptID || detail.revision !== document.revision || !TakeMode.updatesMastery(detail.mode)
          || (detail.tokenTexts && !sameTexts(detail.tokenTexts, texts))) continue;
      add(detail.id, detail.outcomes);
    }
    // Contradictory outcomes for the same identity are not independent
    // progress. Do not combine even the aggregates in that case.
    if (disputed.size) return undefined;
    const historicalRounds = Math.max(...histories.map(history => history.snapshot.rounds));
    // A legacy take and its mastery were separate writes. If fewer take IDs
    // survive than recorded rounds, their relationship to the anonymous
    // aggregate is unknown. Only explicit mastery events are then proof of
    // applied outcomes; do not rewrite an otherwise valid historical record.
    const completeTakeCount = byID.size >= historicalRounds;
    const observed = texts.map(() => TokenMastery.make());
    for (const [id, outcomes] of byID) {
      if (!completeTakeCount && !explicitIDs.has(id)) continue;
      for (const [i, outcome] of outcomes.entries()) {
        const token = observed[i]!;
        if (outcome === "clean") token.cleanTotal++;
        else if (outcome === "missed") token.missTotal++;
        else if (outcome === "hintedInitial" || outcome === "hintedFull") token.hintTotal++;
      }
    }
    const counters = observed.map((token, i) => {
      const samples = histories.map(history => history.snapshot.tokens[i]!);
      return {
        cleanTotal: Math.max(token.cleanTotal, ...samples.map(t => t.cleanTotal)),
        missTotal: Math.max(token.missTotal, ...samples.map(t => t.missTotal)),
        hintTotal: Math.max(token.hintTotal, ...samples.map(t => t.hintTotal)),
      };
    });
    const rounds = counters.reduce((n, t) => Math.max(n, t.cleanTotal + t.missTotal + t.hintTotal),
      Math.max(byID.size, historicalRounds));
    const tokens = counters.map((counts, i) => {
      const samples = histories.map(history => history.snapshot.tokens[i]!);
      const covering = histories.filter(history => {
        const t = history.snapshot.tokens[i]!;
        return t.cleanTotal === counts.cleanTotal && t.missTotal === counts.missTotal && t.hintTotal === counts.hintTotal;
      });
      if (covering.length) {
        // Same counts need not mean the same ordering. Never let a conflicting
        // equal-count branch undo a slip or manufacture a last outcome.
        const latestRounds = Math.max(...covering.map(h => h.snapshot.rounds));
        const latest = covering.filter(h => h.snapshot.rounds === latestRounds).map(h => h.snapshot.tokens[i]!);
        const first = latest[0]!;
        return {...first, cleanStreak: Math.min(...covering.map(h => h.snapshot.tokens[i]!.cleanStreak)),
          lastOutcome: latest.every(t => t.lastOutcome === first.lastOutcome) ? first.lastOutcome : undefined};
      }
      if (!counts.missTotal && !counts.hintTotal) {
        // With no recorded slip, additional proven clean outcomes extend the
        // existing streak. Unclear and not-reached outcomes leave it alone.
        return TokenMastery.make({...counts,
          cleanStreak: samples.every(t => t.cleanStreak === t.cleanTotal) ? counts.cleanTotal : 0,
          lastOutcome: counts.cleanTotal === rounds ? "clean" : undefined});
      }
      return TokenMastery.make(counts);
    });
    const snapshot = {revision: document.revision, rounds, tokens};
    const encoded = JSON.stringify(MasterySnapshot.encode(snapshot));
    const matching = histories.filter(history => JSON.stringify(MasterySnapshot.encode(history.snapshot)) === encoded);
    // Legacy writers drop unknown fields on saveMastery. Prefer retained
    // evidence when it describes exactly the reconciled aggregate.
    return matching.find(history => history.evidence) ?? matching[0] ?? {snapshot, tokenTexts: texts};
  },
};

function alignedHistory(stored: StoredMastery, document: ScriptDocument, texts: readonly string[]): boolean {
  const {snapshot, tokenTexts} = stored;
  return snapshot.revision === document.revision && sameTexts(tokenTexts, texts)
    && snapshot.tokens.length === tokenTexts.length
    && snapshot.rounds >= 0
    && snapshot.tokens.every(t => Math.min(t.cleanTotal, t.cleanStreak, t.missTotal, t.hintTotal) >= 0
      && t.cleanStreak <= t.cleanTotal && t.cleanTotal + t.missTotal + t.hintTotal <= snapshot.rounds);
}

/** Element-wise equality: canonically equivalent spellings are equal. */
function sameTexts(a: readonly string[], b: readonly string[]): boolean {
  return a.length === b.length && a.every((text, index) => canonical(text) === canonical(b[index] as string));
}

/** A script with the bookkeeping the library screen needs. */
export interface StoredScript {
  script: Script;
  createdAt: Date;
  updatedAt: Date;
  archivedAt?: Date | undefined;
  deletedAt?: Date | undefined;
  sortOrder: number;
  /** Seconds. */
  targetDuration?: number | undefined;
}

export const StoredScript = {
  id: (stored: StoredScript): UUID => stored.script.id,
};

/** One rehearsal take in a list, without its full detail. */
export interface StoredTake {
  id: UUID;
  scriptID: UUID;
  revision: ScriptRevision;
  mode: TakeMode;
  startedAt: Date;
  /** Seconds. */
  duration: number;
  /** From 0 to 1. */
  fromMemory: number;
  /** From 0 to 1. */
  accuracy: number;
  hasAudio: boolean;
  deletedAt?: Date | undefined;
}

export interface ChatThread {
  id: UUID;
  scriptID: UUID;
  title: string;
  createdAt: Date;
  updatedAt: Date;
}

/** Sentinel dates for "never": 0001-01-01 and 4001-01-01. */
export const distantPast = (): Date => new Date(-62_135_596_800_000);
export const distantFuture = (): Date => new Date(64_092_211_200_000);

/** Timestamps that sync compares. They are whole milliseconds so they survive the ISO 8601 text in Drive file properties.
 *  A JavaScript Date already holds whole milliseconds, so `millis` needs no rounding here. */
export const SyncTime = {
  millis(date: Date): number {
    return date.getTime();
  },

  date(millis: number): Date {
    return new Date(millis);
  },

  now(): Date {
    return SyncTime.date(SyncTime.millis(new Date()));
  },

  /** The time for a local edit: now, but always later than the version being edited, so the edit wins even if this clock is behind. */
  stamp(after: Date | undefined): Date {
    if (after === undefined) return SyncTime.now();
    return SyncTime.date(Math.max(SyncTime.millis(new Date()), SyncTime.millis(after) + 1));
  },

  /** "2026-12-10T09:30:00.123Z". Expanded positive years are written without a sign or extra leading zero. */
  text(date: Date): string {
    const text = new Date(SyncTime.millis(date)).toISOString();
    return text.startsWith("+") ? String(Number(text.slice(1, 7))) + text.slice(7) : text;
  },

  parse(text: string): Date | undefined {
    if (!text.endsWith("Z")) return undefined;
    const parts = text.slice(0, -1).split(".");
    if (!parts[0] || parts.length > 2) return undefined;
    const base = parseWholeSeconds(parts[0]!);
    if (base === undefined) return undefined;
    let ms = base;
    if (parts.length === 2) {
      const fraction = parts[1]!;
      if (!fraction || /[^0-9]/.test(fraction)) return undefined;
      ms += Number(fraction.slice(0, 3).padEnd(3, "0"));
    }
    const date = SyncTime.date(ms);
    return Number.isFinite(date.getTime()) ? date : undefined;
  },
};

/** Splits once on `separator`, omitting empty pieces and only counting a split that produced one. */
export function splitOnce(text: string, separator: string): string[] {
  const result: string[] = [];
  let start = 0;
  for (let index = 0; index < text.length; index++) {
    if (text[index] !== separator) continue;
    if (index > start) result.push(text.slice(start, index));
    start = index + 1;
    if (result.length === 1) break;
  }
  if (start < text.length) result.push(text.slice(start));
  return result;
}

/** Parses "yyyy-MM-ddTHH:mm:ssZ". */
function parseWholeSeconds(text: string): number | undefined {
  const match = /^(\d{4,6})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})$/.exec(text);
  if (!match || match[0] !== text || (match[1]!.length > 4 && match[1]!.startsWith("0"))) return undefined;
  const [year, month, day, hour, minute, second] = match.slice(1).map(Number) as [number, number, number, number, number, number];
  const date = new Date(0);
  date.setUTCFullYear(year, month - 1, day);
  date.setUTCHours(hour, minute, second, 0);
  const valid = date.getUTCFullYear() === year && date.getUTCMonth() === month - 1 && date.getUTCDate() === day
    && date.getUTCHours() === hour && date.getUTCMinutes() === minute && date.getUTCSeconds() === second;
  return valid ? date.getTime() : undefined;
}

/** JSON for stored blobs and sync files. Sorted keys make equal values encode to equal bytes. */
export const JSONCoding = {
  encode(value: JSONValue): Uint8Array {
    return encodeJSONBytes(value);
  },
  decode<T>(decode: (value: JSONValue, path: string) => T, data: Uint8Array): T {
    return decode(decodeJSONBytes(data), "");
  },
};
