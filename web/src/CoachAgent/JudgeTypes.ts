// The judge's data types, kept apart from the Judge class so the app's first page,
// which reads and writes these, does not have to load the judge itself.
import {
  asArray, asInt, asNumber, asObject, asString, decodeDate, decodeRawValue, encodeDate, encodePreciseDate, join, optionalField,
  requiredField, type JSONObject, type JSONValue,
} from "../Support/JSONCoding.ts";
import { trimmingWhitespacesAndNewlines } from "../Support/Text.ts";
import { newUUID, type UUID } from "../Support/UUID.ts";
import { decodeUUID, ProviderID } from "./Types.ts";

// Shared contract: Judge produces these, Rehearsal fills in answers, Storage persists them.
export type JudgeDifficulty = "gentle" | "standard" | "tough";
export const JudgeDifficulty = {
  allCases: ["gentle", "standard", "tough"] as const,
  encode: (difficulty: JudgeDifficulty): string => difficulty,
  decode: (value: JSONValue, path = ""): JudgeDifficulty => decodeRawValue(value, JudgeDifficulty.allCases, path),
};

function decodeSentences(value: JSONValue, path: string): number[] {
  return asArray(value, path).map((sentence, index) => asInt(sentence, join(path, index)));
}

export interface JudgeQuestion {
  text: string;
  /** Zero-based indices into `ScriptDocument.sentences`. */
  sentences: number[];
}
export const JudgeQuestion = {
  make: (text: string, sentences: number[] = []): JudgeQuestion => ({ text, sentences }),
  encode: ({ text, sentences }: JudgeQuestion): JSONObject => ({ text, sentences }),
  decode(value: JSONValue, path = ""): JudgeQuestion {
    const fields = asObject(value, path);
    return { text: requiredField(fields, "text", asString, path), sentences: requiredField(fields, "sentences", decodeSentences, path) };
  },
};

/** What the student said, from speech-to-text, with how it was said. */
export interface JudgeAnswer {
  text: string;
  /** From the first word to the last, in seconds. */
  duration: number;
  fillerCount: number;
  /** The longest silence between two words, when the recogniser gave word times. */
  longestPause?: number;
}
export const JudgeAnswer = {
  make({ text, duration, fillerCount = 0, longestPause }: Pick<JudgeAnswer, "text" | "duration"> & Partial<JudgeAnswer>): JudgeAnswer {
    return { text, duration, fillerCount, longestPause };
  },
  isEmpty: (answer: JudgeAnswer): boolean => !trimmingWhitespacesAndNewlines(answer.text),
  encode({ text, duration, fillerCount, longestPause }: JudgeAnswer): JSONObject {
    const fields: JSONObject = { text, duration, fillerCount };
    if (longestPause !== undefined) fields.longestPause = longestPause;
    return fields;
  },
  decode(value: JSONValue, path = ""): JudgeAnswer {
    const fields = asObject(value, path);
    return {
      text: requiredField(fields, "text", asString, path), duration: requiredField(fields, "duration", asNumber, path),
      fillerCount: requiredField(fields, "fillerCount", asInt, path), longestPause: optionalField(fields, "longestPause", asNumber, path),
    };
  },
};

/** How well the answer met the question. Evidence for the student, not a score. */
export type JudgeFeedbackCoverage = "strong" | "partial" | "missing";
export const JudgeFeedbackCoverage = {
  encode: (coverage: JudgeFeedbackCoverage): string => coverage,
  decode: (value: JSONValue, path = ""): JudgeFeedbackCoverage => decodeRawValue(value, ["strong", "partial", "missing"], path),
};

export interface JudgeFeedback {
  coverage: JudgeFeedbackCoverage;
  strengths: string;
  nextTime: string;
  /** Zero-based indices of sentences that hold material for a stronger answer. */
  sentences: number[];
}
export const JudgeFeedback = {
  Coverage: JudgeFeedbackCoverage,
  make({ coverage, strengths, nextTime, sentences = [] }: Omit<JudgeFeedback, "sentences"> & Partial<Pick<JudgeFeedback, "sentences">>): JudgeFeedback {
    return { coverage, strengths, nextTime, sentences };
  },
  encode: ({ coverage, strengths, nextTime, sentences }: JudgeFeedback): JSONObject => ({ coverage, strengths, nextTime, sentences }),
  decode(value: JSONValue, path = ""): JudgeFeedback {
    const fields = asObject(value, path);
    return {
      coverage: requiredField(fields, "coverage", JudgeFeedbackCoverage.decode, path), strengths: requiredField(fields, "strengths", asString, path),
      nextTime: requiredField(fields, "nextTime", asString, path), sentences: requiredField(fields, "sentences", decodeSentences, path),
    };
  },
};

/** One question of a judge session, with the answer and feedback once they exist. */
export interface JudgeExchange {
  id: UUID;
  question: JudgeQuestion;
  answer?: JudgeAnswer;
  feedback?: JudgeFeedback;
  /** The AI that asked, and the one that gave the feedback. */
  askedBy?: ProviderID;
  assessedBy?: ProviderID;
  askedAt: Date;
  /** Sub-millisecond precision that JS Date cannot round-trip; survives structuredClone but is not a JSON key. */
  askedAtReferenceSeconds?: number | undefined;
}
export const JudgeExchange = {
  make({ id = newUUID(), question, answer, feedback, askedBy, assessedBy, askedAt = new Date(), askedAtReferenceSeconds }: Pick<JudgeExchange, "question"> & Partial<JudgeExchange>): JudgeExchange {
    return { id, question, answer, feedback, askedBy, assessedBy, askedAt,
      ...(askedAtReferenceSeconds === undefined ? {} : { askedAtReferenceSeconds }) };
  },
  encode(exchange: JudgeExchange): JSONObject {
    const fields: JSONObject = { id: exchange.id.toUpperCase(), question: JudgeQuestion.encode(exchange.question), askedAt: encodePreciseDate(exchange.askedAt, exchange.askedAtReferenceSeconds) };
    if (exchange.answer !== undefined) fields.answer = JudgeAnswer.encode(exchange.answer);
    if (exchange.feedback !== undefined) fields.feedback = JudgeFeedback.encode(exchange.feedback);
    if (exchange.askedBy !== undefined) fields.askedBy = exchange.askedBy;
    if (exchange.assessedBy !== undefined) fields.assessedBy = exchange.assessedBy;
    return fields;
  },
  decode(value: JSONValue, path = ""): JudgeExchange {
    const fields = asObject(value, path);
    const seconds = requiredField(fields, "askedAt", asNumber, path);
    const askedAt = decodeDate(seconds, join(path, "askedAt"));
    return {
      id: requiredField(fields, "id", decodeUUID, path), question: requiredField(fields, "question", JudgeQuestion.decode, path),
      answer: optionalField(fields, "answer", JudgeAnswer.decode, path), feedback: optionalField(fields, "feedback", JudgeFeedback.decode, path),
      askedBy: optionalField(fields, "askedBy", ProviderID.decode, path), assessedBy: optionalField(fields, "assessedBy", ProviderID.decode, path),
      askedAt,
      ...(encodeDate(askedAt) === seconds ? {} : { askedAtReferenceSeconds: seconds }),
    };
  },
};
