import { expect, test, vi } from "vitest";
import { ClaudeProvider, GeminiProvider, OpenRouterProvider, ProviderError, ProviderRouter, RetryPolicy } from "../../src/CoachAgent/index.ts";
import { CloudTransport } from "../../src/CoachAgent/CloudTransport.ts";
import { collect, FakeProvider, message, NoTools, noSleep, SleepRecorder, Stub, StubResponse, stubKey, toolResult, user } from "./TestSupport.ts";

const secret = "SYNTHETIC-KEY-NOT-A-SECRET";
const history = [user("Hi")];
const chunk = (delta: object, finish_reason: string | null = null) => ({ choices: [{ index: 0, delta, finish_reason }] });
const stream = (...items: object[]) => StubResponse.sse(items.map((item) => "data: " + JSON.stringify(item) + "\n\n").join("") + "data: [DONE]\n\n");
const ok = stream(chunk({ content: "OK" }, "stop"));

for (const [provider, streamError] of [
  [OpenRouterProvider, { error: { code: 400, message: "Rejected " + secret } }],
  [ClaudeProvider, { type: "error", error: { type: "invalid_request_error", message: "Rejected " + secret } }],
  [GeminiProvider, { event_type: "error", error: { code: "invalid_request", message: "Rejected " + secret } }],
] as const) {
  for (const [kind, response] of [
    ["HTTP", { status: 400, body: JSON.stringify({ error: { message: "Rejected " + secret } }) }],
    ["stream", stream(streamError)],
  ] as const) {
    test("" + provider.defaultEndpoint + " redacts echoed credentials in " + kind + " errors", async () => {
      const stub = new Stub([response]);
      const result = await collect(provider.make({ apiKey: () => secret, fetch: stub.fetch, endpoint: stub.endpoint, retry: noSleep }).respond("S", history, [], NoTools));
      expect(result.error).toBeInstanceOf(ProviderError);
      expect(String(result.error)).not.toContain(secret);
      expect(JSON.stringify(result.error)).not.toContain(secret);
    });
  }
}

test.each([OpenRouterProvider, ClaudeProvider, GeminiProvider])("transport exceptions cannot expose the provider key", async provider => {
  const stub = new Stub([{ failure: new Error("Request failed for " + secret) }]);
  const result = await collect(provider.make({ apiKey: () => secret, fetch: stub.fetch, endpoint: stub.endpoint, retry: noSleep }).respond("S", history, [], NoTools));
  expect(result.error).toBeInstanceOf(ProviderError);
  expect(String(result.error)).not.toContain(secret);
  expect(JSON.stringify(result.error)).not.toContain(secret);
});

test.each(["reset", "numeric", "date", "metadata", "both"])("OpenRouter rejects %s retry minimum beyond foreground budget", async (kind) => {
  const now = 1_800_000_000_000;
  const clock = vi.spyOn(Date, "now").mockReturnValue(now);
  try {
    const sleeper = new SleepRecorder();
    const reset = String(now + 45_000);
    const headers = new Headers();
    if (kind === "reset") headers.set("X-RateLimit-Reset", reset);
    if (kind === "numeric") headers.set("Retry-After", "45");
    if (kind === "date") headers.set("Retry-After", new Date(now + 45_000).toUTCString());
    if (kind === "both") {
      headers.set("Retry-After", "2");
      headers.set("X-RateLimit-Reset", reset);
    }
    const body = JSON.stringify({ error: { code: 429, message: "Rate limit exceeded", metadata: kind === "metadata" ? { headers: { "X-RateLimit-Reset": reset } } : {} } });
    const stub = new Stub([{ status: 429, body, headers }, ok]);
    const result = await collect(OpenRouterProvider.make({ apiKey: stubKey, fetch: stub.fetch, endpoint: stub.endpoint, retry: sleeper.policy }).respond("S", history, [], NoTools));
    expect(result.error).toMatchObject({ reason: { kind: "tryAgainLater", retryAfter: 45 } });
    expect(stub.requests).toHaveLength(1);
    expect(sleeper.recorded).toEqual([]);
  } finally { clock.mockRestore(); }
});

test("cancelling during a server-directed retry wait prevents the next request", async () => {
  const stub = new Stub([{ status: 429, headers: { "Retry-After": "5" }, body: "{}" }, ok]);
  const controller = new AbortController();
  const base = RetryPolicy.make();
  let enterSleep: () => void = () => {};
  const sleeping = new Promise<void>((resolve) => { enterSleep = resolve; });
  const policy = RetryPolicy.make({ sleep: async (seconds, signal) => {
    enterSleep();
    await base.sleep(seconds, signal);
  } });
  const result = CloudTransport.openStream(stub.endpoint, {}, stub.fetch, policy, controller.signal, OpenRouterProvider.classify);
  await sleeping;
  controller.abort();
  await expect(result).rejects.toMatchObject({ name: "AbortError" });
  expect(stub.requests).toHaveLength(1);
});

test("reasoning_details are assembled and replayed on the tool continuation only", async () => {
  const stub = new Stub([stream(
    chunk({ reasoning_details: [{ type: "reasoning.text", index: 0, id: "r1", text: "Think " }] }),
    chunk({ reasoning_details: [{ type: "reasoning.text", index: 0, text: "carefully", signature: "sig" }] }),
    chunk({ reasoning_details: [{ type: "reasoning.encrypted", index: 1, id: "r2", data: "opaque" }] }),
    chunk({ tool_calls: [{ index: 0, id: "c1", function: { name: "get_script", arguments: "{}" } }] }, "tool_calls"),
  ), ok]);
  const provider = OpenRouterProvider.make({ apiKey: stubKey, fetch: stub.fetch, endpoint: stub.endpoint, retry: noSleep });
  const result = await collect(provider.respond("S", history, [], NoTools));
  expect(result.error).toBeUndefined();
  const assistant = message(result.events);
  if (!assistant) throw new Error("missing assistant");
  expect(result.events.filter((e) => e.kind === "textDelta")).toEqual([]);
  await collect(provider.respond("S", [...history, assistant, { ...user(""), parts: [toolResult("c1", "get_script", "result", false)] }], [], NoTools));
  const bodies = await stub.bodies();
  expect(bodies[1]).toMatchObject({ messages: [
    { role: "system" }, { role: "user" }, { role: "assistant", tool_calls: [{ id: "c1" }], reasoning_details: [
      { type: "reasoning.text", index: 0, id: "r1", text: "Think carefully", signature: "sig" },
      { type: "reasoning.encrypted", index: 1, id: "r2", data: "opaque" },
    ] }, { role: "tool", tool_call_id: "c1" },
  ] });
  for (const other of [ClaudeProvider.messages([assistant]), GeminiProvider.steps([assistant])]) {
    expect(JSON.stringify(other)).not.toContain("Think carefully");
    expect(JSON.stringify(other)).not.toContain("opaque");
  }
});

test.each(["HTTP", "stream"])("transient in-flight 402 (%s) retries without marking usage exhausted", async (kind) => {
  const sleeper = new SleepRecorder();
  const error = { code: 402, message: "In-flight budget exhausted", metadata: { limit_source: "openrouter_in_flight_budget", headers: { "Retry-After": "2" } } };
  const stub = new Stub([kind === "HTTP" ? { status: 402, headers: { "Retry-After": "2" }, body: JSON.stringify({ error }) } : stream({ error }), ok]);
  const provider = OpenRouterProvider.make({ apiKey: stubKey, fetch: stub.fetch, endpoint: stub.endpoint, retry: sleeper.policy });
  const backup = new FakeProvider("claude");
  const router = new ProviderRouter([provider, backup]);
  const result = await collect(router.respond("S", history, [], NoTools));
  expect(result.error).toBeUndefined();
  expect(stub.requests).toHaveLength(2);
  expect(sleeper.recorded).toEqual([2]);
  expect(router.exhaustedUntil.openRouter).toBeUndefined();
  expect(backup.calls).toBe(0);
});

test("finish_reason error never commits partial output or tools", async () => {
  const stub = new Stub([stream(chunk({ content: "partial" }), chunk({ tool_calls: [{ index: 0, id: "c1", function: { name: "get_script", arguments: "{}" } }] }, "error"))]);
  const result = await collect(OpenRouterProvider.make({ apiKey: stubKey, fetch: stub.fetch, endpoint: stub.endpoint, retry: noSleep }).respond("S", history, [], NoTools));
  expect(result.error).toBeInstanceOf(ProviderError);
  expect(message(result.events)).toBeUndefined();
});
