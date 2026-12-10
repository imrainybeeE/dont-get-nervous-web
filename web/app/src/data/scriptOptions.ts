import { useMemo, useSyncExternalStore } from "react";
import { FadeSettings, HintSettings } from "../../../src/Memorise/index.ts";
import { ScriptLanguage, Strictness } from "../../../src/ScriptModel/index.ts";
import { DocumentError, NewScripts, StorageError } from "../../../src/Storage/index.ts";
import { parseUUID } from "../../../src/Support/UUID.ts";
import type { Backend } from "../backend/Backend.ts";
import { useBackend } from "../backend/BackendContext.tsx";
import { messageForError, type StudentMessage } from "./messages.ts";

export type { FadeSettings, HintSettings, ScriptLanguage, Strictness };
export interface ScriptOptionValues {
  fade: FadeSettings;
  hints: HintSettings;
  targetDuration: number | undefined;
  strictness: Strictness;
  language: ScriptLanguage;
  accent: string;
}
export type ScriptOptionKey = keyof ScriptOptionValues;
export interface OptionValue<T> {
  readonly value: Readonly<T>;
  /** Current new-script default (no target for targetDuration). Reset copies this value. */
  readonly defaultValue: Readonly<T>;
  /** Equality only: neither provenance nor a promise to follow later defaults. */
  readonly matchesDefault: boolean;
}
export type ScriptOptions = { readonly [K in ScriptOptionKey]: OptionValue<ScriptOptionValues[K]> };
export class InvalidScriptOption extends Error {
  readonly reason = "invalidOption";
  readonly option: ScriptOptionKey;
  constructor(option: ScriptOptionKey) { super("Choose a valid value for this option."); this.option = option; }
}
export type ScriptOptionError = DocumentError | StorageError | InvalidScriptOption;
export function scriptOptionMessage(error: ScriptOptionError): StudentMessage {
  return error instanceof InvalidScriptOption
    ? { text: error.message, fix: "Check the value and try again.", action: "dismiss" }
    : messageForError(error);
}
export type ScriptOptionResult<T> = { ok: true; value: T } | { ok: false; error: ScriptOptionError };
export interface ScriptOptionsSnapshot {
  readonly options: ScriptOptions | undefined;
  readonly loading: boolean;
  readonly error: ScriptOptionError | undefined;
  readonly message: StudentMessage | undefined;
}

function failure(error: unknown): ScriptOptionError {
  return error instanceof DocumentError || error instanceof StorageError || error instanceof InvalidScriptOption ? error : new DocumentError("persistenceFailed");
}
function option<T>(value: T, defaultValue: T): OptionValue<T> {
  return Object.freeze({ value, defaultValue, matchesDefault: JSON.stringify(value) === JSON.stringify(defaultValue) });
}
function invalid(key: ScriptOptionKey): never { throw new InvalidScriptOption(key); }

export class ScriptOptionsController {
  #state: ScriptOptionsSnapshot = { options: undefined, loading: true, error: undefined, message: undefined };
  #listeners = new Set<() => void>();
  #unsubscribe: (() => void) | undefined;
  #generation = 0;
  #queue: Promise<unknown> = Promise.resolve();

  readonly backend: Backend;
  readonly scriptID: string;
  constructor(backend: Backend, scriptID: string) { this.backend = backend; this.scriptID = parseUUID(scriptID) ?? scriptID; }
  getSnapshot = (): ScriptOptionsSnapshot => this.#state;
  subscribe = (listener: () => void): (() => void) => {
    this.#listeners.add(listener);
    if (!this.#unsubscribe) {
      const a = this.backend.subscribe(() => { void this.refresh(); });
      const b = this.backend.database.subscribeDocuments(() => { void this.refresh(); });
      this.#unsubscribe = () => { a(); b(); };
      void this.refresh();
    }
    return () => {
      this.#listeners.delete(listener);
      if (!this.#listeners.size) { this.#unsubscribe?.(); this.#unsubscribe = undefined; }
    };
  };
  #publish(state: ScriptOptionsSnapshot): void {
    this.#state = Object.freeze(state);
    for (const listener of [...this.#listeners]) listener();
  }
  async #read(): Promise<ScriptOptions> {
    if (this.backend.deviceRemoved) throw StorageError.notFound();
    const { scripts, documents, settings } = this.backend;
    const tab = await documents.getTab(this.scriptID);
    if (!tab) throw StorageError.notFound();
    const id = tab.tab.script.id;
    const [fade, hints, duration, app] = await Promise.all([
      scripts.fadeSettings(id), scripts.hintSettings(id), scripts.targetDuration(id), settings.settings(),
    ]);
    if (this.backend.deviceRemoved) throw StorageError.notFound();
    const s = tab.tab.script, defaults = app.newScripts;
    // NewScripts defaults are copied at creation. A matching value may have
    // been explicitly set, copied or reset; none of these follows future defaults.
    // Live inheritance would require durable per-option override state in the
    // script/settings records and repository resolution against AppSettings.
    return Object.freeze({
      fade: option(Object.freeze(fade), Object.freeze(defaults.fade)),
      hints: option(Object.freeze(hints), Object.freeze(defaults.hints)),
      targetDuration: option(duration, undefined),
      strictness: option(s.strictness, defaults.strictness),
      language: option(s.language, defaults.language),
      accent: option(s.localeIdentifier, NewScripts.locale(defaults, s.language)),
    });
  }
  refresh = async (): Promise<ScriptOptionResult<ScriptOptions>> => {
    const generation = ++this.#generation;
    try {
      const options = await this.#read();
      if (generation === this.#generation) this.#publish({ options, loading: false, error: undefined, message: undefined });
      return { ok: true, value: options };
    } catch (cause) {
      const error = failure(cause);
      if (generation === this.#generation) this.#publish({ options: undefined, loading: false, error, message: scriptOptionMessage(error) });
      return { ok: false, error };
    }
  };
  #change(action: (options: ScriptOptions) => Promise<unknown>): Promise<ScriptOptionResult<ScriptOptions>> {
    const task = this.#queue.then(async (): Promise<ScriptOptionResult<ScriptOptions>> => {
      try { await action(await this.#read()); return await this.refresh(); }
      catch (cause) { return { ok: false, error: failure(cause) }; }
    });
    this.#queue = task;
    return task;
  }
  #write<K extends ScriptOptionKey>(key: K, value: ScriptOptionValues[K]): Promise<unknown> {
    const repo = this.backend.scripts, id = this.scriptID;
    switch (key) {
      case "fade": {
        const fade = value as FadeSettings;
        if (![fade.cleanRoundsToInitial, fade.cleanRoundsToHidden].every(n => Number.isSafeInteger(n) && n >= 0)) invalid(key);
        return repo.setFadeSettings(FadeSettings.decode(FadeSettings.encode(fade)), id);
      }
      case "hints": {
        const hints = value as HintSettings;
        if (![hints.initialDelay, hints.fullDelay, hints.sentenceEndMultiplier].every(n => Number.isFinite(n) && n >= 0)) invalid(key);
        return repo.setHintSettings(HintSettings.decode(HintSettings.encode(hints)), id);
      }
      case "targetDuration": {
        const seconds = value as number | undefined;
        if (seconds !== undefined && (!Number.isFinite(seconds) || seconds <= 0)) invalid(key);
        return repo.setTargetDuration(seconds, id);
      }
      case "strictness": {
        const strictness = value as Strictness;
        if (!Strictness.allCases.includes(strictness)) invalid(key);
        return repo.update(id, { strictness });
      }
      case "language": {
        const language = value as ScriptLanguage;
        if (!ScriptLanguage.allCases.includes(language)) invalid(key);
        return repo.update(id, { language });
      }
      case "accent": {
        const locale = value as string;
        if (typeof locale !== "string" || !locale.trim()) invalid(key);
        // Recognition locale is a BCP 47 tag; let the browser decide which accents it supports.
        try { new Intl.Locale(locale); } catch { invalid(key); }
        return repo.update(id, { locale });
      }
    }
  }
  set = <K extends ScriptOptionKey>(key: K, value: ScriptOptionValues[K]): Promise<ScriptOptionResult<ScriptOptions>> =>
    this.#change(() => this.#write(key, value));
  /** Copy the current default, not a persistent inheritance setting. */
  reset = (key: ScriptOptionKey): Promise<ScriptOptionResult<ScriptOptions>> =>
    this.#change(options => this.#write(key, options[key].defaultValue));
  setFade = (fields: Partial<FadeSettings>): Promise<ScriptOptionResult<ScriptOptions>> =>
    this.#change(options => this.#write("fade", { ...options.fade.value, ...fields }));
  setHints = (fields: Partial<HintSettings>): Promise<ScriptOptionResult<ScriptOptions>> =>
    this.#change(options => this.#write("hints", { ...options.hints.value, ...fields }));
}

export function useScriptOptions(scriptID: string): { controller: ScriptOptionsController; state: ScriptOptionsSnapshot } {
  const backend = useBackend();
  const controller = useMemo(() => new ScriptOptionsController(backend, scriptID), [backend, scriptID]);
  const state = useSyncExternalStore(controller.subscribe, controller.getSnapshot, controller.getSnapshot);
  return { controller, state };
}
