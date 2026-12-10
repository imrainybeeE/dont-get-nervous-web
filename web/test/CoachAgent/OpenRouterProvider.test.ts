import { describe, expect, test } from "vitest";
import { ChatMessage, CoachTools, JSONValue, OpenRouterProvider, ProviderError, ProviderRouter } from "../../src/CoachAgent/index.ts";
import { collect, FakeProvider, message, MixedHistory, noSleep, NoTools, Stub, StubResponse, stubKey, TestClock, text, toolCall, toolResult, user } from "./TestSupport.ts";

const chunks = (data: string[]) => ": OPENROUTER PROCESSING\n\n" + data.map((line) => `data: ${line}\n\n`).join("") + "data: [DONE]\n\n";
const delta = (fields: string, finish?: string) => `{"id":"gen-1","choices":[{"index":0,"delta":{${fields}},"finish_reason":${JSON.stringify(finish ?? null)}}]}`;
const history = [user("Hi")];
const perMinute = '{"error":{"code":429,"message":"Rate limit exceeded: free-models-per-min"}}';
const daily = '{"error":{"code":429,"message":"Rate limit exceeded: free-models-per-day"}}';
const ok = StubResponse.sse(chunks([delta('"content":"OK"', "stop")]));
const respond = async (responses: StubResponse[]) => {
  const stub = new Stub(responses);
  const provider = OpenRouterProvider.make({ apiKey: stubKey, fetch: stub.fetch, endpoint: stub.endpoint, retry: noSleep });
  return { ...await collect(provider.respond("S", history, CoachTools.specs, NoTools)), stub };
};
const get = JSONValue.subscript;
const call = (message: JSONValue | undefined) => JSONValue.array(get(message, "tool_calls"))?.[0];

describe("OpenRouterEncoding", () => {
  test("backup models follow the chosen one in the request, without repeats", () => {
    const body = OpenRouterProvider.make({ apiKey: stubKey, model: "a/b:free", fallbacks: ["c/d:free", "a/b:free", "openrouter/free", "c/d:free"] })
      .requestBody("S", [], []);
    expect(get(body, "model")).toBe("a/b:free");
    expect(get(body, "models")).toEqual(["a/b:free", "c/d:free", "openrouter/free"]);
    expect(get(OpenRouterProvider.make({ apiKey: stubKey }).requestBody("S", [], []), "models")).toBeUndefined();
  });

  test("history from every provider becomes chat completions messages", () => {
    const provider = OpenRouterProvider.make({ apiKey: stubKey });
    const body = provider.requestBody("SYSTEM", OpenRouterProvider.messages(MixedHistory.messages), MixedHistory.tools);
    expect(get(body, "model")).toBe("openrouter/free");
    expect(get(body, "stream")).toBe(true);
    const messages = JSONValue.array(get(body, "messages"))!;
    expect(messages.map((message) => get(message, "role"))).toEqual(["system", "user", "assistant", "tool", "assistant", "tool", "assistant", "tool", "assistant", "user"]);
    expect(get(messages[0], "content")).toBe("SYSTEM");
    expect(get(messages[1], "content")).toBe("[App context] Script: “Refill”.\n\nHow long is my speech?");
    expect(get(messages[2], "content")).toBe("Let me check.");
    expect(get(call(messages[2]), "id")).toBe("toolu_01");
    expect(get(get(call(messages[2]), "function"), "arguments")).toBe("{}");
    expect(get(messages[3], "tool_call_id")).toBe("toolu_01");
    expect(get(messages[4], "content")).toBeNull();
    expect(get(get(call(messages[4]), "function"), "arguments")).toBe('{"query":"plastic"}');
    expect(get(messages[7], "content")).toBe("S4: 2 of 2");
    expect(get(messages[8], "content")).toBe("About 30 seconds.");
    const tool = JSONValue.array(get(body, "tools"))?.[0];
    expect(get(tool, "type")).toBe("function");
    expect(get(get(tool, "function"), "name")).toBe("get_script");
    expect(get(get(get(tool, "function"), "parameters"), "type")).toBe("object");
  });
  test("a failed tool says so and bad arguments become an empty object", () => {
    const messages = OpenRouterProvider.messages([
      ChatMessage.make({ role: "assistant", parts: [toolCall("c1", "get_script", "{not json")] }),
      ChatMessage.make({ role: "user", parts: [toolResult("c1", "get_script", "No such section", true)] }),
    ]);
    expect(get(get(call(messages[0]), "function"), "arguments")).toBe("{}");
    expect(get(messages[1], "content")).toBe("Error: No such section");
  });
  test("a chosen model and the key are sent", async () => {
    const stub = new Stub([StubResponse.sse(chunks([delta('"content":"Hi"', "stop")]))]);
    const key = "sk-or-test";
    const provider = OpenRouterProvider.make({ apiKey: () => key, model: "deepseek/deepseek-v4-flash:free", fetch: stub.fetch, endpoint: stub.endpoint });
    await collect(provider.respond("S", history, [], NoTools));
    expect(stub.requests[0]?.headers.get("authorization")).toBe(`Bearer ${key}`);
    const [body] = await stub.bodies();
    expect(get(body, "model")).toBe("deepseek/deepseek-v4-flash:free");
    expect(get(body, "tools")).toBeUndefined();
  });
});

describe("OpenRouterStream", () => {
  test("text streams as it arrives", async () => {
    const { events, error } = await respond([StubResponse.sse(chunks([
      '{"id":"gen-1","choices":[{"index":0,"delta":{"role":"assistant","content":""},"finish_reason":null}]}',
      delta('"content":"Hello"'), delta('"content":" there"'), delta('"content":""', "stop"),
      '{"id":"gen-1","choices":[],"usage":{"prompt_tokens":10,"completion_tokens":2}}',
    ]))]);
    expect(error).toBeUndefined();
    expect(events.slice(0, 2)).toEqual([{ kind: "textDelta", text: "Hello" }, { kind: "textDelta", text: " there" }]);
    expect(message(events)?.parts).toEqual([text("Hello there")]);
    expect(message(events)?.provider).toBe("openRouter");
  });
  test("tool calls are assembled from fragments", async () => {
    const { events } = await respond([StubResponse.sse(chunks([
      delta('"content":"Checking."'),
      delta('"tool_calls":[{"index":0,"id":"call_7","type":"function","function":{"name":"search_script","arguments":""}}]'),
      delta(String.raw`"tool_calls":[{"index":0,"function":{"arguments":"{\"query\":"}}]`),
      delta(String.raw`"tool_calls":[{"index":0,"function":{"arguments":"\"plastic\"}"}}]`),
      delta('"tool_calls":[{"index":1,"id":"call_8","function":{"name":"get_trouble_spots","arguments":""}}]', "tool_calls"),
    ]))]);
    expect(message(events)?.parts).toEqual([
      text("Checking."), toolCall("call_7", "search_script", '{"query":"plastic"}'), toolCall("call_8", "get_trouble_spots", "{}"),
    ]);
  });
  test("a failure mid stream is reported", async () => {
    const busy = await respond([StubResponse.sse(chunks([delta('"content":"Hel"'),
      '{"error":{"code":502,"message":"Provider disconnected mid-stream"},"choices":[{"index":0,"delta":{"content":""},"finish_reason":"error"}]}',
    ]))]);
    expect(busy.error).toMatchObject({ reason: { kind: "overloaded" } });
    const capped = await respond([StubResponse.sse(chunks([daily]))]);
    expect(capped.error).toMatchObject({ reason: { kind: "usageExhausted", message: "Rate limit exceeded: free-models-per-day" } });
  });
  test("the free daily cap is usage running out and the per minute cap is retried", async () => {
    const capped = await respond([{ status: 429, body: '{"error":{"code":429,"message":"Rate limit exceeded: free-models-per-day. Add 10 credits to unlock 1000 free model requests per day"}}' }]);
    expect(capped.error).toMatchObject({ reason: { kind: "usageExhausted" } });
    expect(capped.stub.requests).toHaveLength(1);
    const retried = await respond([{ status: 429, body: perMinute }, ok]);
    expect(retried.error).toBeUndefined();
    expect(retried.stub.requests).toHaveLength(2);
  });
  test("a rate limit inside the stream is retried before anything is shown", async () => {
    const result = await respond([StubResponse.sse(chunks([perMinute])), ok]);
    expect(result.error).toBeUndefined();
    expect(message(result.events)?.parts).toEqual([text("OK")]);
    expect(result.stub.requests).toHaveLength(2);
    const afterText = await respond([StubResponse.sse(chunks([delta('"content":"Hal"'), perMinute])), ok]);
    expect(afterText.error).toMatchObject({ reason: { kind: "rateLimited", retryAfter: undefined } });
    expect(afterText.stub.requests).toHaveLength(1);
  });
  test("a tool call cut off by the length limit is an error", async () => {
    const result = await respond([StubResponse.sse(chunks([
      delta(String.raw`"tool_calls":[{"index":0,"id":"call_1","type":"function","function":{"name":"search_script","arguments":"{\"query\":"}}]`, "length"),
    ]))]);
    expect(result.error).toMatchObject({ reason: { kind: "badResponse", message: "The AI ran out of room before finishing. Try again." } });
  });
  test("error statuses", () => {
    expect(OpenRouterProvider.classifyCode(401, "No auth").reason).toEqual({ kind: "invalidKey" });
    expect(OpenRouterProvider.classifyCode(402, "Insufficient credits").reason).toEqual({ kind: "usageExhausted", message: "Insufficient credits" });
    expect(OpenRouterProvider.classifyCode(503, "No provider").reason).toEqual({ kind: "overloaded" });
    expect(OpenRouterProvider.classifyCode(429, "Slow down", 3).reason).toEqual({ kind: "rateLimited", retryAfter: 3 });
    expect(OpenRouterProvider.classifyCode(400, "Bad").reason).toEqual({ kind: "http", status: 400, message: "Bad" });
  });
  test("an empty or cut off reply is an error", async () => {
    const empty = await respond([StubResponse.sse(chunks([delta('"content":""', "stop")]))]);
    expect(empty.error).toMatchObject({ reason: { kind: "badResponse", message: "The AI sent an empty reply." } });
    const cut = await respond([StubResponse.sse(`: OPENROUTER PROCESSING\n\ndata: ${delta('"content":"Hal"')}\n\n`)]);
    expect(cut.error).toMatchObject({ reason: { kind: "badResponse", message: "The AI's reply ended early." } });
  });
});

describe("OpenRouterRouting", () => {
  test("the free cap is tried again after midnight UTC", async () => {
    const clock = new TestClock();
    clock.advance(13 * 60 * 60);
    const stub = new Stub([{ status: 429, body: daily }, StubResponse.sse(chunks([delta('"content":"Back"', "stop")]))]);
    const provider = OpenRouterProvider.make({ apiKey: stubKey, fetch: stub.fetch, endpoint: stub.endpoint, retry: noSleep });
    const router = new ProviderRouter([provider], clock.now);
    const turn = async () => (await collect(router.respond("S", history, [], NoTools))).error;
    expect(await turn()).toMatchObject({ reason: { kind: "usageExhausted" } });
    expect(router.exhaustedUntil.openRouter).toEqual(new Date(clock.now().getTime() + 3 * 60 * 60 * 1000));
    clock.advance(2 * 60 * 60);
    expect(await turn()).toBeDefined();
    expect(stub.requests).toHaveLength(1);
    clock.advance(2 * 60 * 60);
    expect(await turn()).toBeUndefined();
    expect(stub.requests).toHaveLength(2);
  });
  test("when the free cap runs out a backup answers", async () => {
    const openRouter = new FakeProvider("openRouter", () => { throw new ProviderError({ kind: "usageExhausted", message: "free-models-per-day" }); });
    const router = new ProviderRouter([openRouter, new FakeProvider("claude")]);
    const { events, error } = await collect(router.respond("S", history, [], NoTools));
    expect(error).toBeUndefined();
    expect(events).toContainEqual({ kind: "providerChanged", provider: "claude", reason: "OpenRouter usage has run out." });
    await collect(router.respond("S", [], [], NoTools));
    expect(openRouter.calls).toBe(1);
  });
});
