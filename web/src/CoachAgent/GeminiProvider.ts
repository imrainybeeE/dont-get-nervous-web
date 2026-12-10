import { canonical, fullLowercased } from "../Support/Text.ts";
import type { JSONObject } from "../Support/JSONCoding.ts";
import { CloudTransport, RetryPolicy, makeTurnStream } from "./CloudTransport.ts";
import { array, integer, jsonString, object, string, subscript, tryParse, type JSONValue } from "./JSONValue.ts";
import { badResponse, CredentialRedactor, ProviderError, redactProviderError, type LanguageModelProvider, type ProviderEvent, type ToolSpec } from "./Provider.ts";
import { forEachSSEEvent, type SSEEvent } from "./SSE.ts";
import { ChatMessage, type ChatPart } from "./Types.ts";

export interface GeminiProvider extends LanguageModelProvider {
  readonly id: "gemini";
  readonly model: string;
  readonly thinkingLevel: string;
  requestBody(system: string, steps: JSONValue[], tools: ToolSpec[]): JSONValue;
}

const defaultEndpoint = "https://generativelanguage.googleapis.com/v1beta/interactions";

/** Gemini over the Interactions API, stateless (`store: false`): the full history is sent every turn. */
export const GeminiProvider = {
  defaultEndpoint,
  make({ apiKey, model = "gemini-3.8-flash", thinkingLevel = "low", fetch = globalThis.fetch, endpoint = defaultEndpoint, retry = RetryPolicy.make() }: {
    apiKey: () => string | undefined | Promise<string | undefined>; model?: string; thinkingLevel?: string; fetch?: typeof globalThis.fetch; endpoint?: string | URL; retry?: RetryPolicy;
  }): GeminiProvider {
    const requestBody: GeminiProvider["requestBody"] = (system, steps, tools) => {
      const body: JSONObject = {
        model, system_instruction: system, input: steps, generation_config: { thinking_level: thinkingLevel, thinking_summaries: "none" },
        store: false, stream: true,
      };
      if (tools.length) body.tools = tools.map(({ name, description, inputSchema }) => ({ type: "function", name, description, parameters: inputSchema }));
      return body;
    };
    return {
      id: "gemini", model, thinkingLevel, requestBody,
      async availability() { return (await CloudTransport.readCredential(apiKey)) ? "available" : "missingKey"; },
      credentialForRedaction: () => CloudTransport.readCredential(apiKey),
      respond(system, history, tools, _executor, callerSignal, redactionKeys = [], authorizeRequest) {
        return makeTurnStream<ProviderEvent>(callerSignal, async (continuation, signal) => {
          const key = await CloudTransport.readCredential(apiKey, signal);
          if (!key) throw new ProviderError({ kind: "missingKey" });
          const keys = [key, ...redactionKeys];
          let redactor = new CredentialRedactor(keys);
          try {
            const request = {
              method: "POST", body: CloudTransport.encode(requestBody(redactor.text(system), GeminiProvider.steps(redactor.history(history)), tools)),
              headers: { "x-goog-api-key": key, "content-type": "application/json", accept: "text/event-stream" },
            };
            const result = await CloudTransport.readWithRetry(
              () => CloudTransport.openStream(endpoint, request, fetch, retry, signal, GeminiProvider.classify, authorizeRequest),
              async (bytes, markShown) => {
                const decoder = new GeminiStreamDecoder();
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
            const parts: ChatPart[] = [...result.parts, { kind: "providerData", provider: "gemini", json: jsonString(result.steps) }];
            const tail = redactor.finish();
            if (tail) continuation.yield({ kind: "textDelta", text: tail });
            continuation.yield({ kind: "completed", message: ChatMessage.make({ role: "assistant", parts: redactor.parts(parts), provider: "gemini" }) });
          } catch (error) {
            signal.throwIfAborted();
            throw redactProviderError(error, keys);
          }
        });
      },
    };
  },

  /** Gemini's own steps replay unchanged (thought steps carry signatures the API checks). */
  steps(history: ChatMessage[]): JSONValue[] {
    const steps: JSONValue[] = [];
    for (const message of history) {
      const raw = message.role === "assistant" ? GeminiProvider.rawSteps(message) : undefined;
      if (raw) { steps.push(...raw); continue; }
      const firstStep = steps.length;
      for (const part of message.parts) {
        switch (part.kind) {
          case "text": case "context": {
            if (!part.text) break;
            const type = message.role === "user" ? "user_input" : "model_output";
            const item = { type: "text", text: part.text };
            const last = object(steps.at(-1));
            const content = array(last?.content);
            if (steps.length > firstStep && last?.type === type && content) last.content = [...content, item];
            else steps.push({ type, content: [item] });
            break;
          }
          case "toolCall":
            steps.push({ type: "function_call", id: part.id, name: part.name, arguments: object(tryParse(part.argumentsJSON)) ?? {} });
            break;
          case "toolResult":
            steps.push({ type: "function_result", call_id: part.callID, name: part.name, result: [{ type: "text", text: part.content }], is_error: part.isError });
            break;
          case "providerData": break;
        }
      }
    }
    return steps;
  },

  rawSteps(message: ChatMessage): JSONValue[] | undefined {
    for (const part of message.parts) {
      if (part.kind === "providerData" && part.provider === "gemini") return array(tryParse(part.json));
    }
    return undefined;
  },

  classify(status: number, response: Response, body: string): ProviderError {
    const error = subscript(CloudTransport.jsonBody(body), "error");
    const code = string(subscript(error, "code")) ?? string(subscript(error, "status"));
    return GeminiProvider.classifyCode(status, code, string(subscript(error, "message")) ?? body, CloudTransport.retryAfter(response));
  },

  /** `code` is the Interactions API code, or the older gRPC status such as `RESOURCE_EXHAUSTED`. */
  classifyCode(status: number | undefined, code: string | undefined, message: string, retryAfter?: number): ProviderError {
    const lower = fullLowercased(message);
    switch (code) {
      case "payment_required": case "quota_exceeded": return new ProviderError({ kind: "usageExhausted", message });
      case "rate_limit_exceeded": case "too_many_requests": return new ProviderError({ kind: "rateLimited", retryAfter });
      case "authentication": case "permission_denied": case "PERMISSION_DENIED": case "UNAUTHENTICATED":
        return new ProviderError({ kind: "invalidKey" });
      case "service_unavailable": case "UNAVAILABLE": return new ProviderError({ kind: "overloaded" });
      case "safety": case "recitation": case "prohibited_content": case "spii": case "blocklist": case "content_blocked":
        return new ProviderError({ kind: "refused", message: "Gemini declined to answer that. Try asking in a different way." });
      case "RESOURCE_EXHAUSTED": {
        const perMinute = lower.includes("per minute") || lower.includes("perminute");
        const outOfUsage = ["quota", "billing", "free tier"].some((part) => lower.includes(part));
        return new ProviderError(outOfUsage && !perMinute ? { kind: "usageExhausted", message } : { kind: "rateLimited", retryAfter });
      }
    }
    if (lower.includes("api_key_invalid") || lower.includes("api key not valid")) return new ProviderError({ kind: "invalidKey" });
    switch (status) {
      case 401: case 403: return new ProviderError({ kind: "invalidKey" });
      case 402: return new ProviderError({ kind: "usageExhausted", message });
      case 429: return new ProviderError({ kind: "rateLimited", retryAfter });
      case 503: return new ProviderError({ kind: "overloaded" });
      case undefined: return code === "api_error" ? new ProviderError({ kind: "http", status: 500, message }) : badResponse(message);
      default: return new ProviderError({ kind: "http", status, message });
    }
  },
};

/** Rebuilds the interaction's steps from Interactions API stream events. */
export class GeminiStreamDecoder {
  private steps = new Map<number, JSONObject>();
  private argumentBuffers = new Map<number, string>();
  private invalidArguments = new Map<string, string>();
  private completedSteps: JSONValue[] | undefined;
  private status: string | undefined;
  private completed = false;

  copy(): GeminiStreamDecoder { return Object.assign(new GeminiStreamDecoder(), structuredClone({ ...this })); }

  handle(event: SSEEvent): string[] {
    const json = tryParse(event.data);
    if (json === undefined) throw badResponse("Unreadable stream event.");
    const index = integer(subscript(json, "index")) ?? 0;
    switch (string(subscript(json, "event_type")) ?? event.event) {
      case "step.start": {
        const step = object(subscript(json, "step"));
        if (!step) return [];
        this.steps.set(index, step);
        if (step.type === "model_output") {
          return (array(step.content) ?? []).flatMap((item) => {
            const text = string(subscript(item, "text"));
            return subscript(item, "type") === "text" && text !== undefined ? [text] : [];
          });
        }
        break;
      }
      case "step.delta": {
        const delta = subscript(json, "delta");
        switch (string(subscript(delta, "type"))) {
          case "text": {
            const text = string(subscript(delta, "text")) ?? "";
            this.appendText(text, index);
            return [text];
          }
          case "arguments_delta":
            this.argumentBuffers.set(index, (this.argumentBuffers.get(index) ?? "") + (string(subscript(delta, "arguments")) ?? ""));
            break;
          case "thought_signature": {
            const step = this.steps.get(index);
            const signature = subscript(delta, "signature");
            if (step && signature === undefined) delete step.signature;
            else if (step && signature !== undefined) step.signature = signature;
            break;
          }
          case "thought_summary": {
            const step = this.steps.get(index);
            const content = subscript(delta, "content");
            if (step && content !== undefined) step.summary = [...(array(step.summary) ?? []), content];
            break;
          }
        }
        break;
      }
      case "step.stop": this.finishArguments(index); break;
      case "interaction.status_update": this.status = string(subscript(json, "status")) ?? this.status; break;
      case "interaction.completed": {
        this.completed = true;
        const interaction = subscript(json, "interaction");
        this.status = string(subscript(interaction, "status")) ?? this.status;
        const steps = array(subscript(interaction, "steps"));
        if (steps?.length) this.completedSteps = steps;
        break;
      }
      case "error": {
        const error = subscript(json, "error");
        throw GeminiProvider.classifyCode(undefined, string(subscript(error, "code")), string(subscript(error, "message")) ?? "Unknown error");
      }
    }
    return [];
  }

  finish(): { steps: JSONValue[]; parts: ChatPart[] } {
    if (!this.completed) throw CloudTransport.endedEarly("Gemini's reply ended early.");
    if (this.status === "failed" || this.status === "cancelled") throw badResponse(`Gemini's reply ${this.status}.`);
    for (const index of this.argumentBuffers.keys()) this.finishArguments(index);
    const steps = this.completedSteps ?? [...this.steps].sort(([a], [b]) => a - b).map(([, step]) => step);
    const parts: ChatPart[] = [];
    for (const step of steps) {
      switch (subscript(step, "type")) {
        case "model_output":
          for (const item of array(subscript(step, "content")) ?? []) {
            const text = string(subscript(item, "text"));
            if (subscript(item, "type") === "text" && text) parts.push({ kind: "text", text });
          }
          break;
        case "function_call": {
          const id = string(subscript(step, "id")) ?? "";
          const args = subscript(step, "arguments");
          parts.push({ kind: "toolCall", id, name: string(subscript(step, "name")) ?? "", argumentsJSON: this.invalidArguments.get(canonical(id)) ?? jsonString(args === undefined ? {} : args) });
          break;
        }
      }
    }
    return { steps, parts };
  }

  private appendText(text: string, index: number): void {
    const step = this.steps.get(index) ?? { type: "model_output" };
    const content = array(step.content) ?? [];
    const last = object(content.at(-1));
    if (last?.type === "text") last.text = (string(last.text) ?? "") + text;
    else content.push({ type: "text", text });
    step.content = content;
    this.steps.set(index, step);
  }

  private finishArguments(index: number): void {
    const raw = this.argumentBuffers.get(index);
    if (raw === undefined) return;
    this.argumentBuffers.delete(index);
    const step = this.steps.get(index);
    if (step?.type !== "function_call") return;
    const args = object(tryParse(raw));
    step.arguments = args ?? {};
    if (args === undefined) this.invalidArguments.set(canonical(string(step.id) ?? ""), raw);
  }
}
