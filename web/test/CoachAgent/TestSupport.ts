import { ScriptDocument } from "../../src/ScriptModel/index.ts";
import { makeThrowingStream } from "../../src/Support/AsyncStream.ts";
import {
  ChatMessage, CoachTools, InMemoryCoachToolbox, JSONValue, RetryPolicy, TakeSummary,
  type AgentEvent, type ChatPart, type CoachContext, type LanguageModelProvider, type ProviderAvailability,
  type ProviderEvent, type ProviderID, type ToolExecutor, type ToolSpec,
} from "../../src/CoachAgent/index.ts";

export interface StubResponse {
  status?: number;
  headers?: HeadersInit;
  body?: string;
  failure?: Error;
}

export const StubResponse = {
  sse: (body: string): StubResponse => ({ status: 200, headers: { "content-type": "text/event-stream" }, body }),
};

export function byteStream(body: string, chunkSize: number): ReadableStream<Uint8Array> {
  const bytes = new TextEncoder().encode(body);
  let offset = 0;
  return new ReadableStream({
    pull(controller) {
      if (offset >= bytes.length) { controller.close(); return; }
      controller.enqueue(bytes.subarray(offset, offset + chunkSize));
      offset += chunkSize;
    },
  });
}

/** Serves queued responses without touching the network, and records every request. */
export class Stub {
  readonly endpoint = `https://stub-${crypto.randomUUID()}.test/v1/endpoint`;
  readonly requests: Request[] = [];
  private readonly responses: StubResponse[];

  constructor(responses: StubResponse[]) { this.responses = [...responses]; }

  readonly fetch: typeof fetch = async (input, init) => {
    const request = new Request(input, init);
    this.requests.push(request);
    const { status = 200, headers, body = "", failure } = this.responses.shift() ?? { status: 500, body: "no stub left" };
    if (failure) throw failure;
    return new Response(byteStream(body, 19), { status, headers });
  };

  async bodies(): Promise<JSONValue[]> {
    return Promise.all(this.requests.map(async (request) => JSONValue.parse(await request.clone().text())));
  }
}

export class SleepRecorder {
  readonly recorded: number[] = [];
  readonly policy = RetryPolicy.make({ sleep: async (seconds) => { this.recorded.push(seconds); } });
}

export const noSleep = RetryPolicy.make({ sleep: async () => {} });
export const stubKey = () => "key";
export const sse = (events: readonly (readonly [string, string])[]): string => events.map(([event, data]) => `event: ${event}\ndata: ${data}\n\n`).join("");

export async function collect<T>(stream: AsyncIterable<T>): Promise<{ events: T[]; error?: unknown }> {
  const events: T[] = [];
  try {
    for await (const event of stream) events.push(event);
    return { events };
  } catch (error) { return { events, error }; }
}

export const texts = (events: ProviderEvent[]) => events.flatMap((event) => event.kind === "textDelta" ? [event.text] : []);
export const message = (events: ProviderEvent[]) => events.flatMap((event) => event.kind === "completed" ? [event.message] : []).at(-1);
export const appended = (events: AgentEvent[]) => events.flatMap((event) => event.kind === "messageAppended" ? [event.message] : []);
export const text = (value: string): ChatPart => ({ kind: "text", text: value });
export const reply = (value: string): ChatMessage => ChatMessage.make({ role: "assistant", parts: [text(value)] });
export const user = (value: string): ChatMessage => ChatMessage.make({ role: "user", parts: [text(value)] });
export const toolCall = (id: string, name: string, argumentsJSON: string): ChatPart => ({ kind: "toolCall", id, name, argumentsJSON });
export const toolResult = (callID: string, name: string, content: string, isError: boolean): ChatPart => ({ kind: "toolResult", callID, name, content, isError });

export function providerData(message: ChatMessage | undefined, provider: ProviderID): JSONValue | undefined {
  for (const part of message?.parts ?? []) {
    if (part.kind === "providerData" && part.provider === provider) {
      try { return JSONValue.parse(part.json); } catch { return undefined; }
    }
  }
  return undefined;
}

export const NoTools: ToolExecutor = { async execute() { return { content: "", isError: true }; } };

/** Scripts replies per call and captures each turn's history. */
export class FakeProvider implements LanguageModelProvider {
  readonly id: ProviderID;
  readonly histories: ChatMessage[][] = [];
  private state: ProviderAvailability;
  private readonly reply: (call: number, history: ChatMessage[], executor: ToolExecutor) => ChatMessage | Promise<ChatMessage>;

  constructor(id: ProviderID, respond: FakeProvider["reply"] = () => reply("ok"), availability: ProviderAvailability = "available") {
    this.id = id;
    this.reply = respond;
    this.state = availability;
  }
  get calls(): number { return this.histories.length; }
  setAvailability(availability: ProviderAvailability): void { this.state = availability; }
  async availability(): Promise<ProviderAvailability> { return this.state; }
  respond(_system: string, history: ChatMessage[], _tools: ToolSpec[], executor: ToolExecutor) {
    const call = this.calls;
    this.histories.push(history);
    return makeThrowingStream<ProviderEvent>(async (continuation) => {
      const message = { ...await this.reply(call, history, executor), provider: this.id };
      const text = ChatMessage.text(message);
      if (text) continuation.yield({ kind: "textDelta", text });
      continuation.yield({ kind: "completed", message });
    });
  }
}

export class TestClock {
  private time = 1_800_000_000_000;
  readonly now = () => new Date(this.time);
  advance(seconds: number): void { this.time += seconds * 1000; }
}

const body = `# Opening
Good morning, judges and friends. Every day, our school throws away two hundred plastic bottles.

# The idea
We built a refill station that tracks every bottle saved. In one month, we saved four thousand bottles.

# Close
Small habits change big numbers. Thank you.`;
const scriptID = "00000000-0000-0000-0000-0000000000AA";
const title = "Refill, Don't Landfill";
const takes = [
  TakeSummary.make({ id: "t1", date: new Date(1_800_000_000_000), mode: "full run", percentFromMemory: 70,
    accuracy: 88, duration: 31, pace: 120, restarts: 1, hints: 2, paragraphAccuracy: { 0: 95, 1: 78, 2: 100 },
    troubleSentences: [2, 3], missedWords: ["refill", "four"] }),
  TakeSummary.make({ id: "t2", date: new Date(1_800_086_400_000), mode: "full run", percentFromMemory: 85,
    accuracy: 93, duration: 28, pace: 140, restarts: 0, hints: 1, troubleSentences: [3] }),
];
export const Sample = {
  body, scriptID, takes,
  context: { scriptID, title, language: "en", strictness: "verbatim" } satisfies CoachContext,
  toolbox: (rehearsals = takes) => InMemoryCoachToolbox.make({ scriptID, title, document: new ScriptDocument(body, "en"), takes: rehearsals }),
};

const claudeRaw = `[{"type":"thinking","thinking":"","signature":"sig-claude-1"},{"type":"text","text":"Let me check."},{"type":"tool_use","id":"toolu_01","name":"get_script","input":{}}]`;
const geminiRaw = `[{"type":"thought","signature":"sig-gemini-1"},{"type":"function_call","id":"fc_1","name":"search_script","arguments":{"query":"plastic"}}]`;
const model = (provider: ProviderID, ...parts: ChatPart[]) => ChatMessage.make({ role: "assistant", provider, parts });
const results = (...parts: ChatPart[]) => ChatMessage.make({ role: "user", parts });
export const MixedHistory = {
  claudeRaw, geminiRaw,
  messages: [
    results(text("[App context] Script: “Refill”.\n\n"), text("How long is my speech?")),
    model("claude", text("Let me check."), toolCall("toolu_01", "get_script", "{}"), { kind: "providerData", provider: "claude", json: claudeRaw }),
    results(toolResult("toolu_01", "get_script", "S1 Hello.", false)),
    model("gemini", toolCall("fc_1", "search_script", '{"query":"plastic"}'), { kind: "providerData", provider: "gemini", json: geminiRaw }),
    results(toolResult("fc_1", "search_script", "S2 plastic", false)),
    model("openRouter", toolCall("D3A1-77", "get_trouble_spots", '{"limit":3}'), toolResult("D3A1-77", "get_trouble_spots", "S4: 2 of 2", false), text("About 30 seconds.")),
    user("Thanks!"),
  ],
  tools: CoachTools.specs.slice(0, 1),
};
