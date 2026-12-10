// A free model that stays silent gives way to the next one, and a dropped connection is named as one.
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { OpenRouterProvider, ProviderRouter } from "../../src/CoachAgent/index.ts";
import { CloudTransport, RetryPolicy, silentModelTimeout } from "../../src/CoachAgent/CloudTransport.ts";
import { collect, NoTools, stubKey, user } from "./TestSupport.ts";

const history = [user("Hi")];
const chunk = (data: object) => new TextEncoder().encode(`data: ${JSON.stringify(data)}\n\n`);
const text = (content: string, finish_reason: string | null = null) => chunk({ choices: [{ index: 0, delta: { content }, finish_reason }] });

/** Each request gets its own stream the test writes to. */
function streams() {
  const opened: { body: unknown; controller: ReadableStreamDefaultController<Uint8Array> }[] = [];
  const fetch = vi.fn<typeof globalThis.fetch>(async (_url, init) => {
    let controller!: ReadableStreamDefaultController<Uint8Array>;
    const stream = new ReadableStream<Uint8Array>({ start(value) { controller = value; } });
    opened.push({ body: JSON.parse(String(init?.body)), controller });
    return new Response(stream, { status: 200 });
  });
  return { fetch, opened };
}

beforeEach(() => vi.useFakeTimers());
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });

test("a free model that sends nothing but pings for 25 s gives way to the next model", async () => {
  const { fetch, opened } = streams();
  const provider = OpenRouterProvider.make({ apiKey: stubKey, fetch, model: OpenRouterProvider.recommended, fallbacks: OpenRouterProvider.backups });
  const result = collect(new ProviderRouter([provider]).respond("S", history, [], NoTools));
  await vi.advanceTimersByTimeAsync(10_000);
  opened[0]!.controller.enqueue(new TextEncoder().encode(": OPENROUTER PROCESSING\n\n"));
  await vi.advanceTimersByTimeAsync(silentModelTimeout - 10_000);
  expect(fetch).toHaveBeenCalledTimes(2);
  expect(opened[1]!.body).toMatchObject({ model: OpenRouterProvider.backups[0], models: [...OpenRouterProvider.backups] });
  opened[1]!.controller.enqueue(text("Hello", "stop"));
  opened[1]!.controller.close();
  const { events, error } = await result;
  expect(error).toBeUndefined();
  expect(events[0]).toMatchObject({ kind: "providerChanged", provider: "openRouter", model: OpenRouterProvider.backups[0] });
  expect(events).toContainEqual({ kind: "provider", provider: "openRouter", event: { kind: "textDelta", text: "Hello" } });
});

test("a model that has started answering is never switched, and the last silent model times out", async () => {
  const { fetch, opened } = streams();
  const answering = collect(OpenRouterProvider.make({ apiKey: stubKey, fetch, model: "a", fallbacks: ["b"] }).respond("S", history, [], NoTools));
  await vi.advanceTimersByTimeAsync(1_000);
  opened[0]!.controller.enqueue(text("Hel"));
  await vi.advanceTimersByTimeAsync(15_000);
  opened[0]!.controller.enqueue(new TextEncoder().encode(": OPENROUTER PROCESSING\n\n"));
  await vi.advanceTimersByTimeAsync(silentModelTimeout - 15_000);
  opened[0]!.controller.enqueue(text("lo", "stop"));
  opened[0]!.controller.close();
  expect((await answering).error).toBeUndefined();
  expect(fetch).toHaveBeenCalledTimes(1);

  const silent = streams();
  const timedOut = collect(OpenRouterProvider.make({ apiKey: stubKey, fetch: silent.fetch }).respond("S", history, [], NoTools));
  await vi.advanceTimersByTimeAsync(silentModelTimeout);
  expect((await timedOut).error).toMatchObject({ reason: { kind: "timeout" } });
  expect(silent.fetch).toHaveBeenCalledTimes(1);
  expect(vi.getTimerCount()).toBe(0);
});

test("losing the network during a reply is a dropped connection, not a reply the AI got wrong", async () => {
  const signal = new AbortController().signal;
  vi.stubGlobal("navigator", { onLine: true });
  expect(CloudTransport.transportError(new TypeError("Failed to fetch"), signal)).toMatchObject({ reason: { kind: "connectionLost" } });
  vi.stubGlobal("navigator", { onLine: false });
  expect(CloudTransport.transportError(new TypeError("network error"), signal, true)).toMatchObject({ reason: { kind: "connectionLost" } });
  expect(CloudTransport.transportError(new DOMException("aborted", "AbortError"), signal, true)).toMatchObject({ reason: { kind: "connectionLost" } });

  const { fetch, opened } = streams();
  const result = collect(OpenRouterProvider.make({ apiKey: stubKey, fetch }).respond("S", history, [], NoTools));
  await vi.advanceTimersByTimeAsync(1_000);
  opened[0]!.controller.enqueue(text("Half a rep"));
  opened[0]!.controller.close();
  expect((await result).error).toMatchObject({ reason: { kind: "connectionLost" }, message: "The connection dropped. Check your internet and try again." });
});

test("a model that never sends its headers also gives way to the next model", async () => {
  const fetch = vi.fn<typeof globalThis.fetch>()
    .mockImplementationOnce(() => new Promise(() => {}))
    .mockImplementationOnce(async () => new Response(new ReadableStream({ start(controller) { controller.enqueue(text("Hi", "stop")); controller.close(); } })));
  const result = collect(new ProviderRouter([OpenRouterProvider.make({ apiKey: stubKey, fetch, model: "a", fallbacks: ["b"] })]).respond("S", history, [], NoTools));
  await vi.advanceTimersByTimeAsync(silentModelTimeout);
  const { events, error } = await result;
  expect(error).toBeUndefined();
  expect(fetch).toHaveBeenCalledTimes(2);
  expect(events[0]).toMatchObject({ kind: "providerChanged", model: "b" });
});

test("a free model that is rate-limited gives way to the next model, and the last one's limit is reported", async () => {
  const seen: string[] = [];
  const answer = (status: number) => new Response(status === 200 ? new ReadableStream<Uint8Array>({ start(c) { c.enqueue(text("Hello", "stop")); c.close(); } }) : "{}", { status });
  const fetch = vi.fn<typeof globalThis.fetch>(async (_url, init) => {
    const model = (JSON.parse(String(init?.body)) as { model: string }).model;
    seen.push(model);
    return answer(model === OpenRouterProvider.recommended ? 429 : 200);
  });
  const retry = RetryPolicy.make({ maxRetries: 0, sleep: async () => {} });
  const provider = OpenRouterProvider.make({ apiKey: stubKey, fetch, model: OpenRouterProvider.recommended, fallbacks: OpenRouterProvider.backups, retry });
  const { events, error } = await collect(new ProviderRouter([provider]).respond("S", history, [], NoTools));
  expect(error).toBeUndefined();
  expect(seen).toEqual([OpenRouterProvider.recommended, OpenRouterProvider.backups[0]]);
  expect(events[0]).toMatchObject({ kind: "providerChanged", model: OpenRouterProvider.backups[0] });

  const limited = vi.fn<typeof globalThis.fetch>(async () => answer(429));
  const alone = OpenRouterProvider.make({ apiKey: stubKey, fetch: limited, model: OpenRouterProvider.recommended, fallbacks: OpenRouterProvider.backups, retry });
  const all = await collect(new ProviderRouter([alone]).respond("S", history, [], NoTools));
  expect(limited).toHaveBeenCalledTimes(1 + OpenRouterProvider.backups.length);
  expect(all.error).toMatchObject({ reason: { kind: "rateLimited" } });
});
