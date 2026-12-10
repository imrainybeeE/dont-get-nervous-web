import type { AsyncStream } from "../Support/AsyncStream.ts";
import type { JSONValue } from "../Support/JSONCoding.ts";
import { jsonString, tryParse } from "./JSONValue.ts";
import type { ChatMessage, ChatPart, ProviderID } from "./Types.ts";

/** A tool the model may call. `inputSchema` is a JSON Schema object. */
export interface ToolSpec {
  name: string;
  description: string;
  inputSchema: JSONValue;
}

export const ToolSpec = {
  make: (spec: ToolSpec): ToolSpec => ({ ...spec }),
};

/** Errors come back as `isError: true` content the model can read, never as thrown errors. */
export interface ToolExecutor {
  execute(name: string, argumentsJSON: string): Promise<{ content: string; isError: boolean }>;
}

export type ProviderAvailability = "available" | "missingKey" | "offline";
export type ProviderEvent =
  | { kind: "textDelta"; text: string }
  /** The whole assistant message: text, tool calls and provider data. */
  | { kind: "completed"; message: ChatMessage }
  /** The provider gave up on a silent model and asked its next one. Nothing from the silent one was shown. */
  | { kind: "modelChanged"; model: string };

export interface LanguageModelProvider {
  readonly id: ProviderID;
  availability(): Promise<ProviderAvailability>;
  respond(system: string, history: ChatMessage[], tools: ToolSpec[], executor: ToolExecutor, signal?: AbortSignal, redactionKeys?: readonly string[], authorizeRequest?: () => void): AsyncStream<ProviderEvent>;
  /** Device-only key lookup for cross-provider response redaction. Never sent to another provider. */
  credentialForRedaction?(): string | undefined | Promise<string | undefined>;
  /** When usage that ran out is available again; otherwise the router waits a day. */
  usageResets?(now: Date): Date | undefined;
}

export type ProviderErrorReason =
  | { kind: "missingKey" | "invalidKey" | "noneEnabled" | "offline" | "connectionLost" | "noPrivateEndpoint" | "providerNotAllowed" }
  | { kind: "usageExhausted" | "refused" | "badResponse"; message: string }
  | { kind: "rateLimited"; retryAfter?: number }
  | { kind: "overloaded"; retryAfter?: number }
  | { kind: "tryAgainLater"; retryAfter: number }
  | { kind: "timeout" }
  | { kind: "http"; status: number; message: string; retryAfter?: number };

export class ProviderError extends Error {
  readonly reason: ProviderErrorReason;

  constructor(reason: ProviderErrorReason) {
    super(ProviderError.describe(reason));
    this.name = "ProviderError";
    this.reason = reason;
  }

  private static describe(reason: ProviderErrorReason): string {
    switch (reason.kind) {
      case "missingKey": return "Add an API key in Settings to use the AI coach.";
      case "invalidKey": return "The API key was not accepted. Check it in Settings.";
      case "usageExhausted": return `The AI usage for this key has run out. ${reason.message}`;
      case "rateLimited": return "The AI coach is busy. Try again in a minute.";
      case "timeout": return "The AI took too long to answer. Try again.";
      case "tryAgainLater": return "The AI is busy. Try again later.";
      case "overloaded": return "The AI service is overloaded. Try again shortly.";
      case "refused": return reason.message;
      case "noneEnabled": return "Turn on an AI in Settings to use the AI coach.";
      case "providerNotAllowed": return "This AI is no longer allowed on this device. Check Settings before trying again.";
      case "noPrivateEndpoint": return "OpenRouter has no eligible private endpoint for this request. Try again later or choose another AI in Settings.";
      case "offline": return "You're offline. The AI coach needs an internet connection.";
      case "connectionLost": return "The connection dropped. Check your internet and try again.";
      case "badResponse": return `The AI coach sent something unexpected: ${reason.message}`;
      case "http": return `The AI service returned an error (${reason.status}): ${reason.message}`;
    }
  }
}

export function redactProviderError(error: unknown, keys: readonly string[]): unknown {
  const redactor = new CredentialRedactor(keys);
  if (error instanceof ProviderError && "message" in error.reason) {
    const message = redactor.text(error.reason.message);
    if (message !== error.reason.message) return new ProviderError({ ...error.reason, message });
  }
  // Untrusted exceptions can hide credentials in causes, custom properties or stacks.
  // Cancellation is handled at the caller using its own signal.
  return error instanceof ProviderError ? error : badResponse("The AI service request failed.");
}

/** Holds back only a suffix that could become a credential in the next delta. */
export class CredentialRedactor {
  private readonly keys: string[];
  private pending = "";

  constructor(keys: readonly string[]) {
    this.keys = [...new Set(keys.filter(Boolean))].sort((a, b) => b.length - a.length);
  }

  push(delta: string): string {
    this.pending += delta;
    return this.drain(false);
  }

  finish(): string { return this.drain(true); }

  /** Failed, still-invisible attempts cannot contribute a pending suffix to a retry. */
  copy(): CredentialRedactor {
    const copy = new CredentialRedactor(this.keys);
    copy.pending = this.pending;
    return copy;
  }

  private drain(final: boolean): string {
    let output = "";
    while (this.pending) {
      const matches = this.keys.map(key => this.match(key));
      if (!final && matches.some(match => match === -1)) break;
      const match = matches.find(length => length > 0);
      if (match) {
        output += "[redacted]";
        this.pending = this.pending.slice(match);
      } else {
        output += this.pending[0];
        this.pending = this.pending.slice(1);
      }
    }
    return output;
  }

  /** Match literal or JSON-escaped UTF-16 units, including escapes split across deltas.
   *  Positive = consumed raw units; -1 = possible prefix; 0 = no match. */
  private match(key: string): number {
    let offset = 0;
    for (let i = 0; i < key.length; i++) {
      if (offset === this.pending.length) return -1;
      const expected = key.charAt(i);
      if (this.pending[offset] === expected) { offset++; continue; }
      if (this.pending[offset] !== "\\") return 0;
      const escaped = JSON.stringify(expected).slice(1, -1);
      const unicode = "\\u" + key.charCodeAt(i).toString(16).padStart(4, "0");
      const forms = escaped.startsWith("\\") ? [escaped, unicode] : expected === "/" ? ["\\/", unicode] : [unicode];
      let prefix = false;
      let consumed = 0;
      for (const form of forms) {
        const raw = this.pending.slice(offset, offset + form.length);
        // JSON's u is lowercase; only the hexadecimal digits are case insensitive.
        const candidate = form.startsWith("\\u") ? raw.slice(0, 2) + raw.slice(2).toLowerCase() : raw;
        if (form === candidate) { consumed = form.length; break; }
        if (form.startsWith(candidate)) prefix = true;
      }
      if (!consumed) return prefix ? -1 : 0;
      offset += consumed;
    }
    return offset;
  }

  text(value: string): string {
    const stream = new CredentialRedactor(this.keys);
    return stream.push(value) + stream.finish();
  }

  private value(value: JSONValue): JSONValue {
    if (typeof value === "string") return this.text(value);
    if (Array.isArray(value)) return value.map(item => this.value(item));
    if (value !== null && typeof value === "object") {
      return Object.fromEntries(Object.entries(value).map(([key, item]) => [this.text(key), this.value(item)]));
    }
    return value;
  }

  /** Decode JSON first so escaped credentials in arguments or metadata cannot evade redaction. */
  json(raw: string): string {
    const parsed = tryParse(raw);
    if (parsed === undefined) return this.text(raw);
    const sanitized = this.value(parsed);
    const encoded = jsonString(sanitized);
    // Parsing can discard an earlier duplicate field. Even if the surviving
    // parsed value is clean, never keep a raw argument containing the key.
    return encoded === jsonString(parsed) && this.text(raw) === raw ? raw : encoded;
  }

  /** Old histories can contain echoes saved before the privacy fix. Clean them before replay. */
  history(history: ChatMessage[]): ChatMessage[] {
    return history.map(message => ({ ...message, parts: this.parts(message.parts) }));
  }

  parts(parts: ChatPart[]): ChatPart[] {
    const joined = parts.flatMap(part => part.kind === "text" || part.kind === "context" ? [part.text] : []).join("");
    // The judge reads a JSON object even inside a code fence. Redact decoded values as
    // well as literal text, otherwise an escaped key can reappear when the judge parses it.
    const start = joined.indexOf("{");
    const end = joined.lastIndexOf("}");
    const raw = start >= 0 && end > start ? joined.slice(start, end + 1) : undefined;
    const clean = raw === undefined ? undefined : this.json(raw);
    const cleanedText = raw !== undefined && clean !== raw
      ? this.text(joined.slice(0, start)) + clean + this.text(joined.slice(end + 1))
      : this.text(joined);
    const textChanged = joined !== cleanedText;
    const stream = new CredentialRedactor(this.keys);
    let lastText: Extract<ChatPart, { kind: "text" | "context" }> | undefined;
    const sanitized = parts.map((part): ChatPart => {
      switch (part.kind) {
        case "text": case "context":
          if (!textChanged) return part;
          lastText = { ...part, text: stream.push(part.text) };
          return lastText;
        case "toolCall": return { ...part, id: this.text(part.id), name: this.text(part.name), argumentsJSON: this.json(part.argumentsJSON) };
        case "toolResult": return { ...part, callID: this.text(part.callID), name: this.text(part.name), content: this.text(part.content) };
        case "providerData": return part;
      }
    });
    if (lastText) {
      lastText.text += stream.finish();
      // JSON can change when decoded escapes are redacted. Retain the text at its
      // original first part instead of leaving a secret split across multiple parts.
      if (raw !== undefined && clean !== raw) {
        let first = true;
        for (const part of sanitized) {
          if (part.kind !== "text" && part.kind !== "context") continue;
          part.text = first ? cleanedText : "";
          first = false;
        }
      }
    }
    // Raw provider data can include signed content and duplicated tool arguments.
    // If any visible content or raw metadata needs redaction, rebuild from clean parts on replay.
    const changed = sanitized.some((part, index) => JSON.stringify(part) !== JSON.stringify(parts[index]));
    return sanitized.filter(part => part.kind !== "providerData" || (!changed && this.json(part.json) === part.json));
  }
}

export const badResponse = (message: string): ProviderError => new ProviderError({ kind: "badResponse", message });

export function displayName(id: ProviderID): string {
  switch (id) {
    case "openRouter": return "OpenRouter";
    case "claude": return "Claude";
    case "gemini": return "Gemini";
  }
}
