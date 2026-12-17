import { afterEach, expect, test, vi } from "vitest";
import { ChatMessage, ProviderRouter, type SecretStore } from "../../src/CoachAgent/index.ts";
import { AppSettings } from "../../src/Storage/index.ts";
import { builtInClaudeKey, builtInKey, freeAIProviders, routeBuiltInClaude } from "../src/backend/builtInAI.ts";

afterEach(() => vi.unstubAllEnvs());

const claudeReply = () => new Response([
  { type: "content_block_start", index: 0, content_block: { type: "text", text: "" } },
  { type: "content_block_delta", index: 0, delta: { type: "text_delta", text: "Start with a question." } },
  { type: "content_block_stop", index: 0 },
  { type: "message_delta", delta: { stop_reason: "end_turn" } },
  { type: "message_stop" },
].map(event => `event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`).join(""), { status: 200, headers: { "content-type": "text/event-stream" } });

async function ask(fetch: typeof globalThis.fetch, ownClaudeKey?: string): Promise<string> {
  const read = (id: "openRouter" | "claude" | "gemini") => (id === "claude" ? ownClaudeKey : undefined) ?? builtInKey(id);
  const keys: SecretStore = { secret: read, readSecret: async id => read(id), setSecret: () => {} };
  const providers = AppSettings.AI.makeProviders(AppSettings.AI.make(), keys, routeBuiltInClaude(fetch));
  const router = new ProviderRouter(providers, () => new Date(), { allowedProviders: () => freeAIProviders() });
  let text = "";
  for await (const event of router.respond("Coach the student.", [ChatMessage.make({ role: "user", parts: [{ kind: "text", text: "How do I open?" }] })], [], { execute: async () => ({ content: "", isError: false }) })) {
    if (event.kind === "provider" && event.event.kind === "textDelta") text += event.event.text;
  }
  return text;
}

test("the free AI is the app's Claude, answering through the proxy with no key in the browser", async () => {
  vi.stubEnv("VITE_CLAUDE_PROXY", "/api/claude");
  expect(freeAIProviders()).toEqual(["claude"]);
  const calls: { url: string; key: string | null }[] = [];
  const fetch = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
    calls.push({ url: String(input), key: new Headers(init?.headers).get("x-api-key") });
    return claudeReply();
  });
  expect(await ask(fetch)).toBe("Start with a question.");
  expect(calls).toEqual([{ url: "/api/claude", key: null }]);
});

test("a student's own Claude key goes straight to Anthropic, never through the proxy", async () => {
  vi.stubEnv("VITE_CLAUDE_PROXY", "/api/claude");
  const urls: string[] = [];
  const fetch = vi.fn(async (input: string | URL | Request) => { urls.push(String(input)); return claudeReply(); });
  await ask(fetch, "sk-ant-api03-students-own");
  expect(urls).toEqual(["https://api.anthropic.com/v1/messages"]);
});

test("a build without the proxy has no built-in AI", () => {
  vi.stubEnv("VITE_CLAUDE_PROXY", "");
  expect(freeAIProviders()).toEqual([]);
  expect(builtInKey("claude")).toBeUndefined();
  expect(builtInKey("openRouter")).toBeUndefined();
  expect(builtInClaudeKey).not.toMatch(/^sk-/);
});
