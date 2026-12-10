import { expect, test, vi } from "vitest";
import { ChatMessage, ClaudeProvider, GeminiProvider, OpenRouterProvider, ProviderError, ProviderRouter, RetryPolicy, type ProviderID } from "../../src/CoachAgent/index.ts";
import { collect, FakeProvider, message, NoTools, noSleep, Stub, StubResponse, texts, user } from "./TestSupport.ts";

// All credentials and responses in this file are synthetic; no live API calls.
const secret = "SYNTHETIC-ALPHA-123";
const other = "SYNTHETIC-BETA-456";
const split = [secret.slice(0, 9), secret.slice(9)] as const;
const history = [user("Private student script")];
const chunk = (delta: object, finish_reason: string | null = null) => ({ choices: [{ index: 0, delta, finish_reason }] });
const stream = (...items: object[]) => StubResponse.sse(items.map(item => "data: " + JSON.stringify(item) + "\n\n").join(""));
const openReply = stream(
  chunk({ content: "Start " + split[0] }),
  chunk({ content: split[1] + " end" }),
  chunk({ reasoning_details: [{ type: "reasoning.text", index: 0, text: other }] }),
  chunk({ tool_calls: [{ index: 0, id: "call_1", function: { name: "search_script", arguments: '{"query":"\\u0053' + secret.slice(1) + '"}' } }] }, "tool_calls"),
);
const claudeReply = stream(
  { type: "content_block_start", index: 0, content_block: { type: "text", text: "" } },
  ...["Start " + split[0], split[1] + " end"].map(text => ({ type: "content_block_delta", index: 0, delta: { type: "text_delta", text } })),
  { type: "content_block_start", index: 1, content_block: { type: "thinking", thinking: other, signature: "signature" } },
  { type: "content_block_start", index: 2, content_block: { type: "tool_use", id: "call_1", name: "search_script", input: {} } },
  { type: "content_block_delta", index: 2, delta: { type: "input_json_delta", partial_json: JSON.stringify({ query: secret }) } },
  { type: "content_block_stop", index: 2 },
  { type: "message_delta", delta: { stop_reason: "tool_use" } },
);
const geminiReply = stream(
  { event_type: "step.start", index: 0, step: { type: "model_output", content: [] } },
  ...["Start " + split[0], split[1] + " end"].map(text => ({ event_type: "step.delta", index: 0, delta: { type: "text", text } })),
  { event_type: "step.start", index: 1, step: { type: "thought", signature: other } },
  { event_type: "step.start", index: 2, step: { type: "function_call", id: "call_1", name: "search_script", arguments: { query: secret } } },
  { event_type: "interaction.completed", interaction: { status: "requires_action" } },
);

test.each([
  { provider: OpenRouterProvider, response: openReply },
  { provider: ClaudeProvider, response: claudeReply },
  { provider: GeminiProvider, response: geminiReply },
])("$provider.defaultEndpoint removes split credentials, tool arguments and unsafe replay metadata", async ({ provider, response }) => {
  const stub = new Stub([response]);
  const adapter = provider.make({ apiKey: () => secret, fetch: stub.fetch, endpoint: stub.endpoint, retry: noSleep });
  const result = await collect(adapter.respond("S", history, [], NoTools, undefined, [other]));
  expect(result.error).toBeUndefined();
  expect(texts(result.events).join("")).toBe("Start [redacted] end");
  expect(texts(result.events)[0]).toBe("Start ");
  const assistant = message(result.events);
  expect(assistant?.parts).toContainEqual({ kind: "toolCall", id: "call_1", name: "search_script", argumentsJSON: '{"query":"[redacted]"}' });
  expect(assistant?.parts.some(part => part.kind === "providerData")).toBe(false);
  expect(JSON.stringify(result.events).includes(secret)).toBe(false);
  expect(JSON.stringify(result.events).includes(other)).toBe(false);
  expect(ChatMessage.text(assistant!)).toBe("Start [redacted] end");
});

test.each(["HTTP", "stream"])("OpenRouter fails closed when no private endpoint is available (%s)", async kind => {
  const error = { error: { code: 404, message: "No endpoints found matching your data policy (Zero data retention)." } };
  const stub = new Stub([kind === "HTTP" ? { status: 404, body: JSON.stringify(error) } : stream(error)]);
  const adapter = OpenRouterProvider.make({ apiKey: () => secret, fetch: stub.fetch, endpoint: stub.endpoint, retry: noSleep });
  const backup = new FakeProvider("claude");
  const result = await collect(new ProviderRouter([adapter, backup]).respond("S", history, [], NoTools));
  expect(result.error).toMatchObject({ reason: { kind: "noPrivateEndpoint" } });
  expect(stub.requests).toHaveLength(1);
  expect(backup.calls).toBe(0);
});

test("routing skips an unapproved provider and attributes the successful answer", async () => {
  const exhausted = new FakeProvider("openRouter", () => { throw new ProviderError({ kind: "usageExhausted", message: "Quota" }); });
  const denied = new FakeProvider("claude");
  const availability = vi.spyOn(denied, "availability");
  const allowed = new FakeProvider("gemini");
  const router = new ProviderRouter([exhausted, denied, allowed], undefined, { allowedProviders: ["openRouter", "gemini"] });
  const result = await collect(router.respond("S", history, [], NoTools));
  expect(result.error).toBeUndefined();
  expect(availability).not.toHaveBeenCalled();
  expect(denied.calls).toBe(0);
  expect(allowed.calls).toBe(1);
  expect(result.events).toContainEqual({ kind: "providerChanged", provider: "gemini", reason: "OpenRouter usage has run out." });
  expect(result.events.at(-1)).toMatchObject({ kind: "provider", provider: "gemini", event: { kind: "completed", message: { provider: "gemini" } } });
  expect(router.currentProvider).toBe("gemini");
});

test("revoking device consent before fallback prevents the next request", async () => {
  let allowed: ("openRouter" | "claude")[] = ["openRouter", "claude"];
  const first = new FakeProvider("openRouter", () => {
    allowed = ["openRouter"];
    throw new ProviderError({ kind: "usageExhausted", message: "Quota" });
  });
  const backup = new FakeProvider("claude");
  const router = new ProviderRouter([first, backup], undefined, { allowedProviders: () => allowed });
  expect((await collect(router.respond("S", history, [], NoTools))).error).toMatchObject({ reason: { kind: "usageExhausted" } });
  expect(backup.calls).toBe(0);
  allowed = [];
  expect((await collect(router.respond("S", history, [], NoTools))).error).toMatchObject({ reason: { kind: "noneEnabled" } });
});

test("router redacts keys belonging to other configured providers and never sends them in the request body", async () => {
  const stub = new Stub([stream(chunk({ content: other }, "stop"))]);
  const first = OpenRouterProvider.make({ apiKey: () => secret, fetch: stub.fetch, endpoint: stub.endpoint, retry: noSleep });
  const deniedStub = new Stub([]);
  const denied = ClaudeProvider.make({ apiKey: () => other, fetch: deniedStub.fetch, endpoint: deniedStub.endpoint });
  const result = await collect(new ProviderRouter([first, denied], undefined, { allowedProviders: ["openRouter"] }).respond("S", history, [], NoTools));
  expect(result.error).toBeUndefined();
  expect(result.events.at(-1)).toMatchObject({ kind: "provider", provider: "openRouter", event: { kind: "completed", message: { parts: [{ kind: "text", text: "[redacted]" }] } } });
  expect(JSON.stringify(await stub.bodies()).includes(other)).toBe(false);
  expect(deniedStub.requests).toHaveLength(0);
});

test("Claude does not replay a contaminated paused response", async () => {
  const stub = new Stub([stream(
    { type: "content_block_start", index: 0, content_block: { type: "thinking", thinking: secret, signature: "sig" } },
    { type: "message_delta", delta: { stop_reason: "pause_turn" } },
  )]);
  const provider = ClaudeProvider.make({ apiKey: () => secret, fetch: stub.fetch, endpoint: stub.endpoint, retry: noSleep });
  const result = await collect(provider.respond("S", history, [], NoTools));
  expect(result.error).toMatchObject({ reason: { kind: "badResponse" } });
  expect(stub.requests).toHaveLength(1);
  expect(JSON.stringify(result.events).includes(secret)).toBe(false);
});

test("escaped credentials in a judge JSON response cannot reappear when parsed", async () => {
  const stub = new Stub([stream(chunk({ content: '{"question":"\\u0053' + secret.slice(1) + '","sentences":[1]}' }, "stop"))]);
  const provider = OpenRouterProvider.make({ apiKey: () => secret, fetch: stub.fetch, endpoint: stub.endpoint, retry: noSleep });
  const result = await collect(provider.respond("S", history, [], NoTools));
  expect(result.error).toBeUndefined();
  expect(JSON.parse(ChatMessage.text(message(result.events)!))).toEqual({ question: "[redacted]", sentences: [1] });
});

test("an invisible credential prefix does not leak into a retried stream", async () => {
  const stub = new Stub([
    stream(chunk({ content: split[0] }), { error: { code: 429, message: "Rate limited" } }),
    stream(chunk({ content: "Clean answer" }, "stop")),
  ]);
  const provider = OpenRouterProvider.make({ apiKey: () => secret, fetch: stub.fetch, endpoint: stub.endpoint, retry: noSleep });
  const result = await collect(provider.respond("S", history, [], NoTools));
  expect(result.error).toBeUndefined();
  expect(stub.requests).toHaveLength(2);
  expect(texts(result.events).join("")).toBe("Clean answer");
});

test("a credential in an ignored duplicate JSON field is not saved in raw tool arguments", async () => {
  const stub = new Stub([stream(chunk({ tool_calls: [{
    index: 0, id: "call_1", function: { name: "search_script", arguments: '{"query":"safe","query":"' + secret + '"}' },
  }] }, "tool_calls"))]);
  const provider = OpenRouterProvider.make({ apiKey: () => secret, fetch: stub.fetch, endpoint: stub.endpoint, retry: noSleep });
  const result = await collect(provider.respond("S", history, [], NoTools));
  expect(result.error).toBeUndefined();
  expect(JSON.stringify(result.events).includes(secret)).toBe(false);
  expect(message(result.events)?.parts).toContainEqual({ kind: "toolCall", id: "call_1", name: "search_script", argumentsJSON: '{"query":"safe"}' });
});

const formats = [
  { id: "openRouter", provider: OpenRouterProvider, encode: (parts: string[], interrupted = false) => stream(
    ...parts.map(text => chunk({ content: text })),
    interrupted ? { error: { code: 429, message: "Busy" } } : chunk({}, "stop"),
  ) },
  { id: "claude", provider: ClaudeProvider, encode: (parts: string[], interrupted = false) => stream(
    { type: "content_block_start", index: 0, content_block: { type: "text", text: "" } },
    ...parts.map(text => ({ type: "content_block_delta", index: 0, delta: { type: "text_delta", text } })),
    interrupted ? { type: "error", error: { type: "rate_limit_error", message: "Busy" } } : { type: "message_delta", delta: { stop_reason: "end_turn" } },
  ) },
  { id: "gemini", provider: GeminiProvider, encode: (parts: string[], interrupted = false) => stream(
    { event_type: "step.start", index: 0, step: { type: "model_output", content: [] } },
    ...parts.map(text => ({ event_type: "step.delta", index: 0, delta: { type: "text", text } })),
    interrupted ? { event_type: "error", error: { code: "rate_limit_exceeded", message: "Busy" } } : { event_type: "interaction.completed", interaction: { status: "completed" } },
  ) },
] as const;

for (const { id, provider, encode } of formats) {
  for (const kind of ["HTTP", "stream"]) {
    test(id + " rechecks device consent immediately before a " + kind + " retry", async () => {
      let allowed: ProviderID[] = [id];
      const stub = new Stub([kind === "HTTP" ? { status: 429, body: "{}" } : encode([split[0]], true), encode(["Unexpected"])]);
      const retry = RetryPolicy.make({ sleep: async () => { allowed = []; } });
      const adapter = provider.make({ apiKey: () => secret, fetch: stub.fetch, endpoint: stub.endpoint, retry });
      const result = await collect(new ProviderRouter([adapter], undefined, { allowedProviders: () => allowed }).respond("S", history, [], NoTools));
      expect(result.error).toMatchObject({ reason: { kind: "providerNotAllowed" } });
      expect(result.events).toEqual([]);
      expect(stub.requests).toHaveLength(1);
    });
  }

  test(id + " removes mixed literal and escaped credentials before any text event can be read", async () => {
    const escaped = "\\u0053" + secret.slice(1);
    const deltas = ['{"question":"', ...escaped.split(""), '","sentences":[1]}'];
    const stub = new Stub([encode(deltas)]);
    const adapter = provider.make({ apiKey: () => secret, fetch: stub.fetch, endpoint: stub.endpoint, retry: noSleep });
    const result = await collect(adapter.respond("S", history, [], NoTools));
    expect(result.error).toBeUndefined();
    expect(JSON.parse(texts(result.events).join(""))).toEqual({ question: "[redacted]", sentences: [1] });
    expect(JSON.parse(ChatMessage.text(message(result.events)!))).toEqual({ question: "[redacted]", sentences: [1] });
  });

  test(id + " withholds an interrupted credential prefix without replaying visible text", async () => {
    const stub = new Stub([encode(["Safe ", "\\u00", "53", secret.slice(1, 8)], true), encode(["Unexpected"])]);
    const adapter = provider.make({ apiKey: () => secret, fetch: stub.fetch, endpoint: stub.endpoint, retry: noSleep });
    const result = await collect(adapter.respond("S", history, [], NoTools));
    expect(result.error).toMatchObject({ reason: { kind: "rateLimited" } });
    expect(texts(result.events).join("")).toBe("Safe ");
    expect(message(result.events)).toBeUndefined();
    expect(stub.requests).toHaveLength(1);
  });

  test(id + " removes credentials from legacy history before replay and blocks automatic redirects", async () => {
    const stub = new Stub([encode(["OK"])]);
    const adapter = provider.make({ apiKey: () => secret, fetch: stub.fetch, endpoint: stub.endpoint, retry: noSleep });
    const dirtyHistory = [
      user("Private student script " + other),
      ChatMessage.make({ role: "assistant", provider: id, parts: [
        { kind: "text", text: secret },
        { kind: "providerData", provider: id, json: JSON.stringify([{ type: "text", text: other }]) },
      ] }),
    ];
    const result = await collect(adapter.respond("S", dirtyHistory, [], NoTools, undefined, [other]));
    expect(result.error).toBeUndefined();
    const sent = JSON.stringify(await stub.bodies());
    expect(sent.includes(secret) || sent.includes(other)).toBe(false);
    expect(sent).toContain("Private student script [redacted]");
    expect(stub.requests[0]?.redirect).toBe("error");
  });

  test(id + " never exposes a failing secret store's arbitrary exception", async () => {
    const stub = new Stub([]);
    const adapter = provider.make({ apiKey: () => { throw new Error(secret); }, fetch: stub.fetch, endpoint: stub.endpoint });
    const result = await collect(adapter.respond("S", history, [], NoTools));
    expect(result.error).toMatchObject({ reason: { kind: "badResponse" } });
    expect(String(result.error).includes(secret)).toBe(false);
    expect(stub.requests).toHaveLength(0);
  });
}

test("OpenRouter asks for no data-retention restriction on any HTTP or SSE retry, so free models can answer", async () => {
  const stub = new Stub([
    { status: 429, body: "{}" },
    stream({ error: { code: 429, message: "Busy" } }),
    formats[0].encode(["OK"]),
  ]);
  const provider = OpenRouterProvider.make({ apiKey: () => secret, fetch: stub.fetch, endpoint: stub.endpoint, retry: noSleep });
  const result = await collect(provider.respond("S", history, [], NoTools));
  expect(result.error).toBeUndefined();
  expect(stub.requests).toHaveLength(3);
  for (const body of await stub.bodies()) expect(body).not.toHaveProperty("provider");
});

test("Claude rechecks consent before a clean paused continuation", async () => {
  let allowed: ProviderID[] = ["claude"];
  const stub = new Stub([stream(
    { type: "content_block_start", index: 0, content_block: { type: "text", text: "Part one." } },
    { type: "message_delta", delta: { stop_reason: "pause_turn" } },
  ), formats[1].encode(["Unexpected"])]);
  const fetch: typeof globalThis.fetch = async (input, init) => {
    const response = await stub.fetch(input, init);
    allowed = [];
    return response;
  };
  const provider = ClaudeProvider.make({ apiKey: () => secret, fetch, endpoint: stub.endpoint, retry: noSleep });
  const result = await collect(new ProviderRouter([provider], undefined, { allowedProviders: () => allowed }).respond("S", history, [], NoTools));
  expect(result.error).toMatchObject({ reason: { kind: "providerNotAllowed" } });
  expect(stub.requests).toHaveLength(1);
  expect(result.events.some(event => event.kind === "provider" && event.event.kind === "completed")).toBe(false);
});

test("an escaped credential in a discarded duplicate JSON property cannot survive raw argument replay", async () => {
  const escaped = "\\u0053" + secret.slice(1);
  const stub = new Stub([stream(chunk({ tool_calls: [{
    index: 0, id: "call_1", function: { name: "search_script", arguments: '{"query":"safe","query":"' + escaped + '"}' },
  }] }, "tool_calls"))]);
  const provider = OpenRouterProvider.make({ apiKey: () => secret, fetch: stub.fetch, endpoint: stub.endpoint, retry: noSleep });
  const result = await collect(provider.respond("S", history, [], NoTools));
  expect(result.error).toBeUndefined();
  expect(message(result.events)?.parts).toEqual([{ kind: "toolCall", id: "call_1", name: "search_script", argumentsJSON: '{"query":"safe"}' }]);
});

test("a malformed or throwing consent source fails closed", async () => {
  const provider = new FakeProvider("openRouter");
  for (const allowedProviders of [() => "openRouter" as unknown as ProviderID[], () => { throw new Error(secret); }]) {
    const result = await collect(new ProviderRouter([provider], undefined, { allowedProviders }).respond("S", history, [], NoTools));
    expect(result.error).toMatchObject({ reason: { kind: "noneEnabled" } });
    expect(String(result.error).includes(secret)).toBe(false);
  }
  expect(provider.calls).toBe(0);
});
