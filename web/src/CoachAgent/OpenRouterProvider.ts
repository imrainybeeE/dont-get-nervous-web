import { trimmingWhitespacesAndNewlines } from "../Support/Text.ts";
import type { JSONObject } from "../Support/JSONCoding.ts";
import { CloudTransport, RetryPolicy, makeTurnStream, silentModelTimeout } from "./CloudTransport.ts";
import { array, integer, jsonString, object, string, subscript, tryParse, type JSONValue } from "./JSONValue.ts";
import { badResponse, CredentialRedactor, ProviderError, redactProviderError, type LanguageModelProvider, type ProviderEvent, type ToolSpec } from "./Provider.ts";
import { forEachSSEEvent, type SSEEvent } from "./SSE.ts";
import { ChatMessage, type ChatPart } from "./Types.ts";

export interface OpenRouterProvider extends LanguageModelProvider {
  readonly id: "openRouter";
  readonly model: string;
  usageResets(now: Date): Date;
  /** `from` skips the models before it in the order tried, after earlier ones stayed silent. */
  requestBody(system: string, messages: JSONValue[], tools: ToolSpec[], from?: number): JSONValue;
}

const defaultEndpoint = "https://openrouter.ai/api/v1/chat/completions";
const freeRouter = "openrouter/free";
// The free model that coaches best (fast, uses the tools, keeps to the coach's rules); when it is busy or gone,
// OpenRouter tries the backups in order, ending with its own free router.
const recommended = "nvidia/nemotron-3.5-super-vl:free";
const backups = ["nvidia/nemotron-3-ultra-550b-a55b:free", freeRouter] as const;
const refusal = "The AI declined to answer that. Try asking in a different way.";

function retryHint(error: JSONValue | undefined, response?: Response): number | undefined {
  const headers = object(subscript(subscript(error, "metadata"), "headers"));
  const metadataHeader = (name: string) => string(Object.entries(headers ?? {}).find(([key]) => key.toLowerCase() === name)?.[1]);
  const resetDelay = (raw: string | null | undefined): number | undefined => {
    if (!raw || !/^\d+$/.test(raw)) return undefined;
    const reset = Number(raw);
    return Number.isFinite(reset) ? Math.max(0, (reset - Date.now()) / 1000) : undefined;
  };
  const hints = [
    response && CloudTransport.retryAfter(response),
    CloudTransport.parseRetryAfter(metadataHeader("retry-after")),
    resetDelay(response?.headers.get("x-ratelimit-reset")),
    resetDelay(metadataHeader("x-ratelimit-reset")),
  ].filter((hint) => hint !== undefined);
  return hints.length ? Math.max(...hints) : undefined;
}

function limitSource(error: JSONValue | undefined): string | undefined {
  return string(subscript(subscript(error, "metadata"), "limit_source"));
}

/** OpenRouter's streaming Chat Completions API. Its free router picks a model that supports the request. */
export const OpenRouterProvider = {
  defaultEndpoint, freeRouter, recommended, backups,
  make({ apiKey, model = freeRouter, fallbacks = [], fetch = globalThis.fetch, endpoint = defaultEndpoint, retry = RetryPolicy.make() }: {
    apiKey: () => string | undefined | Promise<string | undefined>; model?: string; fallbacks?: readonly string[];
    fetch?: typeof globalThis.fetch; endpoint?: string | URL; retry?: RetryPolicy;
  }): OpenRouterProvider {
    model ||= freeRouter;
    const models = [model, ...fallbacks.filter((other, index) => other !== model && fallbacks.indexOf(other) === index)];
    const requestBody: OpenRouterProvider["requestBody"] = (system, messages, tools, from = 0) => {
      const tried = models.slice(Math.min(from, models.length - 1));
      const body: JSONObject = {
        // Free models are allowed (the owner's call for this demo app), so no data-retention restriction is sent.
        model: tried[0]!, stream: true, max_tokens: 8000, messages: [{ role: "system", content: system }, ...messages],
      };
      if (tried.length > 1) body.models = tried;
      if (tools.length) body.tools = tools.map(({ name, description, inputSchema }) => ({
        type: "function", function: { name, description, parameters: inputSchema },
      }));
      return body;
    };
    return {
      id: "openRouter", model, requestBody,
      async availability() { return (await CloudTransport.readCredential(apiKey)) ? "available" : "missingKey"; },
      // The free models' daily allowance starts again at midnight UTC.
      usageResets(now) {
        const reset = new Date(now);
        reset.setUTCHours(24, 0, 0, 0);
        return reset;
      },
      credentialForRedaction: () => CloudTransport.readCredential(apiKey),
      respond(system, history, tools, _executor, callerSignal, redactionKeys = [], authorizeRequest) {
        return makeTurnStream<ProviderEvent>(callerSignal, async (continuation, turnSignal) => {
          const key = await CloudTransport.readCredential(apiKey, turnSignal);
          if (!key) throw new ProviderError({ kind: "missingKey" });
          const keys = [key, ...redactionKeys];
          let redactor = new CredentialRedactor(keys);
          try {
            for (let from = 0; ; from++) {
              const silence = new AbortController();
              const signal = AbortSignal.any([turnSignal, silence.signal]);
              const timer = setTimeout(() => silence.abort(new ProviderError({ kind: "timeout" })), silentModelTimeout);
              let heard = false;
              try {
                const body = requestBody(redactor.text(system), OpenRouterProvider.messages(redactor.history(history)), tools, from);
                const request = {
                  method: "POST", body: CloudTransport.encode(body),
                  headers: { authorization: `Bearer ${key}`, "content-type": "application/json", accept: "text/event-stream" },
                };
                const parts = await CloudTransport.readWithRetry(
                  () => CloudTransport.openStream(endpoint, request, fetch, retry, signal, OpenRouterProvider.classify, authorizeRequest),
                  async (bytes, markShown) => {
                    const decoder = new OpenRouterStreamDecoder();
                    const attemptRedactor = redactor.copy();
                    await forEachSSEEvent(bytes, (event) => {
                      const pieces = decoder.handle(event);
                      if (decoder.hasContent) { heard = true; clearTimeout(timer); }
                      for (const text of pieces) {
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
                const tail = redactor.finish();
                if (tail) continuation.yield({ kind: "textDelta", text: tail });
                continuation.yield({ kind: "completed", message: ChatMessage.make({ role: "assistant", parts: redactor.parts(parts), provider: "openRouter" }) });
                return;
              } catch (error) {
                // Hanging before the headers, or pings that stop, is the same silence as pings with no answer. A free
                // model that is rate-limited or overloaded before saying anything is passed over the same way.
                const silent = silence.signal.aborted || (!heard && error instanceof ProviderError && error.reason.kind === "timeout");
                const busy = !heard && error instanceof ProviderError && (error.reason.kind === "rateLimited" || error.reason.kind === "overloaded");
                if (turnSignal.aborted || !(silent || busy)) throw error;
                if (from + 1 >= models.length) throw silent ? new ProviderError({ kind: "timeout" }) : error;
                continuation.yield({ kind: "modelChanged", model: models[from + 1]! });
              } finally {
                clearTimeout(timer);
              }
            }
          } catch (error) {
            turnSignal.throwIfAborted();
            throw redactProviderError(error, keys);
          }
        });
      },
    };
  },

  /** Tool results follow the assistant message that asked for them. */
  messages(history: ChatMessage[]): JSONValue[] {
    const result: JSONValue[] = [];
    const toolMessage = ({ callID, content, isError }: Extract<ChatPart, { kind: "toolResult" }>): JSONValue =>
      ({ role: "tool", tool_call_id: callID, content: isError ? `Error: ${content}` : content });
    for (const message of history) {
      let text = "";
      if (message.role === "user") {
        for (const part of message.parts) {
          if (part.kind === "text" || part.kind === "context") text += part.text;
          else if (part.kind === "toolResult") result.push(toolMessage(part));
        }
        if (text) result.push({ role: "user", content: text });
      } else {
        let calls: JSONValue[] = [];
        let reasoning: JSONValue[] | undefined;
        const flush = () => {
          if (!text && !calls.length) return;
          const turn: JSONObject = { role: "assistant", content: text || null };
          if (calls.length) turn.tool_calls = calls;
          if (reasoning?.length) turn.reasoning_details = reasoning;
          result.push(turn);
          text = "";
          calls = [];
          reasoning = undefined;
        };
        for (const part of message.parts) {
          if (part.kind === "text") text += part.text;
          else if (part.kind === "toolCall") {
            const args = object(tryParse(part.argumentsJSON)) === undefined ? "{}" : part.argumentsJSON;
            calls.push({ id: part.id, type: "function", function: { name: part.name, arguments: args } });
          } else if (part.kind === "providerData" && part.provider === "openRouter" && message.provider === "openRouter") {
            reasoning = array(tryParse(part.json));
          } else if (part.kind === "toolResult") {
            flush();
            result.push(toolMessage(part));
          }
        }
        flush();
      }
    }
    return result;
  },

  classify(status: number, response: Response, body: string): ProviderError {
    const error = subscript(CloudTransport.jsonBody(body), "error");
    return OpenRouterProvider.classifyCode(status, string(subscript(error, "message")) ?? body, retryHint(error, response), limitSource(error));
  },

  /** The free daily cap answers 429 with "free-models-per-day"; the per-minute cap is worth retrying. */
  classifyCode(code: number, message: string, retryAfter?: number, source?: string): ProviderError {
    const hint = retryAfter === undefined ? {} : { retryAfter };
    switch (code) {
      case 401: return new ProviderError({ kind: "invalidKey" });
      case 402: return new ProviderError(source === "openrouter_in_flight_budget" ? { kind: "rateLimited", retryAfter } : { kind: "usageExhausted", message });
      case 403: return new ProviderError({ kind: "refused", message: refusal });
      case 404:
        if (/no (eligible )?(endpoints?|providers?)|zero.data.retention|data policy/i.test(message)) {
          return new ProviderError({ kind: "noPrivateEndpoint" });
        }
        return new ProviderError({ kind: "http", status: code, message, ...hint });
      case 429: return new ProviderError(message.includes("per-day") ? { kind: "usageExhausted", message } : { kind: "rateLimited", retryAfter });
      case 408: case 502: case 503: return new ProviderError({ kind: "overloaded", ...hint });
      default: return new ProviderError({ kind: "http", status: code, message, ...hint });
    }
  },
};

/** Turns stream chunks into text deltas and tool calls assembled from their argument fragments. */
export class OpenRouterStreamDecoder {
  private text = "";
  private reasoning: JSONObject[] = [];
  private calls = new Map<number, { id: string; name: string; arguments: string }>();
  private finishReason: string | undefined;
  private sawDone = false;

  copy(): OpenRouterStreamDecoder {
    return Object.assign(new OpenRouterStreamDecoder(), this, { calls: structuredClone(this.calls), reasoning: structuredClone(this.reasoning) });
  }

  /** Text or a tool call has arrived, so the model is answering. */
  get hasContent(): boolean { return this.text !== "" || this.calls.size > 0; }

  handle(event: SSEEvent): string[] {
    if (event.data === "[DONE]") { this.sawDone = true; return []; }
    const json = tryParse(event.data);
    if (json === undefined) throw badResponse("Unreadable stream event.");
    // A failure after the stream starts arrives as a chunk with an `error` object.
    const error = subscript(json, "error");
    if (error !== undefined && error !== null) {
      throw OpenRouterProvider.classifyCode(integer(subscript(error, "code")) ?? 500, string(subscript(error, "message")) ?? "Unknown error", retryHint(error), limitSource(error));
    }
    const choice = array(subscript(json, "choices"))?.[0];
    if (choice === undefined) return [];
    const delta = subscript(choice, "delta");
    const piece = string(subscript(delta, "content"));
    for (const detail of array(subscript(delta, "reasoning_details")) ?? []) {
      const fragment = object(detail);
      if (fragment) this.appendReasoning(fragment);
    }
    if (piece) this.text += piece;
    for (const call of array(subscript(delta, "tool_calls")) ?? []) {
      const index = integer(subscript(call, "index")) ?? 0;
      const entry = this.calls.get(index) ?? { id: "", name: "", arguments: "" };
      const id = string(subscript(call, "id"));
      const fn = subscript(call, "function");
      const name = string(subscript(fn, "name"));
      if (id) entry.id = id;
      if (name !== undefined && !entry.name) entry.name = name;
      entry.arguments += string(subscript(fn, "arguments")) ?? "";
      this.calls.set(index, entry);
    }
    this.finishReason = string(subscript(choice, "finish_reason")) ?? this.finishReason;
    if (this.finishReason === "error") throw badResponse("The AI's reply failed before finishing.");
    return piece ? [piece] : [];
  }

  finish(): ChatPart[] {
    if (this.finishReason === undefined && !this.sawDone) throw CloudTransport.endedEarly("The AI's reply ended early.");
    if (this.finishReason === "content_filter") throw new ProviderError({ kind: "refused", message: refusal });
    const parts: ChatPart[] = this.text ? [{ kind: "text", text: this.text }] : [];
    for (const [index, call] of [...this.calls].sort(([a], [b]) => a - b)) {
      if (!call.name) continue;
      const argumentsJSON = trimmingWhitespacesAndNewlines(call.arguments) ? call.arguments : "{}";
      // Don't spend a request running a tool call that was cut off by the length limit.
      if (this.finishReason === "length" && object(tryParse(argumentsJSON)) === undefined) {
        throw badResponse("The AI ran out of room before finishing. Try again.");
      }
      parts.push({ kind: "toolCall", id: call.id || `call_${index}`, name: call.name, argumentsJSON });
    }
    if (!parts.length) throw badResponse(this.finishReason === "length" ? "The AI ran out of room before answering." : "The AI sent an empty reply.");
    if (this.reasoning.length) parts.push({ kind: "providerData", provider: "openRouter", json: jsonString(this.reasoning) });
    return parts;
  }

  private appendReasoning(fragment: JSONObject): void {
    const index = integer(fragment.index);
    const id = string(fragment.id);
    const previous = this.reasoning.find((detail) => {
      if (detail.type !== fragment.type) return false;
      const previousID = string(detail.id);
      if (id !== undefined && previousID !== undefined && id !== previousID) return false;
      return index !== undefined ? detail.index === index : id !== undefined && previousID === id;
    });
    if (!previous) {
      this.reasoning.push({ ...fragment });
      return;
    }
    for (const [field, value] of Object.entries(fragment)) {
      if (value === null && previous[field] !== undefined) continue;
      const prefix = string(previous[field]);
      if (prefix !== undefined && typeof value === "string" && ["text", "summary", "data"].includes(field)) {
        previous[field] = prefix + value;
      } else {
        previous[field] = value;
      }
    }
  }
}
