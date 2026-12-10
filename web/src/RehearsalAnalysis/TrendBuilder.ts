import type { ScriptDocument } from "../ScriptModel/index.ts";
import {
  asInt, asNumber, asObject, decodeDate, encodeDate, join, optionalField, requiredField, type JSONObject, type JSONValue, encodePreciseDate,
} from "../Support/JSONCoding.ts";
import type { UUID } from "../Support/UUID.ts";
import { ReportBuilder } from "./ReportBuilder.ts";
import { decodeItems, decodeUUID, TakeMode, type TakeDetail } from "./Types.ts";

export interface TrendPoint {
  takeID: UUID;
  date: Date;
  /** Sub-millisecond precision that JS Date cannot round-trip; survives structuredClone but is not a JSON key. */
  dateReferenceSeconds?: number | undefined;
  fromMemory: number;
  accuracy: number;
  duration: number;
  pace?: number | undefined;
}

export const TrendPoint = {
  id(value: TrendPoint): UUID { return value.takeID; },
  make(value: TrendPoint): TrendPoint { return structuredClone(value); },
  encode(value: TrendPoint): JSONObject {
    const object: JSONObject = {
      takeID: value.takeID, date: encodePreciseDate(value.date, value.dateReferenceSeconds),
      fromMemory: value.fromMemory, accuracy: value.accuracy, duration: value.duration,
    };
    if (value.pace !== undefined) object.pace = value.pace;
    return object;
  },
  decode(value: JSONValue, path = ""): TrendPoint {
    const object = asObject(value, path);
    const seconds = requiredField(object, "date", asNumber, path);
    const date = decodeDate(seconds, join(path, "date"));
    return {
      takeID: requiredField(object, "takeID", decodeUUID, path),
      date,
      ...(encodeDate(date) === seconds ? {} : { dateReferenceSeconds: seconds }),
      fromMemory: requiredField(object, "fromMemory", asNumber, path),
      accuracy: requiredField(object, "accuracy", asNumber, path),
      duration: requiredField(object, "duration", asNumber, path),
      pace: optionalField(object, "pace", asNumber, path),
    };
  },
};

/** A sentence that keeps causing trouble across recent takes. */
export interface PersistentTrouble {
  sentence: number;
  /** How many of the recent takes listed it as a trouble spot. */
  takes: number;
  /** Its trouble scores added up over those takes. */
  totalScore: number;
}

export const PersistentTrouble = {
  make(value: PersistentTrouble): PersistentTrouble { return { ...value }; },
  encode({ sentence, takes, totalScore }: PersistentTrouble): JSONObject { return { sentence, takes, totalScore }; },
  decode(value: JSONValue, path = ""): PersistentTrouble {
    const object = asObject(value, path);
    return {
      sentence: requiredField(object, "sentence", asInt, path),
      takes: requiredField(object, "takes", asInt, path),
      totalScore: requiredField(object, "totalScore", asNumber, path),
    };
  },
};

/** Latest take minus first take. */
export interface TrendChange {
  fromMemory: number;
  accuracy: number;
  duration: number;
  pace?: number | undefined;
}

export const TrendChange = {
  make(value: TrendChange): TrendChange { return { ...value }; },
  encode({ fromMemory, accuracy, duration, pace }: TrendChange): JSONObject {
    const object: JSONObject = { fromMemory, accuracy, duration };
    if (pace !== undefined) object.pace = pace;
    return object;
  },
  decode(value: JSONValue, path = ""): TrendChange {
    const object = asObject(value, path);
    return {
      fromMemory: requiredField(object, "fromMemory", asNumber, path),
      accuracy: requiredField(object, "accuracy", asNumber, path),
      duration: requiredField(object, "duration", asNumber, path),
      pace: optionalField(object, "pace", asNumber, path),
    };
  },
};

export interface TrendReport {
  /** Oldest first. */
  points: TrendPoint[];
  /** Most often first, then highest total score. */
  persistentTrouble: PersistentTrouble[];
  bestFromMemory?: number | undefined;
  /** Undefined until there are two takes. */
  change?: TrendChange | undefined;
}

export const TrendReport = {
  make(value: TrendReport): TrendReport { return structuredClone(value); },
  encode(value: TrendReport): JSONObject {
    const object: JSONObject = { points: value.points.map(TrendPoint.encode), persistentTrouble: value.persistentTrouble.map(PersistentTrouble.encode) };
    if (value.bestFromMemory !== undefined) object.bestFromMemory = value.bestFromMemory;
    if (value.change !== undefined) object.change = TrendChange.encode(value.change);
    return object;
  },
  decode(value: JSONValue, path = ""): TrendReport {
    const object = asObject(value, path);
    return {
      points: requiredField(object, "points", decodeItems(TrendPoint.decode), path),
      persistentTrouble: requiredField(object, "persistentTrouble", decodeItems(PersistentTrouble.decode), path),
      bestFromMemory: optionalField(object, "bestFromMemory", asNumber, path),
      change: optionalField(object, "change", TrendChange.decode, path),
    };
  },
};

/** Progress over time for the current version of a script, from its full runs and timed runs.
 * Drills are left out: they cover only part of the script, so their numbers don't compare. */
export const TrendBuilder = {
  recentTakes: 5,
  /** A sentence is persistent trouble when it was a trouble spot in at least this many recent takes. */
  persistentAfter: 2,

  trend(takes: readonly TakeDetail[], document: ScriptDocument): TrendReport {
    const graded = takes.filter((take) => take.revision === document.revision && TakeMode.updatesMastery(take.mode))
      .sort((a, b) => takeDateSeconds(a) - takeDateSeconds(b))
      .map((take) => ({ take, report: ReportBuilder.report(take, document) }));

    const points = graded.map(({ take, report }): TrendPoint => {
      const date = new Date(take.startedAt.getTime());
      const seconds = takeDateSeconds(take);
      return {
        takeID: take.id, date, fromMemory: report.fromMemory,
        accuracy: report.accuracy, duration: report.duration, pace: report.pace,
        ...(encodeDate(date) === seconds ? {} : { dateReferenceSeconds: seconds }),
      };
    });

    const trouble = new Map<number, PersistentTrouble>();
    for (const spot of graded.slice(-TrendBuilder.recentTakes).flatMap(({ report }) => report.troubleSpots)) {
      const entry = trouble.get(spot.sentence) ?? { sentence: spot.sentence, takes: 0, totalScore: 0 };
      entry.takes += 1;
      entry.totalScore += spot.score;
      trouble.set(spot.sentence, entry);
    }
    const persistent = [...trouble.values()].filter((entry) => entry.takes >= TrendBuilder.persistentAfter)
      .sort((a, b) => b.takes - a.takes || b.totalScore - a.totalScore || a.sentence - b.sentence);

    let change: TrendChange | undefined;
    const first = points[0];
    const latest = points.at(-1);
    if (points.length >= 2 && first !== undefined && latest !== undefined) {
      change = {
        fromMemory: latest.fromMemory - first.fromMemory,
        accuracy: latest.accuracy - first.accuracy,
        duration: latest.duration - first.duration,
        pace: latest.pace === undefined || first.pace === undefined ? undefined : latest.pace - first.pace,
      };
    }

    return {
      points,
      persistentTrouble: persistent,
      bestFromMemory: first === undefined ? undefined : points.reduce((best, point) => Math.max(best, point.fromMemory), first.fromMemory),
      change,
    };
  },
};

function takeDateSeconds(take: TakeDetail): number {
  return encodePreciseDate(take.startedAt, take.startedAtReferenceSeconds);
}
