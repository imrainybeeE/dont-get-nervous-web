import { describe, expect, test } from "vitest";
import { ChatMessage, CoachTools, GeminiProvider, JSONValue, type ProviderErrorReason } from "../../src/CoachAgent/index.ts";
import { collect, message, MixedHistory, noSleep, NoTools, providerData, sse, Stub, StubResponse, stubKey, text, texts, toolCall, user } from "./TestSupport.ts";

const created = ["interaction.created", '{"interaction":{"id":"int_1","status":"in_progress","object":"interaction","model":"gemini-3.8-flash"},"event_type":"interaction.created"}'] as const;
const hello = sse([
  created,
  ["step.start", '{"index":0,"step":{"content":[{"text":"Once","type":"text"}],"type":"model_output"},"event_type":"step.start"}'],
  ["step.delta", '{"index":0,"delta":{"text":" upon a time.","type":"text"},"event_type":"step.delta"}'],
  ["step.stop", '{"index":0,"event_type":"step.stop"}'],
  ["interaction.completed", '{"interaction":{"id":"int_1","status":"completed","usage":{"total_tokens":15}},"event_type":"interaction.completed"}'],
]);
const functionCall = (fragments: string[]) => sse([
  created,
  ["step.start", '{"index":0,"step":{"type":"thought","signature":"abc"},"event_type":"step.start"}'],
  ["step.delta", '{"index":0,"delta":{"type":"thought_signature","signature":"abc123"},"event_type":"step.delta"}'],
  ["step.stop", '{"index":0,"event_type":"step.stop"}'],
  ["step.start", '{"index":1,"step":{"type":"model_output","content":[]},"event_type":"step.start"}'],
  ["step.delta", '{"index":1,"delta":{"type":"text","text":"Let me look."},"event_type":"step.delta"}'],
  ["step.stop", '{"index":1,"event_type":"step.stop"}'],
  ["step.start", '{"index":2,"step":{"type":"function_call","id":"fc_7","name":"search_script"},"event_type":"step.start"}'],
  ...fragments.map((fragment) => ["step.delta", JSONValue.jsonString({ index: 2, event_type: "step.delta", delta: { type: "arguments_delta", arguments: fragment } })] as const),
  ["step.stop", '{"index":2,"event_type":"step.stop"}'],
  ["interaction.status_update", '{"interaction_id":"int_1","status":"requires_action","event_type":"interaction.status_update"}'],
  ["interaction.completed", '{"interaction":{"id":"int_1","status":"requires_action"},"event_type":"interaction.completed"}'],
]);
const history = [user("Hi")];
const respond = async (responses: StubResponse[]) => {
  const stub = new Stub(responses);
  const provider = GeminiProvider.make({ apiKey: stubKey, fetch: stub.fetch, endpoint: stub.endpoint, retry: noSleep });
  return collect(provider.respond("S", history, CoachTools.specs, NoTools));
};
const get = JSONValue.subscript;

describe("GeminiEncoding", () => {
  const provider = GeminiProvider.make({ apiKey: stubKey });
  test("snapshot of mixed history", () => {
    const body = provider.requestBody("SYSTEM", GeminiProvider.steps(MixedHistory.messages), MixedHistory.tools);
    expect(JSONValue.jsonString(body)).toBe(expectedSnapshot);
  });
  test("thought signatures are replayed unchanged", () => {
    const raw = JSONValue.array(JSONValue.parse(MixedHistory.geminiRaw))!;
    const steps = GeminiProvider.steps(MixedHistory.messages);
    const start = steps.findIndex((step) => JSONValue.jsonString(step) === JSONValue.jsonString(raw[0]!));
    expect(start).toBeGreaterThanOrEqual(0);
    expect(steps.slice(start, start + raw.length)).toEqual(raw);
    expect(steps.filter((step) => get(step, "type") === "thought")).toHaveLength(1);
  });
  test("settings", () => {
    const body = provider.requestBody("S", [], CoachTools.specs);
    expect(get(body, "model")).toBe("gemini-3.8-flash");
    expect(get(body, "generation_config")).toEqual({ thinking_level: "low", thinking_summaries: "none" });
    expect(get(body, "store")).toBe(false);
    expect(get(body, "stream")).toBe(true);
    const tools = JSONValue.array(get(body, "tools"))!;
    expect(tools.every((tool) => get(tool, "type") === "function" && get(get(tool, "parameters"), "additionalProperties") === false)).toBe(true);
  });
  test("headers", async () => {
    const stub = new Stub([StubResponse.sse(hello)]);
    const key = "g-test";
    const provider = GeminiProvider.make({ apiKey: () => key, fetch: stub.fetch, endpoint: stub.endpoint });
    await collect(provider.respond("S", history, [], NoTools));
    const request = stub.requests[0]!;
    expect(request.headers.get("x-goog-api-key")).toBe(key);
    expect(new URL(request.url).search).toBe("");
  });
});

describe("GeminiStream", () => {
  test("text deltas", async () => {
    const { events, error } = await respond([StubResponse.sse(hello)]);
    expect(error).toBeUndefined();
    expect(texts(events)).toEqual(["Once", " upon a time."]);
    const reply = message(events)!;
    expect(ChatMessage.text(reply)).toBe("Once upon a time.");
    expect(reply.provider).toBe("gemini");
    expect(providerData(reply, "gemini")).toEqual([{ type: "model_output", content: [{ type: "text", text: "Once upon a time." }] }]);
  });
  test("function call with signature and streamed arguments", async () => {
    const { events, error } = await respond([StubResponse.sse(functionCall(['{"que', 'ry":"bottle"}']))]);
    expect(error).toBeUndefined();
    const reply = message(events)!;
    expect(reply.parts.slice(0, 2)).toEqual([text("Let me look."), toolCall("fc_7", "search_script", '{"query":"bottle"}')]);
    const raw = JSONValue.array(providerData(reply, "gemini"));
    expect(raw?.[0]).toEqual({ type: "thought", signature: "abc123" });
    expect(raw?.[2]).toEqual({ type: "function_call", id: "fc_7", name: "search_script", arguments: { query: "bottle" } });
  });
  test("invalid arguments stay raw", async () => {
    const { events } = await respond([StubResponse.sse(functionCall(['{"query": "bot']))]);
    const reply = message(events)!;
    expect(reply.parts).toContainEqual(toolCall("fc_7", "search_script", '{"query": "bot'));
    expect(get(JSONValue.array(providerData(reply, "gemini"))?.[2], "arguments")).toEqual({});
  });
  test("completed steps from the server win", async () => {
    const { events } = await respond([StubResponse.sse(sse([
      created,
      ["step.start", '{"index":0,"step":{"type":"model_output","content":[{"type":"text","text":"Hi"}]},"event_type":"step.start"}'],
      ["interaction.completed", '{"interaction":{"id":"int_1","status":"completed","steps":[{"type":"thought","signature":"server-sig"},{"type":"model_output","content":[{"type":"text","text":"Hi"}]}]},"event_type":"interaction.completed"}'],
    ]))]);
    expect(JSONValue.array(providerData(message(events), "gemini"))?.[0]).toEqual({ type: "thought", signature: "server-sig" });
  });
  test("quota error event means usage exhausted", async () => {
    const { error } = await respond([StubResponse.sse(sse([
      created, ["error", '{"event_type":"error","error":{"code":"quota_exceeded","message":"You have exceeded your daily quota."}}'],
    ]))]);
    expect(error).toMatchObject({ reason: { kind: "usageExhausted", message: "You have exceeded your daily quota." } });
  });
});

const cases: { name: string; response: StubResponse; expected: ProviderErrorReason }[] = [
  { name: "429 quota_exceeded", response: { status: 429, body: '{"error":{"code":"quota_exceeded","message":"Daily quota"}}' }, expected: { kind: "usageExhausted", message: "Daily quota" } },
  { name: "402 payment_required", response: { status: 402, body: '{"error":{"code":"payment_required","message":"No credit"}}' }, expected: { kind: "usageExhausted", message: "No credit" } },
  { name: "429 rate_limit_exceeded", response: { status: 429, headers: { "retry-after": "2" }, body: '{"error":{"code":"rate_limit_exceeded","message":"Slow down"}}' }, expected: { kind: "rateLimited", retryAfter: 2 } },
  { name: "429 RESOURCE_EXHAUSTED free tier", response: { status: 429, body: '{"error":{"code":429,"status":"RESOURCE_EXHAUSTED","message":"You exceeded your current quota. Free tier requests per day used up."}}' }, expected: { kind: "usageExhausted", message: "You exceeded your current quota. Free tier requests per day used up." } },
  { name: "429 RESOURCE_EXHAUSTED per minute", response: { status: 429, body: '{"error":{"code":429,"status":"RESOURCE_EXHAUSTED","message":"Quota exceeded for requests per minute."}}' }, expected: { kind: "rateLimited", retryAfter: undefined } },
  { name: "400 API_KEY_INVALID", response: { status: 400, body: '{"error":{"code":400,"status":"INVALID_ARGUMENT","message":"API key not valid. Please pass a valid API key.","details":[{"reason":"API_KEY_INVALID"}]}}' }, expected: { kind: "invalidKey" } },
  { name: "401 authentication", response: { status: 401, body: '{"error":{"code":"authentication","message":"Bad key"}}' }, expected: { kind: "invalidKey" } },
  { name: "403", response: { status: 403, body: '{"error":{"code":"permission_denied","message":"No"}}' }, expected: { kind: "invalidKey" } },
  { name: "503 overloaded", response: { status: 503, body: '{"error":{"code":"service_unavailable","message":"Busy"}}' }, expected: { kind: "overloaded" } },
];
test.each(cases)("classification: $name", async ({ response, expected }) => {
  const { error } = await respond(Array<StubResponse>(3).fill(response));
  expect(error).toMatchObject({ reason: expected });
});

test("stream rate limits retry before text, but never duplicate partial output", async () => {
  const error = ["error", '{"event_type":"error","error":{"code":"rate_limit_exceeded","message":"Slow down"}}'] as const;
  const stub = new Stub([StubResponse.sse(sse([created, error])), StubResponse.sse(hello)]);
  const provider = GeminiProvider.make({ apiKey: stubKey, fetch: stub.fetch, endpoint: stub.endpoint, retry: noSleep });
  const result = await collect(provider.respond("S", history, [], NoTools));
  expect(result.error).toBeUndefined();
  expect(texts(result.events)).toEqual(["Once", " upon a time."]);
  expect(stub.requests).toHaveLength(2);
  const partialStub = new Stub([StubResponse.sse(sse([
    created, ["step.start", '{"index":0,"step":{"content":[{"text":"Once","type":"text"}],"type":"model_output"},"event_type":"step.start"}'], error,
  ])), StubResponse.sse(hello)]);
  const partialProvider = GeminiProvider.make({ apiKey: stubKey, fetch: partialStub.fetch, endpoint: partialStub.endpoint, retry: noSleep });
  const partial = await collect(partialProvider.respond("S", history, [], NoTools));
  expect(partial.error).toMatchObject({ reason: { kind: "rateLimited" } });
  expect(texts(partial.events)).toEqual(["Once"]);
  expect(partialStub.requests).toHaveLength(1);
});

const expectedSnapshot = "{\"generation_config\":{\"thinking_level\":\"low\",\"thinking_summaries\":\"none\"},\"input\":[{\"content\":[{\"text\":\"[App context] Script: “Refill”.\\n\\n\",\"type\":\"text\"},{\"text\":\"How long is my speech?\",\"type\":\"text\"}],\"type\":\"user_input\"},{\"content\":[{\"text\":\"Let me check.\",\"type\":\"text\"}],\"type\":\"model_output\"},{\"arguments\":{},\"id\":\"toolu_01\",\"name\":\"get_script\",\"type\":\"function_call\"},{\"call_id\":\"toolu_01\",\"is_error\":false,\"name\":\"get_script\",\"result\":[{\"text\":\"S1 Hello.\",\"type\":\"text\"}],\"type\":\"function_result\"},{\"signature\":\"sig-gemini-1\",\"type\":\"thought\"},{\"arguments\":{\"query\":\"plastic\"},\"id\":\"fc_1\",\"name\":\"search_script\",\"type\":\"function_call\"},{\"call_id\":\"fc_1\",\"is_error\":false,\"name\":\"search_script\",\"result\":[{\"text\":\"S2 plastic\",\"type\":\"text\"}],\"type\":\"function_result\"},{\"arguments\":{\"limit\":3},\"id\":\"D3A1-77\",\"name\":\"get_trouble_spots\",\"type\":\"function_call\"},{\"call_id\":\"D3A1-77\",\"is_error\":false,\"name\":\"get_trouble_spots\",\"result\":[{\"text\":\"S4: 2 of 2\",\"type\":\"text\"}],\"type\":\"function_result\"},{\"content\":[{\"text\":\"About 30 seconds.\",\"type\":\"text\"}],\"type\":\"model_output\"},{\"content\":[{\"text\":\"Thanks!\",\"type\":\"text\"}],\"type\":\"user_input\"}],\"model\":\"gemini-3.8-flash\",\"store\":false,\"stream\":true,\"system_instruction\":\"SYSTEM\",\"tools\":[{\"description\":\"Read this student's script with numbered paragraphs and sentences (S1). Cite these before advising on content.\",\"name\":\"get_script\",\"parameters\":{\"additionalProperties\":false,\"properties\":{\"section\":{\"description\":\"Section title or number. Leave out to get the whole script.\",\"type\":\"string\"}},\"required\":[],\"type\":\"object\"},\"type\":\"function\"}]}";
