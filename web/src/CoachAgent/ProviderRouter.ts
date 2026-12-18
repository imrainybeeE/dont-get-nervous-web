import type { Continuation } from "../Support/AsyncStream.ts";
import { abortable, forEachStreamEvent, makeTurnStream } from "./CloudTransport.ts";
import { displayName, ProviderError, redactProviderError, type LanguageModelProvider, type ProviderAvailability, type ProviderEvent, type ToolExecutor, type ToolSpec } from "./Provider.ts";
import type { ChatMessage, ProviderID } from "./Types.ts";

export type RouterEvent =
  | { kind: "provider"; provider: ProviderID; event: Exclude<ProviderEvent, { kind: "modelChanged" }> }
  /** A different provider, or another model of the same provider, is answering. Text streamed before it is void. */
  | { kind: "providerChanged"; provider: ProviderID; reason: string; model?: string };

export interface ProviderRouterOptions {
  /** Device-local consent. Omitted means every provider passed to the constructor is allowed. */
  allowedProviders?: readonly ProviderID[] | (() => readonly ProviderID[]);
  /** Optional keys for configured providers that are not instantiated in this router. */
  redactionKeys?: () => readonly string[] | Promise<readonly string[]>;
}

/** Picks the first provider available and not out of usage. Being offline ends the turn. */
export class ProviderRouter {
  static readonly exhaustionPeriod = 24 * 60 * 60;

  private readonly providers: LanguageModelProvider[];
  private readonly now: () => Date;
  private readonly options: ProviderRouterOptions;
  private current: ProviderID | undefined;
  private readonly exhaustion: Partial<Record<ProviderID, Date>> = {};

  constructor(providers: LanguageModelProvider[], now: () => Date = () => new Date(), options: ProviderRouterOptions = {}) {
    this.providers = [...providers];
    this.now = now;
    this.options = options;
  }

  get currentProvider(): ProviderID | undefined { return this.current; }
  get exhaustedUntil(): Readonly<Partial<Record<ProviderID, Date>>> { return this.exhaustion; }

  /** Lets a provider whose usage ran out be tried again, e.g. after the student adds credit. */
  resetExhaustion(): void {
    for (const id of Object.keys(this.exhaustion) as ProviderID[]) delete this.exhaustion[id];
  }

  respond(system: string, history: ChatMessage[], tools: ToolSpec[], executor: ToolExecutor, callerSignal?: AbortSignal) {
    return makeTurnStream<RouterEvent>(callerSignal, (continuation, signal) =>
      this.run(system, history, tools, executor, continuation, signal));
  }

  private async run(system: string, history: ChatMessage[], tools: ToolSpec[], executor: ToolExecutor, continuation: Continuation<RouterEvent>, signal: AbortSignal) {
    const skipped: string[] = [];
    const unavailable: ProviderAvailability[] = [];
    let lastError: ProviderError | undefined;
    let sawExhausted = false;
    const isAllowed = (id: ProviderID) => {
      const allowed = this.options.allowedProviders;
      if (allowed === undefined) return true;
      try {
        const ids = typeof allowed === "function" ? allowed() : allowed;
        return Array.isArray(ids) && ids.includes(id);
      } catch { return false; }
    };
    if (!this.providers.some(provider => isAllowed(provider.id))) throw new ProviderError({ kind: "noneEnabled" });
    const keys = await abortable(Promise.all([
      ...this.providers.map(async provider => provider.credentialForRedaction?.()),
      Promise.resolve().then(() => this.options.redactionKeys?.()).then(values => values ?? []),
    ]), signal).catch(() => {
      signal.throwIfAborted();
      throw new ProviderError({ kind: "badResponse", message: "Could not read device AI credentials." });
    });
    const redactionKeys = keys.flatMap(key => key === undefined ? [] : typeof key === "string" ? [key] : [...key]);
    let lastAnswering: ProviderID | undefined;

    for (const provider of this.providers) {
      signal.throwIfAborted();
      if (!isAllowed(provider.id)) continue;
      const name = displayName(provider.id);
      const until = this.exhaustion[provider.id];
      if (until !== undefined) {
        if (until > this.now()) {
          skipped.push(`${name} usage has run out.`);
          sawExhausted = true;
          continue;
        }
        delete this.exhaustion[provider.id];
      }
      const availability = await abortable(Promise.resolve().then(() => provider.availability()), signal).catch(error => {
        signal.throwIfAborted();
        throw redactProviderError(error, redactionKeys);
      });
      signal.throwIfAborted();
      if (availability !== "available") {
        if (availability === "offline") throw new ProviderError({ kind: "offline" });
        unavailable.push(availability);
        skipped.push(ProviderRouter.describe(availability, name));
        continue;
      }
      if (!isAllowed(provider.id)) continue;

      let answering = false;
      const authorizeRequest = () => {
        signal.throwIfAborted();
        if (!isAllowed(provider.id)) throw new ProviderError({ kind: "providerNotAllowed" });
      };
      try {
        authorizeRequest();
        await forEachStreamEvent(provider.respond(system, history, tools, executor, signal, redactionKeys, authorizeRequest), (event) => {
          if (event.kind === "textDelta" && !event.text) return;
          if (event.kind === "modelChanged") {
            if (!answering) continuation.yield({ kind: "providerChanged", provider: provider.id, reason: `${name} is trying another model.`, model: event.model });
            return;
          }
          if (!answering) {
            answering = true;
            if ((lastAnswering !== undefined && lastAnswering !== provider.id) ||
                (provider.id !== this.current && (this.current !== undefined || skipped.length))) {
              continuation.yield({ kind: "providerChanged", provider: provider.id, reason: skipped.at(-1) ?? `${name} is available again.` });
            }
            this.current = provider.id;
            lastAnswering = provider.id;
          }
          // Attribution comes from the adapter selected by the router, not response content.
          continuation.yield({ kind: "provider", provider: provider.id, event: event.kind === "completed"
            ? { ...event, message: { ...event.message, provider: provider.id } }
            : event });
        }, signal);
        return;
      } catch (caught) {
        signal.throwIfAborted();
        const error = redactProviderError(caught, redactionKeys);
        if (!(error instanceof ProviderError)) throw error;
        if (error.reason.kind === "timeout" || error.reason.kind === "tryAgainLater") {
          if (answering) throw error;
          skipped.push(`${name}: ${error.message}`);
          lastError = error;
          continue;
        }
        // A key can be removed between availability() and respond().
        if (error.reason.kind === "missingKey") {
          unavailable.push("missingKey");
          skipped.push(ProviderRouter.describe("missingKey", name));
          continue;
        }
        if (error.reason.kind !== "usageExhausted") throw error;
        this.exhaustion[provider.id] = provider.usageResets?.(this.now()) ?? new Date(this.now().getTime() + ProviderRouter.exhaustionPeriod * 1000);
        skipped.push(`${name} usage has run out.`);
        sawExhausted = true;
        lastError = error;
      }
    }

    if (lastError) throw lastError;
    if (sawExhausted) throw new ProviderError({ kind: "usageExhausted", message: "No other AI coach is set up on this device." });
    if (unavailable.includes("missingKey")) throw new ProviderError({ kind: "missingKey" });
    throw new ProviderError({ kind: "noneEnabled" });
  }

  private static describe(availability: ProviderAvailability, name: string): string {
    switch (availability) {
      case "available": return `${name} is available.`;
      case "missingKey": return `${name} has no API key.`;
      case "offline": return `${name} can't be reached.`;
    }
  }
}
