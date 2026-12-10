import { useEffect, useSyncExternalStore } from "react";
import { ProviderID, JudgeDifficulty } from "../../../src/CoachAgent/index.ts";
import { FadeSettings, HintSettings } from "../../../src/Memorise/index.ts";
import { ScriptLanguage, Strictness } from "../../../src/ScriptModel/index.ts";
import { AppSettings, type AI, type NewScripts, type Recordings } from "../../../src/Storage/index.ts";
import type { Backend } from "../backend/Backend.ts";
import { useBackend } from "../backend/BackendContext.tsx";
import { messageForError } from "./messages.ts";

export type { ProviderID, JudgeDifficulty, FadeSettings, HintSettings, ScriptLanguage, Strictness };
export const allowedProvidersStorageKey = "dgn.allowedProviders";
type ConsentStorage = Pick<Storage, "getItem" | "setItem">;
type RemovalStorage = Pick<Storage, "getItem"> & Partial<Pick<Storage, "removeItem">>;
function deviceStorage(): ConsentStorage | undefined {
  try { return globalThis.localStorage; } catch { return undefined; }
}
function providerList(value: unknown): ProviderID[] {
  if (!Array.isArray(value)) return [];
  return [...new Set(value.filter((id): id is ProviderID => ProviderID.allCases.includes(id)))];
}
/** Pass this function (not its result) to ProviderRouterOptions.allowedProviders.
 * Every request, including retries, sees the latest device consent. Missing or unreadable consent denies all. */
export function readAllowedProviders(storage: Pick<Storage, "getItem"> | undefined = deviceStorage()): readonly ProviderID[] {
  return readConsent(storage);
}
function readConsent(storage: Pick<Storage, "getItem"> | undefined): readonly ProviderID[] {
  try { return Object.freeze(providerList(JSON.parse(storage?.getItem(allowedProvidersStorageKey) ?? "[]"))); }
  catch { return Object.freeze([]); }
}

/** Called by the durable device-removal operation, even if Settings was never opened. */
export function clearAllowedProviders(storage: RemovalStorage | undefined = deviceStorage()): void {
  if (!storage || storage.getItem(allowedProvidersStorageKey) === null) return;
  if (!storage.removeItem) throw new Error("Could not remove device AI permissions.");
  storage.removeItem(allowedProvidersStorageKey);
  if (storage.getItem(allowedProvidersStorageKey) !== null) throw new Error("Could not remove device AI permissions.");
}

export interface SettingsSnapshot {
  readonly newScripts: Readonly<Omit<NewScripts, "accents" | "fade" | "hints">> & {
    readonly accents: Readonly<Record<string, string>>;
    readonly fade: Readonly<FadeSettings>;
    readonly hints: Readonly<HintSettings>;
  };
  readonly ai: Readonly<Omit<AI, "providers">> & { readonly providers: readonly ProviderID[] };
  readonly recordings: Readonly<Recordings>;
  readonly allowedProviders: readonly ProviderID[];
  /** Only existence is observable; never put credentials in React state. */
  readonly hasKey: Readonly<Record<ProviderID, boolean>>;
  readonly deviceRemoved: boolean;
}
export interface SettingsEnvironment { storage?: ConsentStorage }

export class SettingsData {
  readonly #backend: Backend;
  readonly #storage: ConsentStorage | undefined;
  #snapshot: SettingsSnapshot;
  #listeners = new Set<() => void>();
  #unsubscribe: () => void;
  #refreshGeneration = 0;
  #keyQueue: Promise<unknown> = Promise.resolve();
  constructor(backend: Backend, env: SettingsEnvironment = { storage: deviceStorage() }) {
    this.#backend = backend;
    this.#storage = env.storage;
    this.#snapshot = this.#build();
    this.#unsubscribe = backend.subscribe(() => this.#publish());
  }
  getSnapshot = (): SettingsSnapshot => this.#snapshot;
  subscribe = (listener: () => void): (() => void) => {
    this.#listeners.add(listener);
    return () => { this.#listeners.delete(listener); };
  };
  dispose(): void { this.#refreshGeneration++; this.#unsubscribe(); this.#listeners.clear(); }
  #build(hasKey?: Readonly<Record<ProviderID, boolean>>): SettingsSnapshot {
    const removed = this.#backend.deviceRemoved;
    const s = removed ? AppSettings.make() : this.#backend.currentSettings;
    const key = (id: ProviderID) => !removed && (hasKey?.[id] ?? !!this.#backend.secrets.secret(id));
    return Object.freeze({
      newScripts: Object.freeze({ ...s.newScripts, accents: Object.freeze({ ...s.newScripts.accents }),
        fade: Object.freeze({ ...s.newScripts.fade }), hints: Object.freeze({ ...s.newScripts.hints }) }),
      ai: Object.freeze({ ...s.ai, providers: Object.freeze([...s.ai.providers]) }),
      recordings: Object.freeze({ ...s.recordings }),
      allowedProviders: removed ? Object.freeze([]) : readConsent(this.#storage),
      hasKey: Object.freeze({ openRouter: key("openRouter"), claude: key("claude"), gemini: key("gemini") }),
      deviceRemoved: removed,
    });
  }
  #publish(hasKey?: Readonly<Record<ProviderID, boolean>>): void {
    const next = this.#build(hasKey);
    if (JSON.stringify(next) === JSON.stringify(this.#snapshot)) return;
    this.#snapshot = next;
    for (const listener of [...this.#listeners]) listener();
  }
  #live(): void {
    if (this.#backend.deviceRemoved) throw new Error("Open a fresh library before changing settings.");
  }
  refresh = async (): Promise<void> => {
    this.#live();
    // Local consent must update even when the synced settings database is temporarily unavailable.
    this.#publish();
    const generation = ++this.#refreshGeneration;
    try {
      await this.#backend.refreshSettings();
      const [openRouter, claude, gemini] = await Promise.all(
        (["openRouter", "claude", "gemini"] as const).map(async id => !!await this.#backend.secrets.readSecret(id)),
      );
      if (generation === this.#refreshGeneration && !this.#backend.deviceRemoved)
        this.#publish({ openRouter: !!openRouter, claude: !!claude, gemini: !!gemini });
    } catch (error) {
      const message = messageForError(error);
      throw new Error(message.action === "dismiss" ? message.text : "Could not read settings on this device. Try again.");
    }
  };
  async #update(change: (s: AppSettings) => void): Promise<void> {
    this.#live();
    try { await this.#backend.settings.update(change); this.#publish(); }
    catch { throw new Error("Could not save settings. Try again."); }
  }
  setFade = (change: Partial<FadeSettings>): Promise<void> => this.#update(s => {
    const next = FadeSettings.make({ ...s.newScripts.fade, ...change });
    if (![next.cleanRoundsToInitial, next.cleanRoundsToHidden].every(n => Number.isSafeInteger(n) && n >= 0))
      throw new Error("Invalid fade timing.");
    s.newScripts.fade = next;
  });
  setHints = (change: Partial<HintSettings>): Promise<void> => this.#update(s => {
    const next = HintSettings.make({ ...s.newScripts.hints, ...change });
    if (![next.initialDelay, next.fullDelay, next.sentenceEndMultiplier].every(n => Number.isFinite(n) && n >= 0))
      throw new Error("Invalid hint timing.");
    s.newScripts.hints = next;
  });
  setLanguage = (language: ScriptLanguage): Promise<void> => this.#update(s => { s.newScripts.language = language; });
  setAccent = (language: ScriptLanguage, locale: string | undefined): Promise<void> => this.#update(s => {
    if (locale) s.newScripts.accents = { ...s.newScripts.accents, [language]: locale };
    else delete s.newScripts.accents[language];
  });
  setStrictness = (strictness: Strictness): Promise<void> => this.#update(s => { s.newScripts.strictness = strictness; });
  setKeepAudio = (keepAudio: boolean): Promise<void> => this.#update(s => { s.recordings.keepAudio = keepAudio; });
  setClearDeletedAfterDays = (days: number | undefined): Promise<void> => this.#update(s => {
    if (days !== undefined && (!Number.isSafeInteger(days) || days < 0)) throw new Error("Invalid retention.");
    s.recordings.clearDeletedAfterDays = days;
  });
  setProviderOrder = (ids: readonly ProviderID[]): Promise<void> => this.#update(s => { s.ai.providers = providerList(ids); });
  setJudgeDifficulty = (difficulty: JudgeDifficulty): Promise<void> => this.#update(s => { s.ai.judgeDifficulty = difficulty; });
  setOpenRouterModel = (model: string): Promise<void> => this.#update(s => {
    const value = model.trim();
    if (!value || !value.includes("/") || /\s/.test(value)) throw new Error("Invalid model ID.");
    s.ai.openRouterModel = value;
  });
  /** Consent is independent of synced provider priority and of key presence. */
  setAllowedProviders = (ids: readonly ProviderID[]): void => {
    this.#live();
    if (!this.#storage) throw new Error("Could not save AI permission on this device.");
    try { this.#storage.setItem(allowedProvidersStorageKey, JSON.stringify(providerList(ids))); }
    catch { throw new Error("Could not save AI permission on this device."); }
    this.#publish();
  };
  /** Receives the value directly from the input; callers should clear their input after completion. */
  setKey = (provider: ProviderID, value: string | undefined): Promise<void> => {
    const operation = this.#keyQueue.then(async () => {
      this.#live();
      this.#refreshGeneration++;
      try { await this.#backend.setSecret(provider, value?.trim() || undefined); }
      catch (error) {
        const message = messageForError(error);
        throw new Error(message.action === "dismiss" ? message.text : "Could not save the API key on this device. Try again.");
      }
      finally { await this.refresh().catch(() => undefined); }
    });
    this.#keyQueue = operation.catch(() => undefined);
    return operation;
  };
}

const controllers = new WeakMap<Backend, SettingsData>();
export function settingsData(backend: Backend): SettingsData {
  let data = controllers.get(backend);
  if (!data) { data = new SettingsData(backend); controllers.set(backend, data); }
  return data;
}
export function useSettings(): SettingsSnapshot {
  const data = settingsData(useBackend());
  useEffect(() => {
    const refresh = () => { if (!data.getSnapshot().deviceRemoved) void data.refresh().catch(() => undefined); };
    refresh();
    window.addEventListener("focus", refresh);
    window.addEventListener("storage", refresh);
    return () => { window.removeEventListener("focus", refresh); window.removeEventListener("storage", refresh); };
  }, [data]);
  return useSyncExternalStore(data.subscribe, data.getSnapshot, data.getSnapshot);
}
export function useSettingsActions(): SettingsData { return settingsData(useBackend()); }
