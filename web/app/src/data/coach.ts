import "../backend/services.ts";
import { useMemo, useSyncExternalStore } from "react";
import { ChatMessage, ProviderError, type ProviderErrorReason, type ProviderID, type ScriptEditProposal } from "../../../src/CoachAgent/index.ts";
import { ScriptDocument, ScriptRevision, type Script } from "../../../src/ScriptModel/index.ts";
import { range, type Range } from "../../../src/Support/Range.ts";
import { StorageError, type ChatThread, type StorageErrorReason } from "../../../src/Storage/index.ts";
import type { Backend } from "../backend/Backend.ts";
import { useBackend } from "../backend/BackendContext.tsx";
import { providerMessage, settingsHash, storageMessage } from "./messages.ts";

/** Keep server-supplied error bodies, exception objects and provider metadata out of UI state. */
export type CoachError =
  | { kind: ProviderErrorReason["kind"]; source: "provider"; retryAfter?: number }
  | { kind: StorageErrorReason["kind"] | "storageFailure"; source: "storage" };

export function coachError(error: unknown): CoachError {
  if (error instanceof ProviderError) {
    const reason = error.reason;
    return { source: "provider", kind: reason.kind,
      ...("retryAfter" in reason && typeof reason.retryAfter === "number" && Number.isFinite(reason.retryAfter)
        ? { retryAfter: reason.retryAfter } : {}) };
  }
  return { source: "storage", kind: error instanceof StorageError ? error.reason.kind : "storageFailure" };
}

/** What a coach panel says about a failed turn, and which way out it offers. */
export interface CoachProblem { text: string; fix?: string | undefined; retry: boolean; settings?: string | undefined; allowFreeAI: boolean }
export function coachProblem(error: CoachError | undefined): CoachProblem | undefined {
  if (!error) return undefined;
  const message = error.source === "provider" ? providerMessage({ kind: error.kind } as Parameters<typeof providerMessage>[0])
    : storageMessage({ kind: error.kind === "storageFailure" ? "notFound" : error.kind } as Parameters<typeof storageMessage>[0]);
  return { text: message.text, fix: message.fix, retry: message.action === "retry", settings: settingsHash(message.action), allowFreeAI: message.action === "allowFreeAI" };
}

// The coach's tools number sentences S1, S2… (CoachToolbox); a reply that still uses them gets the words instead.
// A label the AI already follows with the sentence's words in brackets is replaced by those words alone.
const sentenceLabel = /(?<![\p{L}\p{N}_])S(\d{1,5})(?:(?:\s*(?:→|->|–|—|-)\s*S?|\s+to\s+S)(\d{1,5}))?(?![\p{L}\p{N}_])(?:\s*\(\s*([“"][^”"\n]*[”"])\s*\))?/gu;
const openingWords = 6;

/** Sentence `index` (zero-based) as its first few words in quotes, or undefined when there is no such sentence. */
export function sentenceOpening(document: ScriptDocument, index: number): string | undefined {
  const sentence = document.sentences[index];
  if (!sentence) return undefined;
  const { lowerBound, upperBound } = sentence.tokenRange;
  const last = document.tokens[lowerBound + openingWords - 1];
  if (upperBound - lowerBound <= openingWords || !last) return `“${document.textOfSentence(index).trim()}”`;
  return `“${document.body.slice(sentence.utf16Range.lowerBound, last.utf16Range.upperBound).trim()}…”`;
}

/** The words of the sentences a drill covers, or undefined once the script has fewer sentences. */
export function drillWords(document: ScriptDocument, sentences: Range): string | undefined {
  if (sentences.upperBound > document.sentences.length) return undefined;
  return Array.from({ length: sentences.upperBound - sentences.lowerBound }, (_, offset) => document.textOfSentence(sentences.lowerBound + offset)).join(" ");
}

/** The drill offered in answer to the student's last message, as the saved conversation records it, so the offer
 *  survives a reload as it shows before one: whether that answer finished, failed after offering it, or came on Try again. */
function offeredDrill(history: readonly ChatMessage[], script: Script): CoachDrill | undefined {
  const asked = history.findLastIndex(message => message.role === "user" && !!ChatMessage.text(message));
  if (asked < 0) return undefined;
  const after = history.slice(asked + 1);
  const refused = new Set(after.flatMap(message => message.parts.flatMap(part => part.kind === "toolResult" && part.isError ? [part.callID] : [])));
  const call = after.flatMap(message => message.parts).findLast(part => part.kind === "toolCall" && part.name === "suggest_drill" && !refused.has(part.id));
  if (call?.kind !== "toolCall") return undefined;
  try {
    const args = JSON.parse(call.argumentsJSON) as { start_sentence?: unknown; end_sentence?: unknown; reason?: unknown };
    const start = Number(args.start_sentence), end = Number(args.end_sentence);
    if (!Number.isInteger(start) || !Number.isInteger(end) || start < 1 || end < start || typeof args.reason !== "string") return undefined;
    const document = new ScriptDocument(script);
    if (end > document.sentences.length) return undefined;
    const sentences = range(start - 1, end);
    return { sentences, reason: args.reason, revision: ScriptRevision.make(script.body, script.language), words: drillWords(document, sentences), sentenceCount: document.sentences.length };
  } catch { return undefined; }
}

/** The sentences a drill covers, by their opening words. */
export function drillPart(document: ScriptDocument, sentences: Range): string {
  const first = sentenceOpening(document, sentences.lowerBound) ?? "";
  const last = sentences.upperBound - sentences.lowerBound > 1 ? sentenceOpening(document, sentences.upperBound - 1) : undefined;
  return last ? `${first} to ${last}` : first;
}

/** Rewrites sentence labels in AI text for the student: with the script, as the sentence's opening words; without
 *  one (Home), as "sentence 3". */
export function withoutSentenceLabels(text: string, document?: ScriptDocument): string {
  return text.replace(sentenceLabel, (_match, first: string, to: string | undefined, quoted: string | undefined) => {
    if (quoted) return quoted;
    const last = to === undefined || Number(to) === Number(first) ? undefined : to;
    if (!document) return last === undefined ? `sentence ${Number(first)}` : `sentences ${Number(first)} to ${Number(last)}`;
    const name = (number: string) => sentenceOpening(document, Number(number) - 1) ?? `sentence ${Number(number)}`;
    return last === undefined ? name(first) : `${name(first)} to ${name(last)}`;
  // A quoted sentence keeps its own full stop, so the reply's full stop after it goes ("after “Hi, judges.”.").
  }).replace(/([.!?。！？…])”[.。]/gu, "$1”");
}

/** What the thinking line says while no reply text has come. */
export type CoachWait = "slow" | "anotherModel" | "anotherAI";
export const coachWaitText: Record<CoachWait, string> = {
  slow: "Still thinking. The free AI can be slow.",
  anotherModel: "Trying another free model…",
  anotherAI: "Trying another AI…",
};
export const slowReplyAfter = 10_000;
/** Reports "slow" once no text has come for `slowReplyAfter`, and the router moving on, until text comes. */
export function watchWait(publish: (wait: CoachWait | undefined) => void) {
  let timer: ReturnType<typeof setTimeout> | undefined;
  let current: CoachWait | undefined;
  const set = (next: CoachWait | undefined) => { if (next !== current) { current = next; publish(next); } };
  const arm = () => { clearTimeout(timer); timer = setTimeout(() => { if (!current) set("slow"); }, slowReplyAfter); };
  return {
    start() { set(undefined); arm(); },
    heard() { set(undefined); arm(); },
    switched(provider: ProviderID, model?: string) { clearTimeout(timer); set(model || provider === "openRouter" ? "anotherModel" : "anotherAI"); },
    stop() { clearTimeout(timer); set(undefined); },
  };
}

export interface CoachMessage {
  id: string;
  role: ChatMessage["role"];
  text: string;
  provider?: ChatMessage["provider"];
}
export interface CoachProviderNote {
  provider: ProviderID;
  text: string;
}
export interface CoachAnnouncement {
  scriptID: string;
  message: CoachMessage;
}
export interface CoachThreadSnapshot {
  thread?: ChatThread;
  messages: readonly CoachMessage[];
  partialReply: string;
  provider?: ChatMessage["provider"];
  providerNotes: readonly CoachProviderNote[];
  proposals: readonly ScriptEditProposal[];
  /** Each offered edit's question: the student's message it was offered in answer to, so it shows with that answer. */
  askedFor: ReadonlyMap<string, string>;
  loading: boolean;
  sending: boolean;
  decidingProposal?: string;
  error?: CoachError;
  wait?: CoachWait;
  /** The drill the coach offered in its latest reply, on the script as it was then. */
  drill?: CoachDrill;
  /** Latest completed reply; consumers can deduplicate by message.id. */
  announcement?: CoachAnnouncement;
}
/** Zero-based sentences, as `revision` of the script numbered them. */
export interface CoachDrill { sentences: Range; reason: string; revision: ScriptRevision; words: string | undefined; sentenceCount: number }
/** Whether a drill offer still points at the part it was offered for: the script is as it was, or the part's words are,
 *  or an edit reworded sentences without adding or removing any (using the coach's own edit to that part, say). */
export function drillStillFits(drill: CoachDrill, document: ScriptDocument): boolean {
  return drill.revision === document.revision || document.sentences.length === drill.sentenceCount
    || (drill.words !== undefined && drillWords(document, drill.sentences) === drill.words);
}
/** The student's questions that another question followed before any reply: the coach never answered them. */
export function skippedQuestions<M extends { id: string; role: string }>(messages: readonly M[], asked: M["role"]): Set<string> {
  return new Set(messages.filter((message, index) => message.role === asked && messages[index + 1]?.role === asked).map(message => message.id));
}
/** What "Use this" changed, so Undo can put the student's words back. */
export interface AcceptedEdit { id: string; original: string; replacement: string; before: string; after: string }

const providerNames: Record<ProviderID, string> = { openRouter: "OpenRouter", claude: "Claude", gemini: "Gemini" };
function visibleMessage(message: ChatMessage): CoachMessage | undefined {
  const text = ChatMessage.text(message);
  return text ? { id: message.id, role: message.role, text, provider: message.provider } : undefined;
}
/** For each offered edit, the student's message it answered: the last one before the stored tool call that offered it. */
export function questionsForProposals(history: readonly ChatMessage[], proposals: readonly ScriptEditProposal[]): Map<string, string> {
  const asked = new Map<string, string>();
  let question: string | undefined;
  for (const message of history) {
    if (message.role === "user" && ChatMessage.text(message)) question = message.id;
    for (const part of message.parts) {
      if (part.kind !== "toolCall" || part.name !== "propose_script_edit" || !question) continue;
      let offered: { original?: unknown; replacement?: unknown };
      try { offered = JSON.parse(part.argumentsJSON) as typeof offered; } catch { continue; }
      // The same edit offered again later (after Keep mine) belongs with the later question.
      for (const proposal of proposals) if (proposal.original === offered.original && proposal.replacement === offered.replacement) asked.set(proposal.id, question);
    }
  }
  return asked;
}

export function visibleHistory(history: ChatMessage[]): CoachMessage[] {
  return history.flatMap(message => {
    const visible = visibleMessage(message);
    return visible ? [visible] : [];
  });
}

/** One owner per script in the workspace. Closing the coach panel should hide the
 * panel, not unmount this owner, so the turn and its announcement can finish. */
export class CoachThreadStore {
  readonly scriptID: string;
  private readonly backend: Backend;
  private readonly listeners = new Set<() => void>();
  private state: CoachThreadSnapshot = {
    messages: [], partialReply: "", providerNotes: [], proposals: [], askedFor: new Map(), loading: true, sending: false,
  };
  private loading?: Promise<void>;
  private controller?: AbortController;

  constructor(backend: Backend, scriptID: string) {
    this.backend = backend;
    this.scriptID = scriptID;
  }

  getSnapshot = (): CoachThreadSnapshot => this.state;

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    if (this.listeners.size === 1) void this.refresh();
    return () => {
      this.listeners.delete(listener);
      // React StrictMode may unsubscribe and resubscribe synchronously.
      queueMicrotask(() => { if (!this.listeners.size) this.stop(); });
    };
  };

  private publish(fields: Partial<CoachThreadSnapshot>): void {
    this.state = { ...this.state, ...fields };
    for (const listener of this.listeners) listener();
  }

  private async read(create: boolean, signal?: AbortSignal): Promise<{ thread?: ChatThread; history: ChatMessage[]; script: Script }> {
    const { chat, scripts } = this.backend;
    const stored = await scripts.script(this.scriptID);
    if (!stored || stored.deletedAt !== undefined) throw StorageError.notFound();
    let thread = (await chat.threads(this.scriptID))[0];
    signal?.throwIfAborted();
    if (!thread && create) thread = await chat.createThread(this.scriptID, "Coach");
    const [history, proposals] = await Promise.all([
      thread ? chat.messages(thread.id) : Promise.resolve([]),
      chat.pending(this.scriptID),
    ]);
    signal?.throwIfAborted();
    this.publish({
      thread, messages: visibleHistory(history), proposals, askedFor: questionsForProposals(history, proposals), loading: false,
      ...(this.state.drill || this.controller ? {} : { drill: offeredDrill(history, stored.script) }),
      provider: history.findLast(message => message.role === "assistant")?.provider,
    });
    return { thread, history, script: stored.script };
  }

  /** Reload from the repository after an external sync or a panel reopening. */
  refresh = (): Promise<void> => {
    if (this.loading) return this.loading;
    if (this.controller || this.state.decidingProposal) return Promise.resolve();
    this.loading = this.read(false).then(() => {
      if (this.state.error?.source === "storage") this.publish({ error: undefined });
    }, error => {
      this.publish({ loading: false, error: coachError(error) });
    }).finally(() => { this.loading = undefined; });
    return this.loading;
  };

  /** Resolves when the turn has settled, including errors and cancellation.
   * A second send during a turn is ignored. */
  send = (text: string, note?: string): Promise<void> => this.turn(text, note, false);

  /** After a failure, answers the student's last message again without storing or showing a second copy of it. */
  retry = (): Promise<void> => {
    const last = this.state.messages.at(-1);
    return last?.role === "user" ? this.turn(last.text, undefined, true) : Promise.resolve();
  };

  private turn = async (text: string, note: string | undefined, again: boolean): Promise<void> => {
    if (!text.trim() || this.controller || this.state.decidingProposal) return;
    const controller = new AbortController();
    this.controller = controller;
    const { signal } = controller;
    // A retry answers the same message, so a drill its failed answer already offered stays until a new one comes.
    this.publish({ sending: true, partialReply: "", providerNotes: [], error: undefined, drill: again ? this.state.drill : undefined });
    const wait = watchWait(next => this.publish({ wait: next }));
    wait.start();
    try {
      await this.loading;
      signal.throwIfAborted();
      const { thread, history: stored, script } = await this.read(true, signal);
      signal.throwIfAborted();
      if (!thread) throw StorageError.notFound();
      // A retry leaves out of what the AI is sent the student's message and any tool calls the failed answer began
      // (they stay stored), and doesn't store the message a second time.
      // (Tool results are stored as user messages without text.)
      const said = (message: ChatMessage) => message.role === "user" && !!ChatMessage.text(message);
      const asked = again ? stored.findLastIndex(said) : -1;
      let resend = asked >= 0 && ChatMessage.text(stored[asked]!) === text
        && stored.slice(asked + 1).every(message => !(message.role === "assistant" && visibleMessage(message)));
      const history = resend ? stored.slice(0, asked) : stored;
      await this.backend.refreshSettings();
      signal.throwIfAborted();
      this.publish({ provider: undefined });
      const agent = this.backend.createCoachAgent(script, thread.id);
      let reply: CoachMessage | undefined;
      for await (const event of agent.send(text, history, {
        scriptID: script.id, title: script.title, language: script.language, strictness: script.strictness, note,
      }, signal)) {
        // Complete messages already emitted by the agent are durable history,
        // even if Stop arrives while one of them is being written. Cancellation
        // suppresses subsequent transient text and completion announcements.
        if (signal.aborted && event.kind !== "messageAppended") continue;
        switch (event.kind) {
          case "textDelta":
            wait.heard();
            this.publish({ partialReply: this.state.partialReply + event.text });
            break;
          case "providerChanged":
            wait.switched(event.provider, event.model);
            this.publish({ partialReply: "", provider: event.provider, providerNotes: event.model ? this.state.providerNotes : [
              ...this.state.providerNotes, { provider: event.provider, text: `${providerNames[event.provider]} is answering.` },
            ] });
            break;
          case "messageAppended": {
            if (resend && event.message.role === "user" && ChatMessage.text(event.message) === text) { resend = false; break; }
            // Persist complete messages (including tool calls/results) for subsequent turns.
            await this.backend.chat.append(event.message, thread.id);
            const visible = visibleMessage(event.message);
            if (event.message.role === "assistant") {
              wait.heard();
              reply = visible;
              this.publish({
                partialReply: "", provider: event.message.provider,
                messages: visible ? [...this.state.messages, visible] : this.state.messages,
              });
            } else if (visible) this.publish({ messages: [...this.state.messages, visible] });
            break;
          }
          case "proposal": {
            // StoredCoachToolbox has already saved this proposal. It answers this turn's question.
            const proposals = await this.backend.chat.pending(this.scriptID);
            const question = this.state.messages.findLast(message => message.role === "user")?.id;
            const askedFor = new Map(this.state.askedFor);
            if (question) for (const proposal of proposals) if (!askedFor.has(proposal.id)) askedFor.set(proposal.id, question);
            this.publish({ proposals, askedFor });
            break;
          }
          case "finished":
            if (reply) this.publish({ announcement: { scriptID: this.scriptID, message: reply } });
            break;
          case "drillSuggested":
            const offeredOn = new ScriptDocument(script);
            this.publish({ drill: { sentences: event.sentences, reason: event.reason, revision: ScriptRevision.make(script.body, script.language),
              words: drillWords(offeredOn, event.sentences), sentenceCount: offeredOn.sentences.length } });
            break;
          case "toolStarted": case "toolFinished":
            break;
        }
      }
    } catch (error) {
      if (!signal.aborted) this.publish({ error: coachError(error) });
    } finally {
      wait.stop();
      this.controller = undefined;
      this.publish({ sending: false, partialReply: "", loading: false });
    }
  };

  stop = (): void => { this.controller?.abort(); };

  private async decide(id: string, accept: boolean): Promise<AcceptedEdit | "kept" | undefined> {
    if (this.controller || this.state.decidingProposal) return;
    // A failed reply's error stays: deciding an offer doesn't answer the message.
    this.publish({ decidingProposal: id, error: this.state.error?.source === "provider" ? this.state.error : undefined });
    try {
      await this.loading;
      // Only act on a proposal belonging to this script that is still pending.
      const proposal = (await this.backend.chat.pending(this.scriptID)).find(proposal => proposal.id === id);
      if (!proposal) throw StorageError.proposalNotPending();
      // A model can offer the same edit more than once in an answer; deciding one decides them all.
      const duplicates = (await this.backend.chat.pending(this.scriptID)).filter(other => other.id !== id
        && other.original === proposal.original && other.replacement === proposal.replacement);
      for (const duplicate of duplicates) await this.backend.chat.setStatus("rejected", duplicate.id);
      if (!accept) { await this.backend.chat.setStatus("rejected", id); return "kept"; }
      const before = (await this.backend.scripts.script(this.scriptID))?.script.body;
      const after = (await this.backend.scripts.accept(id)).script.body;
      return before === undefined || before === after ? undefined : { id, original: proposal.original, replacement: proposal.replacement, before, after };
    } catch (error) {
      this.publish({ error: coachError(error) });
      return undefined;
    } finally {
      try { this.publish({ proposals: await this.backend.chat.pending(this.scriptID) }); }
      catch (error) { this.publish({ error: coachError(error) }); }
      this.publish({ decidingProposal: undefined });
    }
  }

  accept = async (proposalID: string): Promise<AcceptedEdit | undefined> => { const edit = await this.decide(proposalID, true); return edit === "kept" ? undefined : edit; };
  /** True once the offer is set aside; `offerAgain` brings it back. */
  reject = async (proposalID: string): Promise<boolean> => await this.decide(proposalID, false) === "kept";
  /** Undo of Keep mine: the coach's offer comes back to the conversation as it was. */
  offerAgain = async (proposalID: string): Promise<boolean> => {
    try {
      await this.backend.chat.setStatus("pending", proposalID);
      this.publish({ proposals: await this.backend.chat.pending(this.scriptID) });
      return true;
    } catch (error) { this.publish({ error: coachError(error) }); return false; }
  };

  /** Puts the student's words back: the whole text if nothing changed since, otherwise just the edited words while
   *  they're still there exactly once, and offers the proposal again. False when the words aren't there. */
  undo = async (edit: AcceptedEdit): Promise<boolean> => {
    const current = (await this.backend.scripts.script(this.scriptID))?.script.body;
    if (current === undefined) return false;
    let body: string | undefined;
    if (current === edit.after) body = edit.before;
    else {
      const at = edit.replacement ? current.indexOf(edit.replacement) : -1;
      if (at >= 0 && current.indexOf(edit.replacement, at + 1) < 0) body = current.slice(0, at) + edit.original + current.slice(at + edit.replacement.length);
    }
    if (body === undefined) return false;
    await this.backend.scripts.update(this.scriptID, { body });
    try {
      await this.backend.chat.setStatus("pending", edit.id);
      this.publish({ proposals: await this.backend.chat.pending(this.scriptID) });
    } catch (error) { this.publish({ error: coachError(error) }); }
    return true;
  };
}

export function useCoachThread(scriptID: string) {
  const backend = useBackend();
  const store = useMemo(() => new CoachThreadStore(backend, scriptID), [backend, scriptID]);
  const state = useSyncExternalStore(store.subscribe, store.getSnapshot, store.getSnapshot);
  return { state, send: store.send, retry: store.retry, stop: store.stop, accept: store.accept, reject: store.reject, offerAgain: store.offerAgain, undo: store.undo, refresh: store.refresh };
}
