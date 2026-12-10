import { describe, expect, test, vi } from "vitest";
import { ChatMessage, ClaudeProvider, CoachTools, JSONValue, type ProviderErrorReason } from "../../src/CoachAgent/index.ts";
import { collect, message, MixedHistory, noSleep, NoTools, providerData, SleepRecorder, sse, Stub, StubResponse, stubKey, texts, toolCall, user } from "./TestSupport.ts";

const start = '{"type":"message_start","message":{"id":"msg_1","type":"message","role":"assistant","content":[],"model":"claude-haiku-5-5","stop_reason":null,"usage":{"input_tokens":10,"output_tokens":1}}}';
const startEvent = ["message_start", start] as const;
const blockStart = ["content_block_start", '{"type":"content_block_start","index":0,"content_block":{"type":"text","text":""}}'] as const;
const stop = ["message_stop", '{"type":"message_stop"}'] as const;
const delta = (text: string) => ["content_block_delta", `{"type":"content_block_delta","index":0,"delta":{"type":"text_delta","text":${JSON.stringify(text)}}}`] as const;
const blockStop = ["content_block_stop", '{"type":"content_block_stop","index":0}'] as const;
const hello = sse([
  startEvent, blockStart, ["ping", '{"type":"ping"}'], delta("Hello"), delta(" there"), blockStop,
  ["message_delta", '{"type":"message_delta","delta":{"stop_reason":"end_turn","stop_sequence":null},"usage":{"output_tokens":5}}'], stop,
]);
const toolUse = (fragments: string[], stopReason = "tool_use") => sse([
  startEvent,
  ["content_block_start", '{"type":"content_block_start","index":0,"content_block":{"type":"thinking","thinking":"","signature":""}}'],
  ["content_block_delta", '{"type":"content_block_delta","index":0,"delta":{"type":"signature_delta","signature":"EqQBCkYIBRgCKkB"}}'],
  blockStop,
  ["content_block_start", '{"type":"content_block_start","index":1,"content_block":{"type":"text","text":""}}'],
  ["content_block_delta", '{"type":"content_block_delta","index":1,"delta":{"type":"text_delta","text":"Checking."}}'],
  ["content_block_stop", '{"type":"content_block_stop","index":1}'],
  ["content_block_start", '{"type":"content_block_start","index":2,"content_block":{"type":"tool_use","id":"toolu_9","name":"get_script","input":{}}}'],
  ...fragments.map((fragment) => ["content_block_delta", JSONValue.jsonString({ type: "content_block_delta", index: 2, delta: { type: "input_json_delta", partial_json: fragment } })] as const),
  ["content_block_stop", '{"type":"content_block_stop","index":2}'],
  ["message_delta", `{"type":"message_delta","delta":{"stop_reason":"${stopReason}","stop_sequence":null},"usage":{"output_tokens":40}}`], stop,
]);
const errorBody = '{"type":"error","error":{"type":"overloaded_error","message":"Overloaded"}}';
const history = [user("Hi")];
const respond = async (responses: StubResponse[], retry = noSleep, tools = CoachTools.specs) => {
  const stub = new Stub(responses);
  const provider = ClaudeProvider.make({ apiKey: stubKey, fetch: stub.fetch, endpoint: stub.endpoint, retry });
  return { ...await collect(provider.respond("S", history, tools, NoTools)), stub };
};
const get = JSONValue.subscript;

describe("ClaudeEncoding", () => {
  const provider = ClaudeProvider.make({ apiKey: stubKey });
  test("snapshot of mixed history", () => {
    const body = provider.requestBody("SYSTEM", ClaudeProvider.messages(MixedHistory.messages), MixedHistory.tools);
    expect(JSONValue.jsonString(body)).toBe(expectedSnapshot);
  });
  test("model settings and no sampling parameters", () => {
    const body = provider.requestBody("S", [], CoachTools.specs);
    expect(get(body, "model")).toBe("claude-haiku-5-5");
    expect(get(body, "output_config")).toEqual({ effort: "low" });
    expect(get(body, "max_tokens")).toBe(16000);
    expect(get(body, "stream")).toBe(true);
    expect(get(body, "cache_control")).toEqual({ type: "ephemeral" });
    for (const key of ["temperature", "top_p", "top_k", "thinking", "tool_choice"]) expect(get(body, key)).toBeUndefined();
    const tools = JSONValue.array(get(body, "tools"))!;
    expect(tools).toHaveLength(CoachTools.specs.length);
    expect(tools.every((tool) => get(tool, "eager_input_streaming") === true && get(get(tool, "input_schema"), "additionalProperties") === false)).toBe(true);
  });
  test("headers", async () => {
    const stub = new Stub([StubResponse.sse(hello)]);
    const key = "sk-test";
    const provider = ClaudeProvider.make({ apiKey: () => key, fetch: stub.fetch, endpoint: stub.endpoint });
    await collect(provider.respond("S", history, [], NoTools));
    const request = stub.requests[0]!;
    expect(request.method).toBe("POST");
    expect(request.headers.get("x-api-key")).toBe(key);
    expect(request.headers.get("anthropic-version")).toBe("2026-10-21");
    expect(request.headers.get("content-type")).toBe("application/json");
    expect(request.headers.get("anthropic-dangerous-direct-browser-access")).toBe("true");
  });
});

describe("ClaudeStream", () => {
  test("text deltas", async () => {
    const { events, error } = await respond([StubResponse.sse(hello)]);
    expect(error).toBeUndefined();
    expect(texts(events)).toEqual(["Hello", " there"]);
    const reply = message(events)!;
    expect(reply).toMatchObject({ role: "assistant", provider: "claude" });
    expect(ChatMessage.text(reply)).toBe("Hello there");
    expect(providerData(reply, "claude")).toEqual([{ type: "text", text: "Hello there" }]);
  });
  test("tool use fragments and thinking signature are preserved", async () => {
    const { events, error } = await respond([StubResponse.sse(toolUse(['{"sec', 'tion": "The ', 'idea"}']))]);
    expect(error).toBeUndefined();
    const reply = message(events)!;
    expect(reply.parts).toContainEqual(toolCall("toolu_9", "get_script", '{"section":"The idea"}'));
    const raw = JSONValue.array(providerData(reply, "claude"));
    expect(raw?.[0]).toEqual({ type: "thinking", thinking: "", signature: "EqQBCkYIBRgCKkB" });
    expect(raw?.[1]).toEqual({ type: "text", text: "Checking." });
    expect(raw?.[2]).toEqual({ type: "tool_use", id: "toolu_9", name: "get_script", input: { section: "The idea" } });
  });
  test("invalid tool JSON keeps raw arguments and a valid block", async () => {
    const { events, error } = await respond([StubResponse.sse(toolUse(['{"query": "plas']))]);
    expect(error).toBeUndefined();
    const reply = message(events)!;
    expect(reply.parts).toContainEqual(toolCall("toolu_9", "get_script", '{"query": "plas'));
    expect(get(JSONValue.array(providerData(reply, "claude"))?.[2], "input")).toEqual({});
  });
  test("mid stream error event is classified", async () => {
    const { events, error } = await respond([StubResponse.sse(sse([startEvent, blockStart, delta("Hel"), ["error", errorBody]]))]);
    expect(texts(events)).toEqual(["Hel"]);
    expect(message(events)).toBeUndefined();
    expect(error).toMatchObject({ reason: { kind: "overloaded" } });
  });
  test("refusal is surfaced", async () => {
    const refusal = sse([startEvent, ["message_delta", '{"type":"message_delta","delta":{"stop_reason":"refusal","stop_details":{"type":"refusal","category":null,"explanation":"Not something I can help with."}},"usage":{"output_tokens":0}}'], stop]);
    const { error } = await respond([StubResponse.sse(refusal)]);
    expect(error).toMatchObject({ reason: { kind: "refused", message: "Not something I can help with." } });
  });
  test("pause turn resends and joins the content", async () => {
    const paused = sse([startEvent, blockStart, delta("Part one. "), blockStop,
      ["message_delta", '{"type":"message_delta","delta":{"stop_reason":"pause_turn"},"usage":{"output_tokens":5}}'], stop]);
    const { events, error, stub } = await respond([StubResponse.sse(paused), StubResponse.sse(hello)]);
    expect(error).toBeUndefined();
    expect(ChatMessage.text(message(events)!)).toBe("Part one. Hello there");
    const second = JSONValue.array(get((await stub.bodies())[1], "messages"));
    expect(second?.at(-1)).toEqual({ role: "assistant", content: [{ type: "text", text: "Part one. " }] });
  });
  test("stream that stops early is an error", async () => {
    const { error } = await respond([StubResponse.sse(sse([startEvent]))]);
    expect(error).toMatchObject({ reason: { kind: "badResponse", message: "Claude's reply ended early." } });
  });
  test("offline is reported", async () => {
    vi.stubGlobal("navigator", { onLine: false });
    try {
      const { error } = await respond([{ failure: new TypeError("Failed to fetch") }]);
      expect(error).toMatchObject({ reason: { kind: "offline" } });
    } finally { vi.unstubAllGlobals(); }
  });
  test("missing key", async () => {
    const stub = new Stub([]);
    const provider = ClaudeProvider.make({ apiKey: () => undefined, fetch: stub.fetch, endpoint: stub.endpoint });
    expect(await provider.availability()).toBe("missingKey");
    const { error } = await collect(provider.respond("S", history, [], NoTools));
    expect(error).toMatchObject({ reason: { kind: "missingKey" } });
  });
});

const cases: { name: string; responses: StubResponse[]; expected?: ProviderErrorReason; requests: number; sleeps: number[] }[] = [
  { name: "401 invalid key", responses: [{ status: 401, body: '{"type":"error","error":{"type":"authentication_error","message":"invalid x-api-key"}}' }], expected: { kind: "invalidKey" }, requests: 1, sleeps: [] },
  { name: "402 billing", responses: [{ status: 402, body: '{"type":"error","error":{"type":"billing_error","message":"Your credit balance is too low."}}' }], expected: { kind: "usageExhausted", message: "Your credit balance is too low." }, requests: 1, sleeps: [] },
  { name: "429 spend cap", responses: [{ status: 429, body: '{"type":"error","error":{"type":"rate_limit_error","message":"Spend limit reached.","details":{"error_code":"enforced_spend_limit_reached"}}}' }], expected: { kind: "usageExhausted", message: "Spend limit reached." }, requests: 1, sleeps: [] },
  { name: "429 with retry-after", responses: Array<StubResponse>(3).fill({ status: 429, headers: { "retry-after": "3" }, body: '{"type":"error","error":{"type":"rate_limit_error","message":"Slow down"}}' }), expected: { kind: "rateLimited", retryAfter: 3 }, requests: 3, sleeps: [3, 3] },
  { name: "429 retry-after minimum of 45 s exceeds foreground budget", responses: [{ status: 429, headers: { "retry-after": "45" }, body: "{}" }, StubResponse.sse(hello)], expected: { kind: "tryAgainLater", retryAfter: 45 }, requests: 1, sleeps: [] },
  { name: "529 overloaded", responses: Array<StubResponse>(3).fill({ status: 529, body: errorBody }), expected: { kind: "overloaded" }, requests: 3, sleeps: [1, 2] },
  { name: "500 then success", responses: [{ status: 500, body: '{"type":"error","error":{"type":"api_error","message":"Internal"}}' }, StubResponse.sse(hello)], requests: 2, sleeps: [1] },
];
test.each(cases)("classification: $name", async ({ responses, expected, requests, sleeps }) => {
  const recorder = new SleepRecorder();
  const { events, error, stub } = await respond(responses, recorder.policy, []);
  if (expected) expect(error).toMatchObject({ reason: expected });
  else {
    expect(error).toBeUndefined();
    expect(ChatMessage.text(message(events)!)).toBe("Hello there");
  }
  expect(stub.requests).toHaveLength(requests);
  expect(recorder.recorded).toEqual(sleeps);
});

test("stream rate limits retry before text, but never duplicate partial output", async () => {
  const error = ["error", '{"type":"error","error":{"type":"rate_limit_error","message":"Slow down"}}'] as const;
  const sleeper = new SleepRecorder();
  const result = await respond([StubResponse.sse(sse([error])), StubResponse.sse(hello)], sleeper.policy);
  expect(result.error).toBeUndefined();
  expect(texts(result.events)).toEqual(["Hello", " there"]);
  expect(sleeper.recorded).toEqual([1]);
  expect(result.stub.requests).toHaveLength(2);
  const partial = await respond([StubResponse.sse(sse([startEvent, blockStart, delta("Hel"), error])), StubResponse.sse(hello)], sleeper.policy);
  expect(partial.error).toMatchObject({ reason: { kind: "rateLimited" } });
  expect(texts(partial.events)).toEqual(["Hel"]);
  expect(partial.stub.requests).toHaveLength(1);
});

const expectedSnapshot = "{\"cache_control\":{\"type\":\"ephemeral\"},\"max_tokens\":16000,\"messages\":[{\"content\":[{\"text\":\"[App context] Script: “Refill”.\\n\\n\",\"type\":\"text\"},{\"text\":\"How long is my speech?\",\"type\":\"text\"}],\"role\":\"user\"},{\"content\":[{\"signature\":\"sig-claude-1\",\"thinking\":\"\",\"type\":\"thinking\"},{\"text\":\"Let me check.\",\"type\":\"text\"},{\"id\":\"toolu_01\",\"input\":{},\"name\":\"get_script\",\"type\":\"tool_use\"}],\"role\":\"assistant\"},{\"content\":[{\"content\":\"S1 Hello.\",\"is_error\":false,\"tool_use_id\":\"toolu_01\",\"type\":\"tool_result\"}],\"role\":\"user\"},{\"content\":[{\"id\":\"fc_1\",\"input\":{\"query\":\"plastic\"},\"name\":\"search_script\",\"type\":\"tool_use\"}],\"role\":\"assistant\"},{\"content\":[{\"content\":\"S2 plastic\",\"is_error\":false,\"tool_use_id\":\"fc_1\",\"type\":\"tool_result\"}],\"role\":\"user\"},{\"content\":[{\"id\":\"D3A1-77\",\"input\":{\"limit\":3},\"name\":\"get_trouble_spots\",\"type\":\"tool_use\"}],\"role\":\"assistant\"},{\"content\":[{\"content\":\"S4: 2 of 2\",\"is_error\":false,\"tool_use_id\":\"D3A1-77\",\"type\":\"tool_result\"}],\"role\":\"user\"},{\"content\":[{\"text\":\"About 30 seconds.\",\"type\":\"text\"}],\"role\":\"assistant\"},{\"content\":[{\"text\":\"Thanks!\",\"type\":\"text\"}],\"role\":\"user\"}],\"model\":\"claude-haiku-5-5\",\"output_config\":{\"effort\":\"low\"},\"stream\":true,\"system\":\"SYSTEM\",\"tools\":[{\"description\":\"Read this student's script with numbered paragraphs and sentences (S1). Cite these before advising on content.\",\"eager_input_streaming\":true,\"input_schema\":{\"additionalProperties\":false,\"properties\":{\"section\":{\"description\":\"Section title or number. Leave out to get the whole script.\",\"type\":\"string\"}},\"required\":[],\"type\":\"object\"},\"name\":\"get_script\"}]}";
