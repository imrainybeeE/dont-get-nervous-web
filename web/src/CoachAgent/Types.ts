// Shared contract: CoachAgent produces these, Storage persists them.
import {
  asArray, asBool, asNumber, asObject, asString, decodeCase, decodeDate, decodeRawValue, DecodingError, encodeCase,
  encodeDate, encodePreciseDate, join, optionalField, preciseNow, requiredField, type JSONObject, type JSONValue,
} from "../Support/JSONCoding.ts";
import { newUUID, parseUUID, type UUID } from "../Support/UUID.ts";

export function decodeUUID(value: JSONValue, path = ""): UUID {
  const id = parseUUID(asString(value, path));
  if (id === undefined) throw new DecodingError(path, "expected UUID");
  return id;
}

/** The cloud AIs the coach can use. There is no on-device model. */
export type ProviderID = "openRouter" | "claude" | "gemini";
export const ProviderID = {
  allCases: ["openRouter", "claude", "gemini"] as const,
  encode: (id: ProviderID): string => id,
  decode: (value: JSONValue, path = ""): ProviderID => decodeRawValue(value, ProviderID.allCases, path),
};

type HistoryProviderID = ProviderID | "onDevice";
const decodeHistoryProvider = (value: JSONValue, path = ""): HistoryProviderID =>
  decodeRawValue(value, [...ProviderID.allCases, "onDevice"], path);

export type ChatRole = "user" | "assistant";
export const ChatRole = {
  encode: (role: ChatRole): string => role,
  decode: (value: JSONValue, path = ""): ChatRole => decodeRawValue(value, ["user", "assistant"], path),
};

export type ChatPart =
  | { kind: "text"; text: string }
  /** Background from the app for the model. Never shown in the chat. */
  | { kind: "context"; text: string }
  /** `argumentsJSON` is the raw JSON object the model produced. */
  | { kind: "toolCall"; id: string; name: string; argumentsJSON: string }
  /** Our answer to a tool call; sent back in a user-role message. */
  | { kind: "toolResult"; callID: string; name: string; content: string; isError: boolean }
  /** Provider-specific content to replay unchanged on the same provider. Other providers skip it. */
  | { kind: "providerData"; provider: HistoryProviderID; json: string };

export const ChatPart = {
  encode(part: ChatPart): JSONObject {
    switch (part.kind) {
      case "text": case "context": return encodeCase(part.kind, { _0: part.text });
      default: {
        const { kind, ...fields } = part;
        return encodeCase(kind, fields);
      }
    }
  },
  decode(value: JSONValue, path = ""): ChatPart {
    // Decoding only counts keys recognized as the enum's cases.
    const [kind, fields, casePath] = decodeCase(value, path, ["text", "context", "toolCall", "toolResult", "providerData"]);
    const read = (key: string) => requiredField(fields, key, asString, casePath);
    switch (kind) {
      case "text": case "context": return { kind, text: read("_0") };
      case "toolCall": return { kind, id: read("id"), name: read("name"), argumentsJSON: read("argumentsJSON") };
      case "toolResult": return {
        kind, callID: read("callID"), name: read("name"), content: read("content"),
        isError: requiredField(fields, "isError", asBool, casePath),
      };
      case "providerData": return { kind, provider: requiredField(fields, "provider", decodeHistoryProvider, casePath), json: read("json") };
      default: throw new DecodingError(path, `unknown case "${kind}"`);
    }
  },
};

export interface ChatMessage {
  id: UUID;
  role: ChatRole;
  parts: ChatPart[];
  /** Which provider wrote an assistant message. */
  provider?: HistoryProviderID;
  createdAt: Date;
  /** Sub-millisecond precision that JS Date cannot round-trip; survives structuredClone but is not a JSON key. */
  createdAtReferenceSeconds?: number | undefined;
}

export const ChatMessage = {
  make({ id = newUUID(), role, parts, provider, createdAt, createdAtReferenceSeconds }: Pick<ChatMessage, "role" | "parts"> & Partial<ChatMessage>): ChatMessage {
    // A coach turn's call and its results are often made in the same millisecond; keep their order.
    const now = createdAt === undefined ? preciseNow() : undefined;
    const seconds = now?.seconds ?? createdAtReferenceSeconds;
    return { id, role, parts, provider, createdAt: now?.date ?? createdAt as Date,
      ...(seconds === undefined ? {} : { createdAtReferenceSeconds: seconds }) };
  },
  /** What was said in the chat, without app context. */
  text: (message: ChatMessage): string => message.parts.map((part) => part.kind === "text" ? part.text : "").join(""),
  /** Everything the model reads as plain text: app context, then the message. */
  modelText: (message: ChatMessage): string => message.parts.map((part) => part.kind === "text" || part.kind === "context" ? part.text : "").join(""),
  encode(message: ChatMessage): JSONObject {
    const result: JSONObject = {
      id: message.id.toUpperCase(), role: message.role, parts: message.parts.map(ChatPart.encode), createdAt: encodePreciseDate(message.createdAt, message.createdAtReferenceSeconds),
    };
    if (message.provider !== undefined) result.provider = message.provider;
    return result;
  },
  decode(value: JSONValue, path = ""): ChatMessage {
    const fields = asObject(value, path);
    const seconds = requiredField(fields, "createdAt", asNumber, path);
    const createdAt = decodeDate(seconds, join(path, "createdAt"));
    return {
      id: requiredField(fields, "id", decodeUUID, path), role: requiredField(fields, "role", ChatRole.decode, path),
      parts: requiredField(fields, "parts", (parts, at) => asArray(parts, at).map((part, index) => ChatPart.decode(part, join(at, index))), path),
      provider: optionalField(fields, "provider", decodeHistoryProvider, path), createdAt,
      ...(encodeDate(createdAt) === seconds ? {} : { createdAtReferenceSeconds: seconds }),
    };
  },
};

export type ScriptEditProposalStatus = "pending" | "accepted" | "rejected";
export const ScriptEditProposalStatus = {
  encode: (status: ScriptEditProposalStatus): string => status,
  decode: (value: JSONValue, path = ""): ScriptEditProposalStatus => decodeRawValue(value, ["pending", "accepted", "rejected"], path),
};

/** A change to the script the agent suggests. Nothing changes until the user accepts it. */
export interface ScriptEditProposal {
  id: UUID;
  scriptID: UUID;
  /** Exact text to replace; must occur in the script body. */
  original: string;
  replacement: string;
  reason: string;
  status: ScriptEditProposalStatus;
}

export const ScriptEditProposal = {
  Status: ScriptEditProposalStatus,
  make({ id = newUUID(), status = "pending", ...fields }: Omit<ScriptEditProposal, "id" | "status"> & Partial<Pick<ScriptEditProposal, "id" | "status">>): ScriptEditProposal {
    return { id, status, ...fields };
  },
  encode(proposal: ScriptEditProposal): JSONObject {
    const { id, scriptID, original, replacement, reason, status } = proposal;
    return { id: id.toUpperCase(), scriptID: scriptID.toUpperCase(), original, replacement, reason, status };
  },
  decode(value: JSONValue, path = ""): ScriptEditProposal {
    const fields = asObject(value, path);
    return {
      id: requiredField(fields, "id", decodeUUID, path), scriptID: requiredField(fields, "scriptID", decodeUUID, path),
      original: requiredField(fields, "original", asString, path), replacement: requiredField(fields, "replacement", asString, path),
      reason: requiredField(fields, "reason", asString, path), status: requiredField(fields, "status", ScriptEditProposalStatus.decode, path),
    };
  },
};

/** API keys; the Storage implementation keeps keys on this device only. IndexedDB is asynchronous, so
 *  `secret` is a snapshot for the screens and `readSecret` is the read the providers make before each request. */
export interface SecretStore {
  secret(provider: ProviderID): string | undefined;
  readSecret(provider: ProviderID): Promise<string | undefined>;
  setSecret(value: string | undefined, provider: ProviderID): void;
}
