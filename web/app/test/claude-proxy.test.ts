import { DatabaseSync } from "node:sqlite";
import { expect, test, vi } from "vitest";
import { ClaudeProvider, CoachTools } from "../../src/CoachAgent/index.ts";
import { ClaudeProxy, visitorAddress, type ClaudeProxyEnv, type CountDatabase, type CountStatement } from "../../functions/api/claude.ts";
import { providerMessage } from "../src/data/messages.ts";

/** D1 is SQLite: the proxy's own SQL runs here, each batch in one transaction as D1 runs it. */
class SqliteCounts implements CountDatabase {
  readonly db = new DatabaseSync(":memory:");
  prepare(query: string) { return { bind: (...values: string[]): CountStatement => ({ query, values }) }; }
  async batch(statements: CountStatement[]) {
    this.db.exec("BEGIN");
    try {
      const results = (statements as { query: string; values: string[] }[]).map(({ query, values }) => ({ results: this.db.prepare(query).all(...values) }));
      this.db.exec("COMMIT");
      return results;
    } catch (error) { this.db.exec("ROLLBACK"); throw error; }
  }
  keys(): string[] {
    try { return this.db.prepare("SELECT key FROM ai_counts").all().map(row => String(row.key)); } catch { return []; }
  }
}

const secret = "sk-ant-api03-server-only-test-key";
const env = (overrides: Partial<ClaudeProxyEnv> = {}): ClaudeProxyEnv => ({ ANTHROPIC_API_KEY: secret, AI_COUNTS: new SqliteCounts(), ...overrides });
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
  const counter = new SqliteCounts();
  const limits = env({ AI_COUNTS: counter, VISITOR_LIMIT: "2", DAILY_LIMIT: "3" });
  const fetch = upstream();
  const day = new Date("2026-12-17T09:00:00Z");
  const statuses = [];
  for (const address of ["198.51.100.1", "198.51.100.1", "198.51.100.1", "198.51.100.2", "198.51.100.3"]) {
    statuses.push((await ClaudeProxy.handle(post(appBody(), address), limits, fetch, day)).status);
  }
  expect(statuses).toEqual([200, 200, 402, 200, 402]);
  expect(fetch).toHaveBeenCalledTimes(3);
  // Counts are kept under a hash, never the address itself.
  expect(counter.keys().join(" ")).not.toContain("198.51.100");

  const refused = await ClaudeProxy.handle(post(appBody(), "198.51.100.1"), limits, fetch, day);
  const problem = ClaudeProvider.classify(refused.status, refused, await refused.text());
  expect(problem.reason.kind).toBe("usageExhausted");
  vi.stubEnv("VITE_CLAUDE_PROXY", "/api/claude");
  try {
    if (problem.reason.kind === "usageExhausted") expect(providerMessage(problem.reason).text).toBe("The free AI has used up today's turns.");
  } finally { vi.unstubAllEnvs(); }
  // The next day starts again.
  expect((await ClaudeProxy.handle(post(appBody(), "198.51.100.3"), limits, fetch, new Date("2026-12-18T09:00:00Z"))).status).toBe(200);
});

test("without its key or its counter the proxy is off and never calls Anthropic", async () => {
  const fetch = upstream();
  expect((await ClaudeProxy.handle(post(appBody()), env({ ANTHROPIC_API_KEY: undefined }), fetch)).status).toBe(503);
  expect((await ClaudeProxy.handle(post(appBody()), env({ AI_COUNTS: undefined }), fetch)).status).toBe(402);
  expect(fetch).not.toHaveBeenCalled();
});

test("no reply carries the server's key", async () => {
  const echo = vi.fn(async () => new Response(JSON.stringify({ type: "error", error: { type: "invalid_request_error", message: "bad" } }), { status: 400 }));
  const response = await ClaudeProxy.handle(post(appBody()), env(), echo);
  expect(await response.text()).not.toContain(secret);
});

test("when the counts can't be kept, the request stops for now and never reaches Anthropic", async () => {
  const broken = new SqliteCounts();
  broken.batch = async () => { throw new Error("D1 unavailable"); };
  const fetch = upstream();
  expect((await ClaudeProxy.handle(post(appBody()), env({ AI_COUNTS: broken }), fetch)).status).toBe(503);
  expect(fetch).not.toHaveBeenCalled();
});

test("requests sent all at once can't share a count, so a visitor gets exactly their limit", async () => {
  const limits = env({ VISITOR_LIMIT: "2", DAILY_LIMIT: "5" });
  const fetch = upstream();
  const statuses = await Promise.all(Array.from({ length: 10 }, (_, i) =>
    ClaudeProxy.handle(post(appBody(), i < 8 ? "198.51.100.20" : `198.51.100.${30 + i}`), limits, fetch).then(response => response.status)));
  expect(statuses.filter(status => status === 200)).toHaveLength(4);
  expect(fetch).toHaveBeenCalledTimes(4);
});

test("an IPv6 visitor is one visitor across their /64, however the address is written", async () => {
  const limits = env({ VISITOR_LIMIT: "1" });
  const fetch = upstream();
  const status = async (address: string) => (await ClaudeProxy.handle(post(appBody(), address), limits, fetch)).status;
  expect(await status("2001:db8:0:5::1")).toBe(200);
  expect(await status("2001:0db8:0000:0005:ffff:abcd:1234:9")).toBe(402);
  expect(await status("2001:db8:0:6::1")).toBe(200);
  expect(await status("2001:db8::7")).toBe(200);
  expect(await status("2001:db8:0:0:1::7")).toBe(402);
});

test("the visitor's count is kept under a keyed hash, so the address can't be recovered by hashing guesses", async () => {
  const counter = new SqliteCounts();
  const day = new Date("2026-12-17T09:00:00Z");
  await ClaudeProxy.handle(post(appBody(), "198.51.100.9"), env({ AI_COUNTS: counter }), upstream(), day);
  const plain = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode("2026-12-17:198.51.100.9")));
  const guess = [...plain.slice(0, 12)].map(byte => byte.toString(16).padStart(2, "0")).join("");
  const keys = counter.keys();
  expect(keys.some(key => key.startsWith("visitor:2026-12-17:"))).toBe(true);
  expect(keys.join(" ")).not.toContain(guess);
});

const withUserContent = (content: unknown) => ({ ...appBody(), messages: [{ role: "user", content }] });
test.each([
  ["an image", [{ type: "image", source: { type: "url", url: "https://example.com/a.png" } }]],
  ["a document", [{ type: "document", source: { type: "url", url: "https://example.com/a.pdf" } }]],
  ["an image inside a tool result", [{ type: "tool_result", tool_use_id: "t1", content: [{ type: "image", source: { type: "url", url: "https://example.com/a.png" } }] }]],
  ["a server tool's result", [{ type: "web_search_tool_result", tool_use_id: "t1", content: [] }]],
])("a message with %s is refused before it is counted", async (_name, content) => {
  const counter = new SqliteCounts();
  const fetch = upstream();
  expect((await ClaudeProxy.handle(post(withUserContent(content)), env({ AI_COUNTS: counter }), fetch)).status).toBe(400);
  expect(fetch).not.toHaveBeenCalled();
  expect(counter.keys()).toEqual([]);
});

test("the blocks the app replays from Claude's own replies are accepted", async () => {
  const fetch = upstream();
  const body = { ...appBody(), messages: [
    { role: "user", content: "Help me open." },
    { role: "assistant", content: [{ type: "thinking", thinking: "…", signature: "s" }, { type: "redacted_thinking", data: "x" },
      { type: "text", text: "Try this." }, { type: "tool_use", id: "t1", name: "suggest_drill", input: {} }] },
    { role: "user", content: [{ type: "tool_result", tool_use_id: "t1", content: "Shown." }, { type: "text", text: "Thanks" }] },
  ] };
  expect((await ClaudeProxy.handle(post(body), env(), fetch)).status).toBe(200);
});

test("a request another site's page could send without asking the browser first is refused before it is counted", async () => {
  const counter = new SqliteCounts();
  const fetch = upstream();
  const plain = new Request("https://dont-get-nervous.pages.dev/api/claude", { method: "POST", body: JSON.stringify(appBody()), headers: { "content-type": "text/plain" } });
  expect((await ClaudeProxy.handle(plain, env({ AI_COUNTS: counter }), fetch)).status).toBe(415);
  const crossSite = new Request("https://dont-get-nervous.pages.dev/api/claude", { method: "POST", body: JSON.stringify(appBody()),
    headers: { "content-type": "application/json", "sec-fetch-site": "cross-site" } });
  expect((await ClaudeProxy.handle(crossSite, env({ AI_COUNTS: counter }), fetch)).status).toBe(403);
  expect(fetch).not.toHaveBeenCalled();
  expect(counter.keys()).toEqual([]);
});

test("a request Anthropic doesn't answer (busy, rate limited, down) gives its count back", async () => {
  const limits = env({ VISITOR_LIMIT: "1" });
  const busy = vi.fn(async () => new Response(JSON.stringify({ type: "error", error: { type: "overloaded_error", message: "Overloaded" } }), { status: 529 }));
  expect((await ClaudeProxy.handle(post(appBody(), "198.51.100.40"), limits, busy)).status).toBe(529);
  expect((await ClaudeProxy.handle(post(appBody(), "198.51.100.40"), limits, upstream())).status).toBe(200);
});

test("an IPv4 address written as IPv6 counts as that IPv4 address, not as one shared /64", () => {
  expect(visitorAddress("::ffff:198.51.100.7")).toBe("198.51.100.7");
  expect(visitorAddress("::FFFF:203.0.113.9")).toBe("203.0.113.9");
  expect(visitorAddress("2001:db8:0:5::1")).toBe("2001:db8:0:5::/64");
});
