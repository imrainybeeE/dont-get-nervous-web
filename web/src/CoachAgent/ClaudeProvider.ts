import { trimmingWhitespacesAndNewlines } from "../Support/Text.ts";
import type { JSONObject } from "../Support/JSONCoding.ts";
import { CloudTransport, RetryPolicy, makeTurnStream } from "./CloudTransport.ts";
import { array, integer, jsonString, object, string, subscript, tryParse, type JSONValue } from "./JSONValue.ts";
import { badResponse, CredentialRedactor, ProviderError, redactProviderError, type LanguageModelProvider, type ProviderEvent, type ToolSpec } from "./Provider.ts";
import { forEachSSEEvent, type SSEEvent } from "./SSE.ts";
import { ChatMessage, type ChatPart } from "./Types.ts";

export interface ClaudeProvider extends LanguageModelProvider {
  readonly id: "claude";
  readonly model: string;
  readonly effort: string;
  requestBody(system: string, messages: JSONValue[], tools: ToolSpec[]): JSONValue;
}

const defaultEndpoint = "https://api.anthropic.com/v1/messages";
const apiVersion = "2026-10-21";
const spendLimit = (error: JSONValue | undefined) => string(subscript(subscript(error, "details"), "error_code")) === "enforced_spend_limit_reached";

/** Claude over the Messages API with streaming. */
export const ClaudeProvider = {
  defaultEndpoint, apiVersion,
  make({ apiKey, model = "claude-haiku-5-5", effort = "low", fetch = globalThis.fetch, endpoint = defaultEndpoint, retry = RetryPolicy.make() }: {
    apiKey: () => string | undefined | Promise<string | undefined>; model?: string; effort?: string; fetch?: typeof globalThis.fetch; endpoint?: string | URL; retry?: RetryPolicy;
  }): ClaudeProvider {
    const requestBody: ClaudeProvider["requestBody"] = (system, messages, tools) => {
      const body: JSONObject = {
        model, max_tokens: 16000, stream: true, system, messages, output_config: { effort }, cache_control: { type: "ephemeral" },
      };
      if (tools.length) body.tools = tools.map(({ name, description, inputSchema }) => ({
        name, description, input_schema: inputSchema, eager_input_streaming: true,
      }));
      return body;
    };
    return {
      id: "claude", model, effort, requestBody,
      async availability() { return (await CloudTransport.readCredential(apiKey)) ? "available" : "missingKey"; },
      credentialForRedaction: () => CloudTransport.readCredential(apiKey),
      respond(system, history, tools, _executor, callerSignal, redactionKeys = [], authorizeRequest) {
        return makeTurnStream<ProviderEvent>(callerSignal, async (continuation, signal) => {
          const key = await CloudTransport.readCredential(apiKey, signal);
          if (!key) throw new ProviderError({ kind: "missingKey" });
          const keys = [key, ...redactionKeys];
          let redactor = new CredentialRedactor(keys);
          try {
            const messages = ClaudeProvider.messages(redactor.history(history));
            const content: JSONValue[] = [];
            const parts: ChatPart[] = [];
            for (let round = 0; round < 4; round++) {
              const turn = content.length ? [...messages, { role: "assistant", content }] : messages;
              const request = {
                method: "POST", body: CloudTransport.encode(requestBody(redactor.text(system), turn, tools)),
                headers: {
                  "x-api-key": key, "anthropic-version": apiVersion, "content-type": "application/json", accept: "text/event-stream",
                  // Anthropic requires this opt-in for direct browser requests.
                  "anthropic-dangerous-direct-browser-access": "true",
                },
              };
              const result = await CloudTransport.readWithRetry(
                () => CloudTransport.openStream(endpoint, request, fetch, retry, signal, ClaudeProvider.classify, authorizeRequest),
                async (bytes, markShown) => {
                  const decoder = new ClaudeStreamDecoder();
                  const attemptRedactor = redactor.copy();
                  await forEachSSEEvent(bytes, (event) => {
                    for (const text of decoder.handle(event)) {
                      if (!text) continue;
                      const safe = attemptRedactor.push(text);
                      if (safe) {
                        markShown();
                        continuation.yield({ kind: "textDelta", text: safe });
                      }
                    }
                  }, signal);
                  const decoded = decoder.finish();
                  redactor = attemptRedactor;
                  return decoded;
                }, retry, signal,
              );
              content.push(...result.content);
              parts.push(...result.parts);
              if (result.stopReason === "pause_turn") {
                // A paused turn must replay raw signed blocks. Never resend contaminated blocks.
                const pending = [...parts, { kind: "providerData", provider: "claude", json: jsonString(content) }] satisfies ChatPart[];
                if (JSON.stringify(redactor.parts(pending)) !== JSON.stringify(pending)) {
                  throw badResponse("Claude returned unsafe continuation data. Try again.");
                }
                continue;
              }
              if (result.stopReason === "refusal") {
                throw new ProviderError({ kind: "refused", message: result.refusalExplanation ?? "Claude declined to answer that. Try asking in a different way." });
              }
              parts.push({ kind: "providerData", provider: "claude", json: jsonString(content) });
              const tail = redactor.finish();
              if (tail) continuation.yield({ kind: "textDelta", text: tail });
              continuation.yield({ kind: "completed", message: ChatMessage.make({ role: "assistant", parts: redactor.parts(parts), provider: "claude" }) });
              return;
            }
            throw badResponse("Claude paused too many times.");
          } catch (error) {
            signal.throwIfAborted();
            throw redactProviderError(error, keys);
          }
        });
      },
    };
  },

  /** Claude's own messages replay raw content unchanged; messages from other providers are rebuilt. */
  messages(history: ChatMessage[]): JSONValue[] {
    const turns: { role: string; content: JSONValue[] }[] = [];
    function add(role: string, block: JSONValue) {
      const last = turns.at(-1);
      if (last?.role === role) last.content.push(block);
      else turns.push({ role, content: [block] });
    }
    for (const message of history) {
      const raw = message.role === "assistant" ? ClaudeProvider.rawContent(message) : undefined;
      if (raw) { raw.forEach((block) => add("assistant", block)); continue; }
      for (const part of message.parts) {
        switch (part.kind) {
          case "text": case "context":
            if (part.text) add(message.role, { type: "text", text: part.text });
            break;
          case "toolCall":
            add("assistant", { type: "tool_use", id: ClaudeProvider.safeID(part.id), name: part.name, input: object(tryParse(part.argumentsJSON)) ?? {} });
            break;
          case "toolResult":
            add("user", { type: "tool_result", tool_use_id: ClaudeProvider.safeID(part.callID), content: part.content, is_error: part.isError });
            break;
          case "providerData": break;
        }
      }
    }
    return turns;
  },

  rawContent(message: ChatMessage): JSONValue[] | undefined {
    for (const part of message.parts) {
      if (part.kind === "providerData" && part.provider === "claude") return array(tryParse(part.json));
    }
    return undefined;
  },

  /** Claude tool IDs must match `^[a-zA-Z0-9_-]+$`; IDs from other providers may not. */
  safeID(id: string): string { return id.replace(/[^a-zA-Z0-9_-]/gu, "_") || "call"; },

  classify(status: number, response: Response, body: string): ProviderError {
    const error = subscript(CloudTransport.jsonBody(body), "error");
    const message = string(subscript(error, "message")) ?? body;
    switch (status) {
      case 401: return new ProviderError({ kind: "invalidKey" });
      case 402: return new ProviderError({ kind: "usageExhausted", message });
      case 429: return new ProviderError(spendLimit(error) ? { kind: "usageExhausted", message } : { kind: "rateLimited", retryAfter: CloudTransport.retryAfter(response) });
      case 529: return new ProviderError({ kind: "overloaded" });
      default: return new ProviderError(string(subscript(error, "type")) === "billing_error" ? { kind: "usageExhausted", message } : { kind: "http", status, message });
    }
  },

  classifyStreamError(error: JSONValue | undefined): ProviderError {
    const message = string(subscript(error, "message")) ?? "Unknown error";
    switch (string(subscript(error, "type"))) {
      case "overloaded_error": return new ProviderError({ kind: "overloaded" });
      case "rate_limit_error": return new ProviderError(spendLimit(error) ? { kind: "usageExhausted", message } : { kind: "rateLimited" });
      case "billing_error": return new ProviderError({ kind: "usageExhausted", message });
      case "authentication_error": return new ProviderError({ kind: "invalidKey" });
      case "api_error": return new ProviderError({ kind: "http", status: 500, message });
      default: return badResponse(message);
    }
  },
};

/** Tool input arrives as raw JSON fragments. It is parsed strictly and kept raw when invalid. */
export class ClaudeStreamDecoder {
  private blocks = new Map<number, JSONObject>();
  private inputBuffers = new Map<number, string>();
  private invalidInputs = new Map<number, string>();
  private stopReason: string | undefined;
  private stopDetails: JSONValue | undefined;

  copy(): ClaudeStreamDecoder { return Object.assign(new ClaudeStreamDecoder(), structuredClone({ ...this })); }

  handle(event: SSEEvent): string[] {
    const json = tryParse(event.data);
    if (json === undefined) throw badResponse("Unreadable stream event.");
    const index = integer(subscript(json, "index")) ?? 0;
    switch (string(subscript(json, "type"))) {
      case "content_block_start": {
        const block = object(subscript(json, "content_block"));
        if (!block) return [];
        this.blocks.set(index, block);
        if (block.type === "tool_use") this.inputBuffers.set(index, "");
        const text = string(block.text);
        if (block.type === "text" && text) return [text];
        break;
      }
      case "content_block_delta": {
        const delta = subscript(json, "delta");
        switch (string(subscript(delta, "type"))) {
          case "text_delta": {
            const text = string(subscript(delta, "text")) ?? "";
            this.append(text, "text", index);
            return [text];
          }
          case "input_json_delta":
            this.inputBuffers.set(index, (this.inputBuffers.get(index) ?? "") + (string(subscript(delta, "partial_json")) ?? ""));
            break;
          case "thinking_delta": this.append(string(subscript(delta, "thinking")) ?? "", "thinking", index); break;
          case "signature_delta": {
            const block = this.blocks.get(index);
            const signature = subscript(delta, "signature");
            if (block && signature === undefined) delete block.signature;
            else if (block && signature !== undefined) block.signature = signature;
            break;
          }
        }
        break;
      }
      case "content_block_stop": this.finishToolInput(index); break;
      case "message_delta": {
        const delta = subscript(json, "delta");
        this.stopReason = string(subscript(delta, "stop_reason")) ?? this.stopReason;
        const deltaDetails = subscript(delta, "stop_details");
        const details = subscript(json, "stop_details");
        if (deltaDetails !== undefined) this.stopDetails = deltaDetails;
        else if (details !== undefined) this.stopDetails = details;
        break;
      }
      case "error": throw ClaudeProvider.classifyStreamError(subscript(json, "error"));
    }
    return [];
  }

  finish(): { content: JSONValue[]; parts: ChatPart[]; stopReason: string; refusalExplanation?: string } {
    if (this.stopReason === undefined) throw CloudTransport.endedEarly("Claude's reply ended early.");
    for (const index of this.inputBuffers.keys()) this.finishToolInput(index);
    const content: JSONValue[] = [];
    const parts: ChatPart[] = [];
    for (const [index, block] of [...this.blocks].sort(([a], [b]) => a - b)) {
      content.push(block);
      const text = string(block.text);
      if (block.type === "text" && text) parts.push({ kind: "text", text });
      else if (block.type === "tool_use") parts.push({
        kind: "toolCall", id: string(block.id) ?? "", name: string(block.name) ?? "",
        argumentsJSON: this.invalidInputs.get(index) ?? jsonString(block.input === undefined ? {} : block.input),
      });
    }
    return { content, parts, stopReason: this.stopReason, refusalExplanation: string(subscript(this.stopDetails, "explanation")) };
  }

  private append(text: string, field: string, index: number): void {
    const block = this.blocks.get(index);
    if (block) block[field] = (string(block[field]) ?? "") + text;
  }

  private finishToolInput(index: number): void {
    const raw = this.inputBuffers.get(index);
    if (raw === undefined) return;
    this.inputBuffers.delete(index);
    const input = object(tryParse(trimmingWhitespacesAndNewlines(raw) ? raw : "{}"));
    const block = this.blocks.get(index);
    if (block) block.input = input ?? {};
    if (input === undefined) this.invalidInputs.set(index, raw);
  }
}
