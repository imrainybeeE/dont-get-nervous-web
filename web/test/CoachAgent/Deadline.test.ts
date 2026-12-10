import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { ChatMessage, ClaudeProvider, CoachAgent, GeminiProvider, Judge, JudgeAnswer, JudgeQuestion, OpenRouterProvider, ProviderError, ProviderRouter, RetryPolicy, type AgentEvent } from "../../src/CoachAgent/index.ts";
import { CloudTransport, connectionTimeout, inactivityTimeout, silentModelTimeout, turnTimeout } from "../../src/CoachAgent/CloudTransport.ts";
import { CoachToolRunner } from "../../src/CoachAgent/CoachTools.ts";
import { JudgePrompt } from "../../src/CoachAgent/Judge.ts";
import { Script } from "../../src/ScriptModel/index.ts";
import { appended, collect, FakeProvider, NoTools, reply, Sample, SleepRecorder, Stub, stubKey, toolCall, user } from "./TestSupport.ts";

const history = [user("Hi")];
const providers = [OpenRouterProvider, ClaudeProvider, GeminiProvider];
const timeout = { reason: { kind: "timeout" } };
const delta = (text: string, finish_reason: string | null = null) =>
  "data: " + JSON.stringify({ choices: [{ index: 0, delta: { content: text }, finish_reason }] }) + "\n\n";

function body(status = 200, cancel: () => void | Promise<void> = () => {}) {
  let controller: ReadableStreamDefaultController<Uint8Array> | undefined;
  const cancelled = vi.fn(cancel);
  const stream = new ReadableStream<Uint8Array>({
    start(value) { controller = value; },
    cancel: cancelled,
  });
  const fetch = vi.fn<typeof globalThis.fetch>(async () => new Response(stream, { status }));
  return {
    fetch, cancelled, stream,
    send(text: string) { controller?.enqueue(new TextEncoder().encode(text)); },
    close() { controller?.close(); },
  };
}

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

test.each(providers)("$defaultEndpoint aborts a hung connection even when fetch ignores its signal", async factory => {
  const fetch = vi.fn<typeof globalThis.fetch>(() => new Promise(() => {}));
  const provider = factory.make({ apiKey: stubKey, fetch });
  const result = collect(provider.respond("S", history, [], NoTools));
  await vi.advanceTimersByTimeAsync(connectionTimeout - 1);
  expect(fetch).toHaveBeenCalledTimes(1);
  const signal = fetch.mock.calls[0]?.[1]?.signal;
  expect(signal?.aborted).toBe(false);
  await vi.advanceTimersByTimeAsync(1);
  expect((await result).error).toMatchObject(timeout);
  expect(signal?.aborted).toBe(true);
  expect(vi.getTimerCount()).toBe(0);
});

test.each(providers)("$defaultEndpoint cancels a stalled stream", async factory => {
  const stalled = body();
  const provider = factory.make({ apiKey: stubKey, fetch: stalled.fetch });
  const result = collect(provider.respond("S", history, [], NoTools));
  await vi.advanceTimersByTimeAsync(inactivityTimeout);
  expect((await result).error).toMatchObject(timeout);
  expect(stalled.cancelled).toHaveBeenCalledTimes(1);
  expect(stalled.stream.locked).toBe(false);
  expect(stalled.fetch.mock.calls[0]?.[1]?.signal?.aborted).toBe(true);
  expect(vi.getTimerCount()).toBe(0);
});

test("an error response body is also subject to inactivity", async () => {
  const stalled = body(429);
  const provider = OpenRouterProvider.make({ apiKey: stubKey, fetch: stalled.fetch });
  const result = collect(provider.respond("S", history, [], NoTools));
  await vi.advanceTimersByTimeAsync(inactivityTimeout);
  expect((await result).error).toMatchObject(timeout);
  expect(stalled.cancelled).toHaveBeenCalledTimes(1);
  expect(stalled.stream.locked).toBe(false);
  expect(stalled.fetch.mock.calls[0]?.[1]?.signal?.aborted).toBe(true);
});

test("a progressing stream can exceed both individual deadlines", async () => {
  const stream = body();
  const provider = OpenRouterProvider.make({ apiKey: stubKey, fetch: stream.fetch });
  const result = collect(provider.respond("S", history, [], NoTools));
  for (const text of ["One ", "two ", "three"]) {
    await vi.advanceTimersByTimeAsync(inactivityTimeout - 1000);
    stream.send(delta(text, text === "three" ? "stop" : null));
  }
  stream.send("data: [DONE]\n\n");
  stream.close();
  const { events, error } = await result;
  expect(error).toBeUndefined();
  expect(events.flatMap(event => event.kind === "textDelta" ? [event.text] : [])).toEqual(["One ", "two ", "three"]);
  expect(vi.getTimerCount()).toBe(0);
});

test("timeout before text falls through to the next provider", async () => {
  const fetch = vi.fn<typeof globalThis.fetch>(() => new Promise(() => {}));
  const backup = new FakeProvider("claude");
  const router = new ProviderRouter([OpenRouterProvider.make({ apiKey: stubKey, fetch }), backup]);
  const result = collect(router.respond("S", history, [], NoTools));
  await vi.advanceTimersByTimeAsync(connectionTimeout);
  const { events, error } = await result;
  expect(error).toBeUndefined();
  expect(backup.calls).toBe(1);
  expect(events.filter(event => event.kind === "providerChanged")).toMatchObject([{ provider: "claude" }]);
  expect(vi.getTimerCount()).toBe(0);
});

test("timeout after visible text preserves the partial coach reply and never switches", async () => {
  const stalled = body();
  const backup = new FakeProvider("claude");
  const router = new ProviderRouter([OpenRouterProvider.make({ apiKey: stubKey, fetch: stalled.fetch }), backup]);
  const coach = new CoachAgent(router, Sample.toolbox());
  const result = collect(coach.send("Hi", [], Sample.context));
  stalled.send(delta("Try the opening."));
  await vi.advanceTimersByTimeAsync(inactivityTimeout);
  const { events, error } = await result;
  expect(error).toMatchObject(timeout);
  expect(backup.calls).toBe(0);
  expect(events.filter(event => event.kind === "textDelta")).toEqual([{ kind: "textDelta", text: "Try the opening." }]);
  expect(appended(events).filter(message => message.role === "assistant")).toMatchObject([
    { parts: [{ kind: "text", text: "Try the opening." }], provider: "openRouter" },
  ]);
  expect(events.some(event => event.kind === "finished")).toBe(false);
  expect(vi.getTimerCount()).toBe(0);
});

test("caller abort reaches fetch and prevents fallback", async () => {
  const stream = body();
  const backup = new FakeProvider("claude");
  const router = new ProviderRouter([OpenRouterProvider.make({ apiKey: stubKey, fetch: stream.fetch }), backup]);
  const controller = new AbortController();
  const result = collect(router.respond("S", history, [], NoTools, controller.signal));
  await vi.advanceTimersByTimeAsync(100);
  controller.abort();
  expect((await result).error).toBe(controller.signal.reason);
  expect(stream.fetch.mock.calls[0]?.[1]?.signal?.aborted).toBe(true);
  expect(stream.cancelled).toHaveBeenCalledTimes(1);
  expect(backup.calls).toBe(0);
  expect(vi.getTimerCount()).toBe(0);
});

test("a continuously progressing stream still stops at the whole-turn limit", async () => {
  const stream = body();
  const router = new ProviderRouter([OpenRouterProvider.make({ apiKey: stubKey, fetch: stream.fetch })]);
  const result = collect(router.respond("S", history, [], NoTools));
  for (let time = 0; time < turnTimeout - 1000; time += 10_000) {
    if (time !== 0) await vi.advanceTimersByTimeAsync(10_000);
    stream.send(delta("word "));
  }
  await vi.advanceTimersByTimeAsync(turnTimeout % 10_000);
  expect((await result).error).toMatchObject(timeout);
  expect(stream.cancelled).toHaveBeenCalledTimes(1);
  expect(vi.getTimerCount()).toBe(0);
});

test("long retry-after skips foreground sleep, then falls back without exhausting quota", async () => {
  const stub = new Stub([{ status: 429, headers: { "Retry-After": "86400" }, body: "{}" }]);
  const sleeper = new SleepRecorder();
  const provider = OpenRouterProvider.make({ apiKey: stubKey, fetch: stub.fetch, retry: sleeper.policy });
  const backup = new FakeProvider("claude");
  const router = new ProviderRouter([provider, backup]);
  const result = await collect(router.respond("S", history, [], NoTools));
  expect(result.error).toBeUndefined();
  expect(backup.calls).toBe(1);
  expect(stub.requests).toHaveLength(1);
  expect(sleeper.recorded).toEqual([]);
  expect(router.exhaustedUntil).toEqual({});
  expect(vi.getTimerCount()).toBe(0);
});

const script = Script.make({ id: Sample.scriptID, title: "Refill", body: Sample.body, language: "en", strictness: "verbatim" });

test("judge correction shares the original whole-turn budget", async () => {
  let resolveSecond: (() => void) | undefined;
  const provider = new FakeProvider("openRouter", call => {
    if (call === 0) return new Promise(resolve => setTimeout(() => resolve(reply("Not JSON")), 40_000));
    return new Promise(resolve => { resolveSecond = () => resolve(reply('{"question":"Why?","sentences":[1]}')); });
  });
  const judge = new Judge(new ProviderRouter([provider]));
  const pending = judge.ask(script, "standard", []);
  const rejected = expect(pending).rejects.toMatchObject(timeout);
  await vi.advanceTimersByTimeAsync(40_000);
  expect(provider.calls).toBe(2);
  await vi.advanceTimersByTimeAsync(turnTimeout - 40_000);
  await rejected;
  resolveSecond?.();
  await vi.advanceTimersByTimeAsync(0);
  expect(vi.getTimerCount()).toBe(0);
});

test("judge assessment passes caller cancellation to the cloud request", async () => {
  const stream = body();
  const provider = OpenRouterProvider.make({ apiKey: stubKey, fetch: stream.fetch });
  const judge = new Judge(new ProviderRouter([provider]));
  const controller = new AbortController();
  const pending = judge.assess(JudgeAnswer.make({ text: "Because of waste", duration: 2 }),
    JudgeQuestion.make("Why?", [0]), script, "standard", [], controller.signal);
  await vi.advanceTimersByTimeAsync(100);
  controller.abort();
  await expect(pending).rejects.toBe(controller.signal.reason);
  await vi.advanceTimersByTimeAsync(0);
  expect(stream.fetch.mock.calls[0]?.[1]?.signal?.aborted).toBe(true);
});


test("return during a pending iterator read settles it and aborts the underlying request", async () => {
  const stalled = body();
  const router = new ProviderRouter([OpenRouterProvider.make({ apiKey: stubKey, fetch: stalled.fetch })]);
  const iterator = router.respond("S", history, [], NoTools)[Symbol.asyncIterator]();
  const pending = iterator.next();
  await vi.advanceTimersByTimeAsync(100);
  expect(stalled.fetch).toHaveBeenCalledTimes(1);
  await iterator.return?.();
  expect(await pending).toEqual({ done: true, value: undefined });
  await vi.advanceTimersByTimeAsync(0);
  expect(stalled.fetch.mock.calls[0]?.[1]?.signal?.aborted).toBe(true);
  expect(stalled.cancelled).toHaveBeenCalledTimes(1);
  expect(stalled.stream.locked).toBe(false);
  expect(vi.getTimerCount()).toBe(0);
});

test("late response headers after cancellation are disposed without starting a fallback", async () => {
  const late = body();
  let resolveFetch: ((response: Response) => void) | undefined;
  const fetch = vi.fn<typeof globalThis.fetch>(() => new Promise(resolve => { resolveFetch = resolve; }));
  const backup = new FakeProvider("claude");
  const router = new ProviderRouter([OpenRouterProvider.make({ apiKey: stubKey, fetch }), backup]);
  const controller = new AbortController();
  const pending = collect(router.respond("S", history, [], NoTools, controller.signal));
  await vi.advanceTimersByTimeAsync(100);
  // Even a caller-supplied timeout error is cancellation, never a fallback trigger.
  controller.abort(new ProviderError({ kind: "timeout" }));
  expect((await pending).error).toBe(controller.signal.reason);
  resolveFetch?.(new Response(late.stream));
  await vi.advanceTimersByTimeAsync(0);
  expect(fetch.mock.calls[0]?.[1]?.signal?.aborted).toBe(true);
  expect(late.cancelled).toHaveBeenCalledTimes(1);
  expect(late.stream.locked).toBe(false);
  expect(backup.calls).toBe(0);
  expect(vi.getTimerCount()).toBe(0);
});

test("a request-init signal also cancels a returned but unread response body", async () => {
  const stalled = body();
  const controller = new AbortController();
  const stream = await CloudTransport.openStream("https://fake.test", { signal: controller.signal }, stalled.fetch,
    RetryPolicy.make(), new AbortController().signal, OpenRouterProvider.classify);
  expect(stalled.stream.locked).toBe(true);
  controller.abort();
  expect(stalled.cancelled).toHaveBeenCalledTimes(1);
  expect(stalled.stream.locked).toBe(false);
  const reader = stream?.getReader();
  await expect(reader?.read()).rejects.toBe(controller.signal.reason);
  reader?.releaseLock();
  expect(vi.getTimerCount()).toBe(0);
});

test("inactivity ignores empty chunks and does not wait for a stuck cancel callback", async () => {
  const stalled = body(200, () => new Promise(() => {}));
  const provider = OpenRouterProvider.make({ apiKey: stubKey, fetch: stalled.fetch });
  const pending = collect(provider.respond("S", history, [], NoTools));
  await vi.advanceTimersByTimeAsync(10_000);
  stalled.send("");
  await vi.advanceTimersByTimeAsync(inactivityTimeout - 10_000);
  expect((await pending).error).toMatchObject(timeout);
  expect(stalled.cancelled).toHaveBeenCalledTimes(1);
  expect(stalled.stream.locked).toBe(false);
  expect(vi.getTimerCount()).toBe(0);
});

test("the overall budget includes HTTP backoff, connection timeout and fallback", async () => {
  const firstFetch = vi.fn<typeof globalThis.fetch>()
    .mockImplementationOnce(() => new Promise(resolve => setTimeout(() => resolve(new Response("{}", {
      status: 429, headers: { "Retry-After": "10" },
    })), 10_000)))
    .mockImplementation(() => new Promise(() => {}));
  const second = body();
  const third = new FakeProvider("gemini");
  const router = new ProviderRouter([
    OpenRouterProvider.make({ apiKey: stubKey, fetch: firstFetch }),
    ClaudeProvider.make({ apiKey: stubKey, fetch: second.fetch }),
    third,
  ]);
  const pending = collect(router.respond("S", history, [], NoTools));
  await vi.advanceTimersByTimeAsync(20_000);
  expect(firstFetch).toHaveBeenCalledTimes(2);
  // The free model sent nothing, so it gives way to the next provider.
  await vi.advanceTimersByTimeAsync(silentModelTimeout - 20_000);
  expect(second.fetch).toHaveBeenCalledTimes(1);
  await vi.advanceTimersByTimeAsync(15_000);
  second.send(": heartbeat\n\n");
  await vi.advanceTimersByTimeAsync(19_000);
  second.send(": heartbeat\n\n");
  await vi.advanceTimersByTimeAsync(turnTimeout - 59_000);
  expect((await pending).error).toMatchObject(timeout);
  expect(second.cancelled).toHaveBeenCalledTimes(1);
  expect(third.calls).toBe(0);
  expect(vi.getTimerCount()).toBe(0);
});

test("caller cancellation during a non-cooperative backoff cannot fall through", async () => {
  const stub = new Stub([{ status: 429, body: "{}", headers: { "Retry-After": "5" } }]);
  const sleep = vi.fn(() => new Promise<void>(() => {}));
  const provider = OpenRouterProvider.make({ apiKey: stubKey, fetch: stub.fetch, retry: RetryPolicy.make({ sleep }) });
  const backup = new FakeProvider("claude");
  const controller = new AbortController();
  const pending = collect(new ProviderRouter([provider, backup]).respond("S", history, [], NoTools, controller.signal));
  await vi.advanceTimersByTimeAsync(0);
  expect(sleep).toHaveBeenCalledTimes(1);
  controller.abort();
  expect((await pending).error).toBe(controller.signal.reason);
  expect(stub.requests).toHaveLength(1);
  expect(backup.calls).toBe(0);
  expect(vi.getTimerCount()).toBe(0);
});

test.each([false, true])("a streamed overload with excessive retry hint (partial=%s)", async partial => {
  const error = "data: " + JSON.stringify({ error: { code: 503, message: "Busy",
    metadata: { headers: { "Retry-After": "45" } } } }) + "\n\n";
  const stub = new Stub([{ body: (partial ? delta("Try this.") : "") + error }]);
  const sleeper = new SleepRecorder();
  const provider = OpenRouterProvider.make({ apiKey: stubKey, fetch: stub.fetch, retry: sleeper.policy });
  const backup = new FakeProvider("claude");
  const coach = new CoachAgent(new ProviderRouter([provider, backup]), Sample.toolbox());
  const { events, error: failure } = await collect(coach.send("Hi", [], Sample.context));
  if (partial) {
    expect(failure).toMatchObject({ reason: { kind: "tryAgainLater", retryAfter: 45 } });
    expect(backup.calls).toBe(0);
    expect(appended(events).filter(message => message.role === "assistant")).toMatchObject([
      { provider: "openRouter", parts: [{ kind: "text", text: "Try this." }] },
    ]);
  } else {
    expect(failure).toBeUndefined();
    expect(backup.calls).toBe(1);
  }
  expect(stub.requests).toHaveLength(1);
  expect(sleeper.recorded).toEqual([]);
  expect(vi.getTimerCount()).toBe(0);
});

test("coach tool execution spends the same turn budget as the model request", async () => {
  let resolveCount: ((count: number) => void) | undefined;
  const toolbox = { ...Sample.toolbox(), sentenceCount: vi.fn(() => new Promise<number>(resolve => { resolveCount = resolve; })) };
  const provider = new FakeProvider("openRouter", () => new Promise(resolve => setTimeout(() => resolve(
    ChatMessage.make({ role: "assistant", parts: [toolCall("c1", "suggest_drill", '{"start_sentence":1,"end_sentence":1,"reason":"Practice"}')] })
  ), 40_000)));
  const coach = new CoachAgent(new ProviderRouter([provider]), toolbox);
  const pending = collect(coach.send("Hi", [], Sample.context));
  await vi.advanceTimersByTimeAsync(40_000);
  expect(toolbox.sentenceCount).toHaveBeenCalledTimes(1);
  await vi.advanceTimersByTimeAsync(turnTimeout - 40_000);
  const { events, error } = await pending;
  expect(error).toMatchObject(timeout);
  expect(provider.calls).toBe(1);
  expect(events).toContainEqual({ kind: "toolStarted", name: "suggest_drill" });
  expect(events.some(event => event.kind === "drillSuggested" || event.kind === "toolFinished")).toBe(false);
  resolveCount?.(5);
  await vi.advanceTimersByTimeAsync(0);
  expect(provider.calls).toBe(1);
  expect(vi.getTimerCount()).toBe(0);
});

test("a cancelled tool rejects promptly and suppresses late output", async () => {
  let resolveCount: ((count: number) => void) | undefined;
  const toolbox = { ...Sample.toolbox(), sentenceCount: () => new Promise<number>(resolve => { resolveCount = resolve; }) };
  const controller = new AbortController();
  const events: AgentEvent[] = [];
  const runner = CoachToolRunner.make(toolbox, event => events.push(event), controller.signal);
  const pending = runner.execute("suggest_drill", '{"start_sentence":1,"end_sentence":1,"reason":"Practice"}');
  controller.abort();
  await expect(pending).rejects.toBe(controller.signal.reason);
  resolveCount?.(5);
  await vi.advanceTimersByTimeAsync(0);
  expect(events).toEqual([{ kind: "toolStarted", name: "suggest_drill" }]);
});

test("judge context preparation cannot consume an unbounded time before the request", async () => {
  const context = vi.spyOn(JudgePrompt, "context").mockImplementation(() => new Promise(() => {}));
  try {
    const provider = new FakeProvider("openRouter");
    const pending = new Judge(new ProviderRouter([provider])).ask(script, "standard", []);
    const rejected = expect(pending).rejects.toMatchObject(timeout);
    await vi.advanceTimersByTimeAsync(turnTimeout);
    await rejected;
    expect(provider.calls).toBe(0);
    expect(vi.getTimerCount()).toBe(0);
  } finally { context.mockRestore(); }
});
