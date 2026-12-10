import { readFileSync } from "node:fs";
import { expect, test } from "vitest";
import {
  ProviderID, ChatRole, ChatPart, ChatMessage, ScriptEditProposal, ScriptEditProposalStatus,
  JudgeDifficulty, JudgeQuestion, JudgeAnswer, JudgeFeedback, JudgeFeedbackCoverage, JudgeExchange, JSONValue,
} from "../../src/CoachAgent/index.ts";
import { asArray, asObject, asString, decodeData, requiredField, type JSONValue as WireValue } from "../../src/Support/JSONCoding.ts";

function roundTrip<T>(codec: { encode(value: T): WireValue; decode(value: WireValue): T }, value: T, wire: WireValue): void {
  expect(codec.encode(value)).toEqual(wire);
  expect(codec.decode(JSONValue.parse(JSON.stringify(wire)))).toStrictEqual(value);
  expect(codec.encode(codec.decode(wire))).toEqual(wire);
}

const id = "00000000-0000-0000-0000-0000000000AA";
const scriptID = "00000000-0000-0000-0000-0000000000BB";
const date = new Date("2001-01-01T00:00:01.125Z");
const parts: [ChatPart, WireValue][] = [
  [{ kind: "text", text: "你好" }, { text: { _0: "你好" } }],
  [{ kind: "context", text: "Script context" }, { context: { _0: "Script context" } }],
  [{ kind: "toolCall", id: "call", name: "get_script", argumentsJSON: '{"x": 1}' }, { toolCall: { id: "call", name: "get_script", argumentsJSON: '{"x": 1}' } }],
  [{ kind: "toolResult", callID: "call", name: "get_script", content: "Result", isError: false }, { toolResult: { callID: "call", name: "get_script", content: "Result", isError: false } }],
  [{ kind: "toolResult", callID: "call", name: "get_script", content: "Error", isError: true }, { toolResult: { callID: "call", name: "get_script", content: "Error", isError: true } }],
  [{ kind: "providerData", provider: "claude", json: '{"signature":"abc"}' }, { providerData: { provider: "claude", json: '{"signature":"abc"}' } }],
];
const question = JudgeQuestion.make("Why?", [0, 2]);
const answer = JudgeAnswer.make({ text: "Because", duration: 1.75, fillerCount: 1, longestPause: 0.25 });
const feedback = JudgeFeedback.make({ coverage: "partial", strengths: "Clear", nextTime: "Explain", sentences: [2] });
const questionWire = { text: "Why?", sentences: [0, 2] };
const answerWire = { text: "Because", duration: 1.75, fillerCount: 1, longestPause: 0.25 };
const feedbackWire = { coverage: "partial", strengths: "Clear", nextTime: "Explain", sentences: [2] };

test("ProviderID", () => {
  for (const value of ["openRouter", "claude", "gemini"] as const) roundTrip(ProviderID, value, value);
});
test("ChatRole", () => {
  for (const value of ["user", "assistant"] as const) roundTrip(ChatRole, value, value);
});
test.each(parts)("ChatPart $kind", (value, wire) => roundTrip(ChatPart, value, wire));
test("ChatMessage with and without provider", () => {
  const base = { id, createdAt: date, parts: parts.map(([value]) => value) };
  const wire = { id, createdAt: 1.125, parts: parts.map(([, value]) => value) };
  roundTrip(ChatMessage, ChatMessage.make({ ...base, role: "assistant", provider: "claude" }), { ...wire, role: "assistant", provider: "claude" });
  roundTrip(ChatMessage, ChatMessage.make({ ...base, role: "user" }), { ...wire, role: "user" });
  expect(ChatMessage.decode({ ...wire, role: "user", provider: null }).provider).toBeUndefined();
});
test("chat history from an unknown provider round trips without enabling it", () => {
  const wire: WireValue = { id, createdAt: 1.125, role: "assistant", provider: "onDevice",
    parts: [{ text: { _0: "Old answer" } }, { providerData: { provider: "onDevice", json: "{}" } }] };
  const message = ChatMessage.decode(wire);
  expect(ChatMessage.text(message)).toBe("Old answer");
  expect(ChatMessage.encode(message)).toEqual(wire);
  expect(ProviderID.allCases).not.toContain("onDevice");
  expect(() => ProviderID.decode("onDevice")).toThrow();
});
test("ScriptEditProposal status", () => {
  for (const value of ["pending", "accepted", "rejected"] as const) roundTrip(ScriptEditProposalStatus, value, value);
});
test("ScriptEditProposal", () => {
  for (const status of ["pending", "accepted", "rejected"] as const) {
    const value = { id, scriptID, original: "old", replacement: "new", reason: "Clearer", status };
    roundTrip(ScriptEditProposal, ScriptEditProposal.make(value), value);
  }
});
test("JudgeDifficulty", () => {
  for (const value of ["gentle", "standard", "tough"] as const) roundTrip(JudgeDifficulty, value, value);
});
test("JudgeQuestion", () => {
  roundTrip(JudgeQuestion, question, questionWire);
  roundTrip(JudgeQuestion, JudgeQuestion.make("Why?"), { text: "Why?", sentences: [] });
});
test("JudgeAnswer with and without longestPause", () => {
  roundTrip(JudgeAnswer, answer, answerWire);
  roundTrip(JudgeAnswer, JudgeAnswer.make({ text: "", duration: 0 }), { text: "", duration: 0, fillerCount: 0 });
  expect(JudgeAnswer.decode({ ...answerWire, longestPause: null }).longestPause).toBeUndefined();
});
test("JudgeFeedback coverage", () => {
  for (const value of ["strong", "partial", "missing"] as const) roundTrip(JudgeFeedbackCoverage, value, value);
});
test("JudgeFeedback", () => {
  for (const coverage of ["strong", "partial", "missing"] as const) {
    roundTrip(JudgeFeedback, { ...feedback, coverage }, { ...feedbackWire, coverage });
  }
});
test("JudgeExchange with and without optional fields", () => {
  const base = { id, question, askedAt: date };
  const wire = { id, question: questionWire, askedAt: 1.125 };
  roundTrip(JudgeExchange, JudgeExchange.make(base), wire);
  roundTrip(JudgeExchange, JudgeExchange.make({ ...base, answer, feedback, askedBy: "gemini", assessedBy: "claude" }),
    { ...wire, answer: answerWire, feedback: feedbackWire, askedBy: "gemini", assessedBy: "claude" });
  expect(JudgeExchange.decode({ ...wire, answer: null, feedback: null, askedBy: null, assessedBy: null })).toStrictEqual(JudgeExchange.make(base));
});
test("JSONValue", () => {
  for (const value of [null, true, false, 1.25, "你好", [1, null], { nested: [false, { text: "value" }] }] satisfies WireValue[]) {
    roundTrip(JSONValue, value, value);
    expect(JSONValue.parse(JSONValue.jsonString(value))).toEqual(value);
  }
});

const fixture = new URL("../../fixtures/wire.json", import.meta.url);
function wirePayloads(kind: string, key: string): WireValue[] {
  const root = asObject(JSONValue.parse(readFileSync(fixture, "utf8")));
  return requiredField(root, "remoteFiles", asArray).flatMap((file) => {
    const { name, data } = asObject(file);
    if (data === undefined || data === null) return []; // Binary audio has no envelope.
    const envelope = asObject(typeof data === "string" ? JSONValue.parse(data) : data);
    if (envelope.kind !== kind) return [];
    const path = asString(name);
    const payload = requiredField(envelope, "payload", asObject, path);
    const bytes = requiredField(payload, key, decodeData, path);
    return [JSONValue.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes))];
  });
}

test("wire: every messageData", () => {
  const messages = wirePayloads("message", "messageData");
  expect(messages).toHaveLength(3);
  for (const original of messages) expect(ChatMessage.encode(ChatMessage.decode(original))).toEqual(original);
});
test("wire: every proposalData", () => {
  const proposals = wirePayloads("proposal", "proposalData");
  expect(proposals).toHaveLength(3);
  for (const original of proposals) expect(ScriptEditProposal.encode(ScriptEditProposal.decode(original))).toEqual(original);
});
test("wire: CoachAgent fields inside every sessionData", () => {
  const sessions = wirePayloads("judge", "sessionData");
  expect(sessions).toHaveLength(1);
  for (const original of sessions) {
    const session = asObject(original);
    const difficulty = requiredField(session, "difficulty", JudgeDifficulty.decode);
    expect(JudgeDifficulty.encode(difficulty)).toEqual(session.difficulty);
    const exchanges = requiredField(session, "exchanges", asArray);
    expect(exchanges).toHaveLength(2);
    for (const exchange of exchanges) expect(JudgeExchange.encode(JudgeExchange.decode(exchange))).toEqual(exchange);
  }
});
