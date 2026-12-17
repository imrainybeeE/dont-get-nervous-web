import { expect, test, vi } from "vitest";
import { ClaudeProvider, CoachTools } from "../../src/CoachAgent/index.ts";
import { ClaudeProxy, type ClaudeProxyEnv } from "../../functions/api/claude.ts";

class MemoryCounter {
  readonly values = new Map<string, string>();
  async get(key: string) { return this.values.get(key) ?? null; }
  async put(key: string, value: string) { this.values.set(key, value); }
}

const secret = "sk-ant-api03-server-only-test-key";
const env = (overrides: Partial<ClaudeProxyEnv> = {}): ClaudeProxyEnv => ({ ANTHROPIC_API_KEY: secret, AI_LIMITS: new MemoryCounter(), ...overrides });
// The body the app itself sends, so the proxy can't drift from it.
const appBody = () => ClaudeProvider.make({ apiKey: () => "built-in" }).requestBody(
  "Coach the student.", [{ role: "user", content: [{ type: "text", text: "How do I open?" }] }], CoachTools.specs) as Record<string, unknown>;
const post = (body: unknown, address = "203.0.113.7") => new Request("https://dont-get-nervous.pages.dev/api/claude", {
  method: "POST", body: JSON.stringify(body),
  headers: { "content-type": "application/json", "anthropic-version": "2023-06-01", "x-api-key": "built-in", "cf-connecting-ip": address },
});
const upstream = () => vi.fn(async (_url: string | URL | Request, _init?: RequestInit) =>
  new Response("event: message_stop\ndata: {}\n\n", { status: 200, headers: { "content-type": "text/event-stream" } }));

test("the app's own request is forwarded with the server's key and a capped answer length", async () => {
  const fetch = upstream();
  const response = await ClaudeProxy.handle(post(appBody()), env(), fetch);
  expect(response.status).toBe(200);
  expect(await response.text()).toContain("message_stop");
  const [url, init] = fetch.mock.calls[0]!;
  expect(url).toBe("https://api.anthropic.com/v1/messages");
  expect((init!.headers as Record<string, string>)["x-api-key"]).toBe(secret);
  const sent = JSON.parse(String(init!.body)) as { model: string; max_tokens: number; output_config: unknown; tools: unknown[] };
  expect(sent.model).toBe(ClaudeProxy.model);
  expect(sent.output_config).toEqual({ effort: "low" });
  expect(sent.max_tokens).toBe(ClaudeProxy.maxTokens);
  expect(sent.tools).toHaveLength(CoachTools.specs.length);
});

test("a caller asking for more effort still gets low effort", async () => {
  const fetch = upstream();
  await ClaudeProxy.handle(post({ ...appBody(), output_config: { effort: "max" } }), env(), fetch);
  expect(JSON.parse(String(fetch.mock.calls[0]![1]!.body)).output_config).toEqual({ effort: "low" });
});

test.each([
  ["another model", { ...appBody(), model: "claude-opus-5-5" }],
  ["an unknown field", { ...appBody(), metadata: { user_id: "x" } }],
  ["one of Anthropic's paid tools", { ...appBody(), tools: [{ type: "web_search_20250305", name: "web_search" }] }],
  ["an unstreamed reply", { ...appBody(), stream: false }],
  ["no messages", { ...appBody(), messages: [] }],
])("a request with %s is refused before it reaches Anthropic", async (_name, body) => {
  const fetch = upstream();
  const response = await ClaudeProxy.handle(post(body), env(), fetch);
  expect(response.status).toBe(400);
  expect(fetch).not.toHaveBeenCalled();
});

test("each visitor and the whole app stop at their daily limits, which the app reads as usage used up", async () => {
  const counter = new MemoryCounter();
  const limits = env({ AI_LIMITS: counter, VISITOR_LIMIT: "2", DAILY_LIMIT: "3" });
  const fetch = upstream();
  const day = new Date("2026-12-17T09:00:00Z");
  const statuses = [];
  for (const address of ["198.51.100.1", "198.51.100.1", "198.51.100.1", "198.51.100.2", "198.51.100.3"]) {
    statuses.push((await ClaudeProxy.handle(post(appBody(), address), limits, fetch, day)).status);
  }
  expect(statuses).toEqual([200, 200, 402, 200, 402]);
  expect(fetch).toHaveBeenCalledTimes(3);
  // The next day starts again.
  expect((await ClaudeProxy.handle(post(appBody(), "198.51.100.3"), limits, fetch, new Date("2026-12-18T09:00:00Z"))).status).toBe(200);
  // Counts are kept under a hash, never the address itself.
  expect([...counter.values.keys()].join(" ")).not.toContain("198.51.100");

  const refused = await ClaudeProxy.handle(post(appBody(), "198.51.100.1"), limits, fetch, day);
  const problem = ClaudeProvider.classify(refused.status, refused, await refused.text());
  expect(problem.reason.kind).toBe("usageExhausted");
});

test("without its key or its counter the proxy is off and never calls Anthropic", async () => {
  const fetch = upstream();
  expect((await ClaudeProxy.handle(post(appBody()), env({ ANTHROPIC_API_KEY: undefined }), fetch)).status).toBe(503);
  expect((await ClaudeProxy.handle(post(appBody()), env({ AI_LIMITS: undefined }), fetch)).status).toBe(402);
  expect(fetch).not.toHaveBeenCalled();
});

test("no reply carries the server's key", async () => {
  const echo = vi.fn(async () => new Response(JSON.stringify({ type: "error", error: { type: "invalid_request_error", message: "bad" } }), { status: 400 }));
  const response = await ClaudeProxy.handle(post(appBody()), env(), echo);
  expect(await response.text()).not.toContain(secret);
});
