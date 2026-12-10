import { JudgeDifficulty, JudgeExchange } from "../CoachAgent/index.ts";
import {
  asArray, asNumber, asObject, asString, comparePreciseDates, decodeDate, DecodingError, encodeDate, encodePreciseDate, join, requiredField, type JSONObject, type JSONValue,
} from "../Support/JSONCoding.ts";
import { newUUID, parseUUID, type UUID } from "../Support/UUID.ts";
import type { CoachDatabase } from "./Schema.ts";
import { touch } from "./SyncedModel.ts";
import { distantPast, JSONCoding, StorageError, SyncTime } from "./Values.ts";

/** One question-and-answer practice with the judge. */
export interface JudgeSession {
  id: UUID;
  scriptID: UUID;
  difficulty: JudgeDifficulty;
  startedAt: Date;
  startedAtReferenceSeconds?: number | undefined;
  exchanges: JudgeExchange[];
}

function decodeUUID(value: JSONValue, path: string): UUID {
  const id = parseUUID(asString(value, path));
  if (id === undefined) throw new DecodingError(path, "expected a UUID");
  return id;
}

export const JudgeSession = {
  make({ id = newUUID(), scriptID, difficulty, startedAt = new Date(), exchanges = [], startedAtReferenceSeconds }:
    Pick<JudgeSession, "scriptID" | "difficulty"> & Partial<JudgeSession>): JudgeSession {
    return { id, scriptID, difficulty, startedAt, exchanges,
      ...(startedAtReferenceSeconds === undefined ? {} : { startedAtReferenceSeconds }) };
  },
  encode: (session: JudgeSession): JSONObject => ({
    id: session.id, scriptID: session.scriptID, difficulty: session.difficulty, startedAt: encodePreciseDate(session.startedAt, session.startedAtReferenceSeconds),
    exchanges: session.exchanges.map(JudgeExchange.encode),
  }),
  decode(value: JSONValue, path = ""): JudgeSession {
    const object = asObject(value, path);
    const seconds = requiredField(object, "startedAt", asNumber, path);
    const startedAt = decodeDate(seconds, join(path, "startedAt"));
    return {
      id: requiredField(object, "id", decodeUUID, path),
      scriptID: requiredField(object, "scriptID", decodeUUID, path),
      difficulty: requiredField(object, "difficulty", JudgeDifficulty.decode, path),
      startedAt,
      ...(encodeDate(startedAt) === seconds ? {} : { startedAtReferenceSeconds: seconds }),
      exchanges: requiredField(object, "exchanges", (items, p) => asArray(items, p).map((item, index) => JudgeExchange.decode(item, join(p, index))), path),
    };
  },
};

export class JudgeRepository {
  readonly database: CoachDatabase;

  constructor(database: CoachDatabase) {
    this.database = database;
  }

  /** Stores the session as it is now: save after each question, answer and feedback. */
  save(session: JudgeSession): Promise<void> {
    const seconds = encodePreciseDate(session.startedAt, session.startedAtReferenceSeconds);
    return this.database.withContext(["judge"], "readwrite", async (context) => {
      const record = await context.get("judge", session.id);
      if (record) {
        if (record.deletedAt !== undefined) return;
        const current = JSONCoding.decode(JudgeSession.decode, record.sessionData);
        const data = JSONCoding.encode(JudgeSession.encode(mergeJudgeSessions(current, session)));
        if (sameBytes(record.sessionData, data)) return;
        record.sessionData = data;
        touch(record);
        await context.put("judge", record);
      } else {
        const made = {
          id: session.id, scriptID: session.scriptID, startedAt: session.startedAt,
          ...(seconds === encodeDate(session.startedAt) ? {} : { startedAtReferenceSeconds: seconds }),
          sessionData: JSONCoding.encode(JudgeSession.encode(session)),
          updatedAt: distantPast(), needsUpload: false,
        };
        touch(made);
        await context.put("judge", made);
      }
    });
  }

  /** The script's sessions, newest first, without deleted ones. */
  async sessions(scriptID: UUID): Promise<JudgeSession[]> {
    const records = await this.database.withContext(["judge"], "readonly", (context) => context.allWhere("judge", "scriptID", scriptID));
    const sessions: JudgeSession[] = [];
    for (const record of records
      .filter((record) => record.deletedAt === undefined)
      .sort((a, b) => comparePreciseDates(b.startedAt, b.startedAtReferenceSeconds, a.startedAt, a.startedAtReferenceSeconds))) {
      try {
        sessions.push(JSONCoding.decode(JudgeSession.decode, record.sessionData));
      } catch {
        // Unreadable sessions are left out.
      }
    }
    return sessions;
  }

  delete(id: UUID): Promise<void> {
    return this.database.withContext(["judge"], "readwrite", async (context) => {
      const record = await context.get("judge", id);
      if (!record) throw StorageError.notFound();
      record.deletedAt = SyncTime.now();
      touch(record);
      await context.put("judge", record);
    });
  }
}

/** Questions and their answers are added once, by exchange ID. A stale snapshot may
 *  contribute a new question or finish an unanswered one, but cannot undo a saved answer. */
export function mergeJudgeSessions(current: JudgeSession, incoming: JudgeSession): JudgeSession {
  const exchanges = new Map(current.exchanges.map(exchange => [exchange.id, exchange]));
  for (const exchange of incoming.exchanges) {
    const saved = exchanges.get(exchange.id);
    if (!saved) {
      exchanges.set(exchange.id, exchange);
      continue;
    }
    const answer = saved.answer ?? exchange.answer;
    const matchingAnswer = saved.answer === undefined || (exchange.answer !== undefined
      && JSON.stringify(saved.answer) === JSON.stringify(exchange.answer));
    exchanges.set(exchange.id, {
      ...saved, answer,
      feedback: saved.feedback ?? (matchingAnswer ? exchange.feedback : undefined),
      assessedBy: saved.assessedBy ?? (matchingAnswer ? exchange.assessedBy : undefined),
    });
  }
  return { ...current, exchanges: [...exchanges.values()] };
}

function sameBytes(a: Uint8Array, b: Uint8Array): boolean {
  return a.length === b.length && a.every((byte, index) => byte === b[index]);
}
