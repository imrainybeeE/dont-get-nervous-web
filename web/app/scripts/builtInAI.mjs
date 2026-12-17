// Whether this checkout builds the app with its built-in AI (VITE_CLAUDE_PROXY in app/.env.local). With it, AI that is
// off offers one tap to turn on the free AI; without it, the student is sent to AI settings.
import { readFileSync } from "node:fs";
export function hasBuiltInAI() {
  try { return /^VITE_CLAUDE_PROXY=\S+/m.test(readFileSync(new URL("../.env.local", import.meta.url), "utf8")); }
  catch { return false; }
}

/** The dev server doesn't run the proxy (web/functions/api/claude.ts), so checks stand in for it at this URL pattern. */
export const proxyRoute = "**/api/claude";

/** A streamed Claude reply, as Anthropic sends it. Each block is `{text}` (a string, or an array of pieces sent one by
 *  one) or `{tool, input}`. `done: false` ends the stream before Claude says it stopped. */
export function claudeStream(blocks, { done = true } = {}) {
  const events = blocks.flatMap((block, index) => {
    if (block.tool) {
      const json = JSON.stringify(block.input), cut = Math.floor(json.length / 2);
      return [
        { type: "content_block_start", index, content_block: { type: "tool_use", id: `toolu_${index}`, name: block.tool, input: {} } },
        ...[json.slice(0, cut), json.slice(cut)].map(partial_json => ({ type: "content_block_delta", index, delta: { type: "input_json_delta", partial_json } })),
        { type: "content_block_stop", index },
      ];
    }
    return [
      { type: "content_block_start", index, content_block: { type: "text", text: "" } },
      ...[block.text].flat().map(text => ({ type: "content_block_delta", index, delta: { type: "text_delta", text } })),
      ...done ? [{ type: "content_block_stop", index }] : [],
    ];
  });
  if (done) events.push({ type: "message_delta", delta: { stop_reason: blocks.some(block => block.tool) ? "tool_use" : "end_turn" } }, { type: "message_stop" });
  return { status: 200, headers: { "content-type": "text/event-stream", "access-control-allow-origin": "*" },
    body: events.map(event => `event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`).join("") };
}

/** A streamed Claude reply carrying `text`. */
export const claudeReply = text => claudeStream([{ text }]);

/** An error from Anthropic's API. */
export function claudeError(status, message) {
  const type = { 401: "authentication_error", 429: "rate_limit_error" }[status] ?? "api_error";
  return { status, headers: { "content-type": "application/json", "access-control-allow-origin": "*" }, body: JSON.stringify({ type: "error", error: { type, message } }) };
}

/** Where a student's own Claude key sends requests. */
export const anthropicRoute = "https://api.anthropic.com/**";

/** A stand-in Claude key, the shape Settings accepts. */
export const standInClaudeKey = "sk-ant-api03-stand-in-key-for-checks";
