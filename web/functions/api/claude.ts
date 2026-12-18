// A Cloudflare Pages Function: the app's built-in AI, so students need no key. The owner's Anthropic key stays here as
// a secret (ANTHROPIC_API_KEY) and never reaches a browser. Anyone can call this URL, so it forwards only requests
// shaped like the app's own (one model at low effort, plain tools, a capped answer) and stops at a daily number of
// requests per visitor and in all. Nothing is logged or stored except those counts, kept under a hash of the visitor's
// address (an IPv6 visitor's /64) keyed with the server's secret, so the address can't be recovered, and new each day.

/** The part of Cloudflare's D1 (SQLite) the counter uses. */
export interface CountDatabase {
  prepare(query: string): { bind(...values: string[]): CountStatement };
  batch(statements: CountStatement[]): Promise<{ results?: unknown[] }[]>;
}
export type CountStatement = object;

export interface ClaudeProxyEnv {
  ANTHROPIC_API_KEY?: string;
  /** A D1 database for the daily counts. */
  AI_COUNTS?: CountDatabase;
  /** Requests a day across every visitor, and for one visitor. */
  DAILY_LIMIT?: string;
  VISITOR_LIMIT?: string;
}

export const ClaudeProxy = {
  model: "claude-haiku-5-5",
  effort: "low",
  maxTokens: 4000,
  maxBodyBytes: 256 * 1024,
  dailyLimit: 500,
  visitorLimit: 80,
  upstream: "https://api.anthropic.com/v1/messages",
  fields: new Set(["model", "max_tokens", "stream", "system", "messages", "output_config", "cache_control", "tools"]),
  /** The content blocks the app sends (ClaudeProvider.messages) and replays from Claude's own replies. */
  blocks: new Set(["text", "tool_use", "tool_result", "thinking", "redacted_thinking"]),

  async handle(request: Request, env: ClaudeProxyEnv, upstream: typeof fetch = fetch, now = new Date()): Promise<Response> {
    if (request.method !== "POST") return error(405, "invalid_request_error", "Only POST is accepted.");
    // Another site's page can send a text/plain POST without the browser asking first; JSON makes it ask, and this
    // URL never answers that question, so only the app's own pages get through.
    if (!/^application\/json\b/i.test(request.headers.get("content-type") ?? "")) return error(415, "invalid_request_error", "Only JSON is accepted.");
    if (request.headers.get("sec-fetch-site") === "cross-site") return error(403, "permission_error", "Only the app may call this.");
    const key = env.ANTHROPIC_API_KEY?.trim();
    if (!key) return error(503, "api_error", "The app's Claude isn't set up.");
    const text = await request.text();
    if (new TextEncoder().encode(text).length > ClaudeProxy.maxBodyBytes) return error(413, "invalid_request_error", "The request is too large.");
    const body = parse(text);
    const problem = body ? shapeProblem(body) : "The request isn't JSON.";
    if (problem || !body) return error(400, "invalid_request_error", problem ?? "The request isn't JSON.");

    // A 402 tells the app this provider has used up its day, so it moves on instead of retrying.
    let counted: Counted;
    try { counted = await count(request, env, key, now); }
    catch { return error(503, "api_error", "The app's Claude couldn't check today's limit. Try again soon."); }
    if ("limited" in counted) return error(402, "billing_error", counted.limited);
    // A request Anthropic doesn't answer (busy, rate limited, down) gives its count back, so the app's retries don't
    // use up the student's day.
    const refund = () => counted.refund().catch(() => {});

    let response: Response;
    try { response = await upstream(ClaudeProxy.upstream, {
      method: "POST",
      headers: {
        "x-api-key": key,
        "anthropic-version": request.headers.get("anthropic-version") ?? "2023-06-01",
        "content-type": "application/json",
        accept: "text/event-stream",
      },
      body: JSON.stringify({
        ...body,
        max_tokens: Math.min(Number(body.max_tokens) || ClaudeProxy.maxTokens, ClaudeProxy.maxTokens),
        output_config: { effort: ClaudeProxy.effort },
      }),
    }); } catch { await refund(); return error(502, "api_error", "The app's Claude couldn't reach Anthropic."); }
    if (!response.ok) await refund();
    const headers = new Headers({ "content-type": response.headers.get("content-type") ?? "application/json", "cache-control": "no-store" });
    const retryAfter = response.headers.get("retry-after");
    if (retryAfter) headers.set("retry-after", retryAfter);
    return new Response(response.body, { status: response.status, headers });
  },
};

export const onRequestPost = ({ request, env }: { request: Request; env: ClaudeProxyEnv }): Promise<Response> =>
  ClaudeProxy.handle(request, env);

function parse(text: string): Record<string, unknown> | undefined {
  try {
    const value: unknown = JSON.parse(text);
    return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : undefined;
  } catch { return undefined; }
}

function shapeProblem(body: Record<string, unknown>): string | undefined {
  const unknownField = Object.keys(body).find(field => !ClaudeProxy.fields.has(field));
  if (unknownField) return `The field ${unknownField} isn't accepted.`;
  if (body.model !== ClaudeProxy.model) return `Only ${ClaudeProxy.model} is available.`;
  if (body.stream !== true) return "Only streamed replies are available.";
  if (!Array.isArray(body.messages) || body.messages.length === 0) return "The request has no messages.";
  // The app's tools are plain functions it runs itself. Anthropic's own tools (web search, code execution) carry a
  // `type` and cost extra, so they are refused.
  const tools = body.tools ?? [];
  if (!Array.isArray(tools) || tools.some(tool => !tool || typeof tool !== "object" || "type" in tool || typeof (tool as { name?: unknown }).name !== "string")) {
    return "Only the app's own tools are accepted.";
  }
  // Images and documents (which Anthropic may fetch from a URL) aren't something the app sends.
  if (!body.messages.every(message => contentAllowed((message as { content?: unknown } | null)?.content))) return "Only text and the app's tools are accepted.";
  return undefined;
}

function contentAllowed(content: unknown): boolean {
  if (typeof content === "string") return true;
  return Array.isArray(content) && content.every(block => {
    const { type, content: inner } = (block ?? {}) as { type?: unknown; content?: unknown };
    if (typeof type !== "string" || !ClaudeProxy.blocks.has(type)) return false;
    return type !== "tool_result" || inner === undefined || contentAllowed(inner);
  });
}

type Counted = { limited: string } | { refund(): Promise<unknown> };

async function count(request: Request, env: ClaudeProxyEnv, secret: string, now: Date): Promise<Counted> {
  const db = env.AI_COUNTS;
  if (!db) return { limited: "The app's Claude has no daily limit set up, so it is off." };
  const day = now.toISOString().slice(0, 10);
  const visitor = `visitor:${day}:${await digest(secret, `${day}:${visitorAddress(request.headers.get("cf-connecting-ip") ?? "unknown")}`)}`;
  const limit = (value: string | undefined, fallback: number) => Number(value) > 0 ? Math.floor(Number(value)) : fallback;
  // One batch is one transaction. Each count goes up only while under its limit, in the statement that checks it, so
  // requests sent at once can't share a count; the total goes up only if the visitor's did, so a visitor past their
  // limit can't use up everyone's. Only today's counts are kept. A failed batch throws, and the request stops.
  const [, , visitorRow, totalRow] = await db.batch([
    db.prepare("CREATE TABLE IF NOT EXISTS ai_counts (key TEXT PRIMARY KEY, day TEXT NOT NULL, n INTEGER NOT NULL)").bind(),
    db.prepare("DELETE FROM ai_counts WHERE day <> ?1").bind(day),
    db.prepare("INSERT INTO ai_counts (key, day, n) VALUES (?1, ?2, 1) ON CONFLICT (key) DO UPDATE SET n = n + 1 WHERE n < CAST(?3 AS INTEGER) RETURNING n")
      .bind(visitor, day, String(limit(env.VISITOR_LIMIT, ClaudeProxy.visitorLimit))),
    db.prepare("INSERT INTO ai_counts (key, day, n) SELECT ?1, ?2, 1 WHERE changes() > 0 ON CONFLICT (key) DO UPDATE SET n = n + 1 WHERE n < CAST(?3 AS INTEGER) RETURNING n")
      .bind(`total:${day}`, day, String(limit(env.DAILY_LIMIT, ClaudeProxy.dailyLimit))),
  ]);
  if (!visitorRow?.results?.length) return { limited: "You've used up today's turns with the app's Claude." };
  if (!totalRow?.results?.length) return { limited: "The app's Claude has used up today's turns." };
  return { refund: () => db.batch([db.prepare("UPDATE ai_counts SET n = n - 1 WHERE key IN (?1, ?2) AND n > 0").bind(visitor, `total:${day}`)]) };
}

/** An IPv4 address whole; an IPv6 address as its /64, which one visitor's device can move around in. */
export function visitorAddress(address: string): string {
  if (!address.includes(":")) return address;
  const mapped = /^::ffff:(\d{1,3}(?:\.\d{1,3}){3})$/i.exec(address);
  if (mapped) return mapped[1]!;
  const [head = "", tail] = address.toLowerCase().split("::");
  const left = head ? head.split(":") : [], right = tail ? tail.split(":") : [];
  const groups = tail === undefined ? left : [...left, ...Array<string>(Math.max(0, 8 - left.length - right.length)).fill("0"), ...right];
  return groups.slice(0, 4).map(group => (parseInt(group, 16) || 0).toString(16)).join(":") + "::/64";
}

async function digest(secret: string, text: string): Promise<string> {
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const bytes = new Uint8Array(await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(text)));
  return [...bytes.slice(0, 12)].map(byte => byte.toString(16).padStart(2, "0")).join("");
}

function error(status: number, type: string, message: string): Response {
  return new Response(JSON.stringify({ type: "error", error: { type, message } }), {
    status, headers: { "content-type": "application/json", "cache-control": "no-store" },
  });
}
