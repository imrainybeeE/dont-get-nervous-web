import type { ScriptLanguage, Strictness } from "../ScriptModel/index.ts";
import type { Range } from "../Support/Range.ts";
import { canonical, trimmingWhitespacesAndNewlines } from "../Support/Text.ts";
import { characterPrefix } from "./TextRules.ts";
import type { UUID } from "../Support/UUID.ts";
import { abortable, forEachStreamEvent, makeTurnStream } from "./CloudTransport.ts";
import { CoachPrompt } from "./CoachPrompt.ts";
import { coachDescription, coachName, type CoachToolbox } from "./CoachToolbox.ts";
import { CoachToolRunner, CoachTools } from "./CoachTools.ts";
import { badResponse, ProviderError, type ToolExecutor } from "./Provider.ts";
import type { ProviderRouter } from "./ProviderRouter.ts";
import { ChatMessage, type ChatPart, type ProviderID, type ScriptEditProposal } from "./Types.ts";

/** What the app knows about this turn. */
export interface CoachContext {
  scriptID: UUID;
  title: string;
  language: ScriptLanguage;
  strictness: Strictness;
  /** A one-off fact for this turn. */
  note?: string;
}

export const CoachContext = {
  /** Starts the text part that carries this context in a user message. */
  marker: "[App context]",
  make: (context: CoachContext): CoachContext => ({ ...context }),
  scriptLine(context: CoachContext): string {
    return `${CoachContext.marker} Script: “${context.title}” · ${coachName(context.language)} · ${coachDescription(context.strictness)}.`;
  },
  /** The context part for the next message, or undefined when the model already knows it all. */
  part(context: CoachContext, history: ChatMessage[]): ChatPart | undefined {
    const lastSent = [...history].reverse().filter(({ role }) => role === "user").flatMap(({ parts }) => parts).find((part) => part.kind === "context");
    const note = trimmingWhitespacesAndNewlines(context.note ?? "");
    const line = CoachContext.scriptLine(context);
    if (!note && lastSent && characterPrefix(lastSent.text, line)) return undefined;
    return { kind: "context", text: `${line}${note ? `\nNote: ${note}` : ""}\n\n` };
  },
};

export type AgentEvent =
  | { kind: "textDelta"; text: string }
  | { kind: "toolStarted"; name: string }
  | { kind: "toolFinished"; name: string; isError: boolean }
  /** Persist every one of these, in order. Earlier messages are never changed. */
  | { kind: "messageAppended"; message: ChatMessage }
  | { kind: "proposal"; proposal: ScriptEditProposal }
  /** Zero-based indices into `ScriptDocument.sentences`; the model numbers sentences from 1. */
  | { kind: "drillSuggested"; sentences: Range; reason: string }
  /** Another provider, or another `model` of the same one, is answering; discard any uncommitted text streamed before it. */
  | { kind: "providerChanged"; provider: ProviderID; reason: string; model?: string }
  | { kind: "finished" };

type Call = Pick<Extract<ChatPart, { kind: "toolCall" }>, "id" | "name" | "argumentsJSON">;

/** Sends the student's message to a model, runs the requested tools, and repeats until it answers. */
export class CoachAgent {
  static readonly maxRounds = 8;

  private readonly router: ProviderRouter;
  private readonly toolbox: CoachToolbox;

  constructor(router: ProviderRouter, toolbox: CoachToolbox) {
    this.router = router;
    this.toolbox = toolbox;
  }

  send(userText: string, history: ChatMessage[], context: CoachContext, callerSignal?: AbortSignal) {
    return makeTurnStream<AgentEvent>(callerSignal, async (continuation, signal) => {
      const messages = [...history];
      const append = (message: ChatMessage) => {
        messages.push(message);
        continuation.yield({ kind: "messageAppended", message });
      };
      const runner = CoachToolRunner.make(this.toolbox, (event) => continuation.yield(event), signal);
      const unanswered = CoachAgent.answerUnfinishedCalls(messages);
      if (unanswered) append(unanswered);
      const background = CoachContext.part(context, messages);
      const userPart: ChatPart = { kind: "text", text: userText };
      append(ChatMessage.make({ role: "user", parts: background ? [background, userPart] : [userPart] }));

      for (let round = 1; round <= CoachAgent.maxRounds; round++) {
        signal.throwIfAborted();
        let reply: ChatMessage | undefined;
        let partial = "";
        let partialProvider: ProviderID | undefined;
        const events = this.router.respond(CoachPrompt.system, [...messages], CoachTools.specs, runner, signal);
        try {
          await forEachStreamEvent(events, (event) => {
            if (event.kind === "providerChanged") {
              partial = "";
              partialProvider = event.provider;
              continuation.yield(event);
            } else if (event.event.kind === "textDelta") {
              partialProvider = event.provider;
              partial += event.event.text;
              continuation.yield(event.event);
            } else reply = event.event.message;
          }, signal);
        } catch (error) {
          // Preserve visible text as an ordinary assistant message, never incomplete tool calls.
          if (partial && error instanceof ProviderError &&
              (error.reason.kind === "timeout" || error.reason.kind === "tryAgainLater")) {
            append(ChatMessage.make({ role: "assistant", parts: [{ kind: "text", text: partial }], provider: partialProvider }));
          }
          throw error;
        }
        if (!reply) throw badResponse("The model sent no reply.");
        append(reply);
        const calls = CoachAgent.unansweredCalls(reply);
        if (!calls.length) break;
        append(ChatMessage.make({ role: "user", parts: await abortable(CoachAgent.run(calls, runner), signal) }));
      }
      continuation.yield({ kind: "finished" });
    });
  }

  /** Tool calls without a result in the same message. */
  static unansweredCalls(message: ChatMessage): Call[] {
    const answered = new Set(message.parts.flatMap((part) => part.kind === "toolResult" ? [canonical(part.callID)] : []));
    return message.parts.flatMap((part) => part.kind === "toolCall" && !answered.has(canonical(part.id))
      ? [{ id: part.id, name: part.name, argumentsJSON: part.argumentsJSON }] : []);
  }

  /** If the last turn stopped after the model asked for tools, answer them so history stays valid. */
  static answerUnfinishedCalls(history: ChatMessage[]): ChatMessage | undefined {
    const last = history.at(-1);
    if (last?.role !== "assistant") return undefined;
    const calls = CoachAgent.unansweredCalls(last);
    if (!calls.length) return undefined;
    return ChatMessage.make({ role: "user", parts: calls.map(({ id, name }) => ({
      kind: "toolResult", callID: id, name, content: "Not run: the conversation moved on.", isError: true,
    })) });
  }

  private static async run(calls: Call[], runner: ToolExecutor): Promise<ChatPart[]> {
    return Promise.all(calls.map(async ({ id, name, argumentsJSON }): Promise<ChatPart> => {
      const result = await runner.execute(name, argumentsJSON);
      return { kind: "toolResult", callID: id, name, ...result };
    }));
  }
}
