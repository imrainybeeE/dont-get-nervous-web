// A Cloudflare Pages Function: the app's built-in AI, so students need no key. The owner's Anthropic key stays here as
// a secret (ANTHROPIC_API_KEY) and never reaches a browser. Anyone can call this URL, so it forwards only requests
// shaped like the app's own (one model at low effort, plain tools, a capped answer) and stops at a daily number of
// requests per visitor and in all. Nothing is logged or stored except those
// counts, kept under a one-way hash of the visitor's address that changes daily.

interface Counter {
  get(key: string): Promise<string | null>;
  put(key: string, value: string, options?: { expirationTtl?: number }): Promise<void>;
}

export interface ClaudeProxyEnv {
  ANTHROPIC_API_KEY?: string;
  /** A KV namespace for the daily counts. */
  AI_LIMITS?: Counter;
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
  visitorLimit: 40,
  upstream: "https://api.anthropic.com/v1/messages",
  fields: new Set(["model", "max_tokens", "stream", "system", "messages", "output_config", "cache_control", "tools"]),

  async handle(request: Request, env: ClaudeProxyEnv, upstream: typeof fetch = fetch, now = new Date()): Promise<Response> {
    if (request.method !== "POST") return error(405, "invalid_request_error", "Only POST is accepted.");
    const key = env.ANTHROPIC_API_KEY?.trim();
    if (!key) return error(503, "api_error", "The app's Claude isn't set up.");
    const text = await request.text();
    if (new TextEncoder().encode(text).length > ClaudeProxy.maxBodyBytes) return error(413, "invalid_request_error", "The request is too large.");
    const body = parse(text);
    const problem = body ? shapeProblem(body) : "The request isn't JSON.";
    if (problem || !body) return error(400, "invalid_request_error", problem ?? "The request isn't JSON.");

    // A 402 tells the app this provider has used up its day, so it moves on instead of retrying.
    const limited = await count(request, env, now);
    if (limited) return error(402, "billing_error", limited);

    const response = await upstream(ClaudeProxy.upstream, {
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
    });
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
  return undefined;
}

async function count(request: Request, env: ClaudeProxyEnv, now: Date): Promise<string | undefined> {
  const store = env.AI_LIMITS;
  if (!store) return "The app's Claude has no daily limit set up, so it is off.";
  const day = now.toISOString().slice(0, 10);
  const address = request.headers.get("cf-connecting-ip") ?? "unknown";
  const visitor = `visitor:${day}:${await digest(`${day}:${address}`)}`;
  const total = `total:${day}`;
  const [visitorCount, totalCount] = await Promise.all([store.get(visitor), store.get(total)]);
  const limit = (value: string | undefined, fallback: number) => Number(value) > 0 ? Number(value) : fallback;
  if (Number(totalCount) >= limit(env.DAILY_LIMIT, ClaudeProxy.dailyLimit)) return "The app's Claude has used up today's turns.";
  if (Number(visitorCount) >= limit(env.VISITOR_LIMIT, ClaudeProxy.visitorLimit)) return "You've used up today's turns with the app's Claude.";
  // Counts expire after two days. KV is eventually consistent, so the limits are close, not exact; Anthropic's spend
  // limit on the key is the hard stop.
  await Promise.all([
    store.put(visitor, String(Number(visitorCount) + 1), { expirationTtl: 172_800 }),
    store.put(total, String(Number(totalCount) + 1), { expirationTtl: 172_800 }),
  ]);
  return undefined;
}

async function digest(text: string): Promise<string> {
  const bytes = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text)));
  return [...bytes.slice(0, 12)].map(byte => byte.toString(16).padStart(2, "0")).join("");
}

function error(status: number, type: string, message: string): Response {
  return new Response(JSON.stringify({ type: "error", error: { type, message } }), {
    status, headers: { "content-type": "application/json", "cache-control": "no-store" },
  });
}
