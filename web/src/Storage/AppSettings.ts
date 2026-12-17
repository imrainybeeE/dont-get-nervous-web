import {
  ClaudeProvider, GeminiProvider, JudgeDifficulty, OpenRouterProvider, ProviderID,
  type LanguageModelProvider, type SecretStore,
} from "../CoachAgent/index.ts";
import { FadeSettings, HintSettings } from "../Memorise/index.ts";
import { ScriptLanguage, Strictness } from "../ScriptModel/index.ts";
import {
  asArray, asBool, asInt, asObject, asString, decodeJSONBytes, decodeRawValue, encodeJSON,
  type JSONObject, type JSONValue,
} from "../Support/JSONCoding.ts";
import { requestResult, SettingRecord, type CoachDatabase, type Context } from "./Schema.ts";
import { touch } from "./SyncedModel.ts";
import { distantPast, JSONCoding, splitOnce } from "./Values.ts";
import { SecretItem } from "./SecretVault.ts";
import type { SpeechConsent } from "../Support/LiveCaptureState.ts";

const deviceSettingsService = "dontgetnervous.device-settings";
const uploadRecordingsKey = "uploadRecordings";

function hasRecordingUploadConsent(data: unknown): boolean {
  return data instanceof Uint8Array && data.length === 1 && data[0] === 1;
}

/** Applied when a script is created. Changing them later doesn't change existing scripts. */
export interface NewScripts {
  /** For a script whose language isn't given (a blank new script). */
  language: ScriptLanguage;
  /** Accent per language, keyed by `ScriptLanguage` raw value ("en" → "en-SG"). Others use the language's usual one. */
  accents: Record<string, string>;
  strictness: Strictness;
  fade: FadeSettings;
  hints: HintSettings;
}

export const NewScripts = {
  make: (): NewScripts => ({ language: "en", accents: {}, strictness: "verbatim", fade: { ...FadeSettings.default }, hints: { ...HintSettings.default } }),

  locale(newScripts: NewScripts, language: ScriptLanguage): string {
    const accent = Object.hasOwn(newScripts.accents, language) ? newScripts.accents[language] : undefined;
    return accent === undefined || accent === "" ? ScriptLanguage.defaultLocaleIdentifier(language) : accent;
  },

  encode: (value: NewScripts): JSONObject => ({
    language: value.language, accents: { ...value.accents }, strictness: value.strictness,
    fade: FadeSettings.encode(value.fade), hints: HintSettings.encode(value.hints),
  }),

  /** Each field that is missing or unreadable has its default. */
  decode(value: JSONValue, path = ""): NewScripts {
    const c = asObject(value, path);
    const defaults = NewScripts.make();
    return {
      language: lenient(c, "language", (v) => decodeRawValue(v, ScriptLanguage.allCases), defaults.language),
      accents: lenient(c, "accents", decodeStringDictionary, defaults.accents),
      strictness: lenient(c, "strictness", (v) => decodeRawValue(v, Strictness.allCases), defaults.strictness),
      fade: lenient(c, "fade", FadeSettings.decode, defaults.fade),
      hints: lenient(c, "hints", HintSettings.decode, defaults.hints),
    };
  },
};

export interface Recordings {
  /** When off, the app records nothing and takes are saved without audio. */
  keepAudio: boolean;
  /** Days a deleted take's (or deleted script's) recordings stay before they're cleared from every device.
   *  undefined keeps them; 0 clears them at the next sync. */
  clearDeletedAfterDays?: number | undefined;
}

export const Recordings = {
  make: (): Recordings => ({ keepAudio: true, clearDeletedAfterDays: 30 }),

  /** Recordings deleted on or before this are cleared. */
  clearingCutoff(recordings: Recordings, now: Date): Date | undefined {
    const days = recordings.clearDeletedAfterDays;
    // Date has a smaller range than the wire format. Saturate at its earliest representable instant.
    return days === undefined ? undefined : new Date(Math.max(-8.64e15, now.getTime() - Math.max(days, 0) * 86_400_000));
  },

  /** Writes "never" as null: a missing key reads as the 30-day default. */
  encode: (value: Recordings): JSONObject => ({ keepAudio: value.keepAudio, clearDeletedAfterDays: value.clearDeletedAfterDays ?? null }),

  decode(value: JSONValue, path = ""): Recordings {
    const c = asObject(value, path);
    let clearDeletedAfterDays: number | undefined;
    if (Object.hasOwn(c, "clearDeletedAfterDays")) {
      const days = c.clearDeletedAfterDays;
      clearDeletedAfterDays = days === null || days === undefined ? undefined : attempt(() => asInt(days));
    } else {
      clearDeletedAfterDays = Recordings.make().clearDeletedAfterDays;
    }
    return { keepAudio: lenient(c, "keepAudio", asBool, true), clearDeletedAfterDays };
  },
};

export interface AI {
  /** The AIs the coach and the judge may use, in the order they're tried. One without a key is skipped. The app offers
   *  Claude and Gemini; OpenRouter is kept for the command-line coach (CoachCLI) and for settings older devices wrote. */
  providers: ProviderID[];
  /** The free model the coach and judge ask first; OpenRouter falls back to its backups when it is busy. */
  openRouterModel: string;
  judgeDifficulty: JudgeDifficulty;
}

export const AI = {
  make: (): AI => ({ providers: ["claude", "gemini", "openRouter"], openRouterModel: OpenRouterProvider.recommended, judgeDifficulty: "standard" }),

  /** The providers to give `ProviderRouter`, in this order, each reading its key from `secrets` when it's used.
   *  `fetch` is injectable for tests. */
  makeProviders(ai: AI, secrets: SecretStore, fetch: typeof globalThis.fetch = globalThis.fetch): LanguageModelProvider[] {
    return ai.providers.map((id): LanguageModelProvider => {
      const apiKey = () => secrets.readSecret(id);
      switch (id) {
        case "openRouter": return OpenRouterProvider.make({ apiKey, model: ai.openRouterModel, fallbacks: OpenRouterProvider.backups, fetch });
        case "claude": return ClaudeProvider.make({ apiKey, fetch });
        case "gemini": return GeminiProvider.make({ apiKey, fetch });
      }
    });
  },

  encode: (value: AI): JSONObject => ({ providers: [...value.providers], openRouterModel: value.openRouterModel, judgeDifficulty: value.judgeDifficulty }),

  decode(value: JSONValue, path = ""): AI {
    const c = asObject(value, path);
    const defaults = AI.make();
    const names = !Object.hasOwn(c, "providers") || c.providers === undefined || c.providers === null
      ? undefined
      : attempt(() => asArray(c.providers).map((name) => asString(name)));
    let providers = defaults.providers;
    if (names !== undefined) {
      providers = [];
      for (const name of names) {
        const id = ProviderID.allCases.find((known) => known === name);
        if (id !== undefined && !providers.includes(id)) providers.push(id);
      }
    }
    return {
      providers,
      openRouterModel: lenient(c, "openRouterModel", asString, defaults.openRouterModel),
      judgeDifficulty: lenient(c, "judgeDifficulty", JudgeDifficulty.decode, defaults.judgeDifficulty),
    };
  },
};

/** App-wide settings, synced to every device one setting at a time ("<group>.<field>", each a `SettingRecord`). A
 *  setting that was never changed, or can't be read, has its default, so settings from an older or newer version load. */
export interface AppSettings {
  newScripts: NewScripts;
  recordings: Recordings;
  ai: AI;
}

export const AppSettings = {
  NewScripts, Recordings, AI,

  /** Separate device-only setting, deliberately absent from encode(), fields() and sync. */
  async speechConsent(database: CoachDatabase): Promise<SpeechConsent> {
    const data = await new SecretItem(database, "dontgetnervous.device-settings", "speechConsent").read();
    const value = data && new TextDecoder().decode(data);
    return value === "allowed" || value === "onDeviceOnly" ? value : "notAsked";
  },

  async setSpeechConsent(database: CoachDatabase, value: SpeechConsent): Promise<void> {
    const item = new SecretItem(database, "dontgetnervous.device-settings", "speechConsent");
    if (value === "notAsked") await item.delete();
    else await item.write(new TextEncoder().encode(value));
  },

  /** Uploading voice recordings requires separate consent on this device.
   * Missing or unrecognized values (including databases from older versions) mean off.
   * Like speechConsent, this does not change the synced settings format or schema. */
  async uploadRecordings(database: CoachDatabase): Promise<boolean> {
    const data = await new SecretItem(database, deviceSettingsService, uploadRecordingsKey).read();
    return hasRecordingUploadConsent(data);
  },

  /** The same consent check inside a caller's transaction, for upload admission. */
  async uploadRecordingsInContext(context: Context): Promise<boolean> {
    const data = await requestResult<unknown>(context.transaction.objectStore("secrets").get([deviceSettingsService, uploadRecordingsKey]));
    return hasRecordingUploadConsent(data);
  },

  async setUploadRecordings(database: CoachDatabase, enabled: boolean): Promise<void> {
    const item = new SecretItem(database, deviceSettingsService, uploadRecordingsKey);
    if (enabled === true) await item.write(Uint8Array.of(1));
    else await item.delete();
  },

  make: (): AppSettings => ({ newScripts: NewScripts.make(), recordings: Recordings.make(), ai: AI.make() }),

  encode: (value: AppSettings): JSONObject => ({
    newScripts: NewScripts.encode(value.newScripts), recordings: Recordings.encode(value.recordings), ai: AI.encode(value.ai),
  }),

  decode(value: JSONValue, path = ""): AppSettings {
    const c = asObject(value, path);
    return {
      newScripts: lenient(c, "newScripts", NewScripts.decode, NewScripts.make()),
      recordings: lenient(c, "recordings", Recordings.decode, Recordings.make()),
      ai: lenient(c, "ai", AI.decode, AI.make()),
    };
  },

  equals: (a: AppSettings, b: AppSettings): boolean => encodeJSON(AppSettings.encode(a)) === encodeJSON(AppSettings.encode(b)),

  /** The stored settings over the defaults. Reads the "setting" store of `context`. */
  async load(context: Context): Promise<AppSettings> {
    const records = (await context.all("setting")).filter((record) => record.deletedAt === undefined);
    if (records.length === 0) return AppSettings.make();
    const fields = AppSettings.fields(AppSettings.make());
    for (const record of records) {
      const value = attempt(() => decodeJSONBytes(record.valueData));
      if (value !== undefined) fields.set(record.key, value);
    }
    return attempt(() => AppSettings.fromFields(fields)) ?? AppSettings.make();
  },

  /** Each setting as "<group>.<field>" → its JSON value. */
  fields(settings: AppSettings): Map<string, JSONValue> {
    const fields = new Map<string, JSONValue>();
    for (const [group, values] of Object.entries(AppSettings.encode(settings))) {
      if (typeof values !== "object" || values === null || Array.isArray(values)) continue;
      for (const [field, value] of Object.entries(values)) fields.set(`${group}.${field}`, value);
    }
    return fields;
  },

  /** Builds settings from decoded fields. */
  fromFields(fields: Map<string, JSONValue>): AppSettings {
    const groups: Record<string, JSONObject> = Object.create(null);
    for (const [key, value] of fields) {
      const parts = splitOnce(key, ".");
      if (parts.length !== 2) continue;
      (groups[parts[0]!] ??= Object.create(null))[parts[1]!] = value;
    }
    return JSONCoding.decode(AppSettings.decode, JSONCoding.encode(groups));
  },
};

/** A field that is missing or unreadable falls back to `value`. */
function lenient<T>(object: JSONObject, key: string, decode: (value: JSONValue, path: string) => T, value: T): T {
  const field = Object.hasOwn(object, key) ? object[key] : undefined;
  if (field === undefined || field === null) return value;
  return attempt(() => decode(field, key)) ?? value;
}

function attempt<T>(body: () => T): T | undefined {
  try {
    return body();
  } catch {
    return undefined;
  }
}

function decodeStringDictionary(value: JSONValue, path: string): Record<string, string> {
  const result: Record<string, string> = Object.create(null);
  for (const [key, text] of Object.entries(asObject(value, path))) result[key] = asString(text, `${path}.${key}`);
  return result;
}

/** `SettingsRepository` reads and changes the settings. */
export class SettingsRepository {
  readonly database: CoachDatabase;

  constructor(database: CoachDatabase) {
    this.database = database;
  }

  settings(): Promise<AppSettings> {
    return this.database.withContext(["setting"], "readonly", (context) => AppSettings.load(context));
  }

  /** Changes the settings. Only the settings that changed are stored and queued for sync. */
  update(change: (settings: AppSettings) => void): Promise<AppSettings> {
    return this.database.withContext(["setting"], "readwrite", async (context) => {
      const settings = await AppSettings.load(context);
      const before = AppSettings.fields(settings);
      change(settings);
      for (const [key, value] of AppSettings.fields(settings)) {
        const previous = before.get(key);
        if (previous !== undefined && encodeJSON(previous) === encodeJSON(value)) continue;
        const data = JSONCoding.encode(value);
        const id = SettingRecord.id(key);
        const record = await context.get("setting", id);
        if (record) {
          record.valueData = data;
          record.deletedAt = undefined;
          touch(record);
          await context.put("setting", record);
        } else {
          const made: SettingRecord = { id, key, valueData: data, updatedAt: distantPast(), needsUpload: false };
          touch(made);
          await context.put("setting", made);
        }
      }
      return AppSettings.load(context);
    });
  }
}
