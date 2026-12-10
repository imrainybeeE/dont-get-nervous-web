import { ScriptEditProposal } from "../CoachAgent/index.ts";
import { FadeSettings, HintSettings, type MasterySnapshot } from "../Memorise/index.ts";
import { Script, ScriptDocument, ScriptLanguage, Strictness } from "../ScriptModel/index.ts";
import { comparePreciseDates, encodeJSON } from "../Support/JSONCoding.ts";
import { graphemes } from "../Support/Text.ts";
import type { UUID } from "../Support/UUID.ts";
import { AppSettings, NewScripts } from "./AppSettings.ts";
import { proposalValue } from "./ChatRepository.ts";
import { project, projectionStores } from "./DocumentProjection.ts";
import { ascii } from "./DocumentRecords.ts";
import type { CoachDatabase, Context, MasteryRecord, ScriptRecord, ScriptSettingsRecord } from "./Schema.ts";
import { touch } from "./SyncedModel.ts";
import { distantPast, JSONCoding, StorageError, StoredMastery, SyncTime, type StoredScript } from "./Values.ts";

export class ScriptRepository {
  readonly database: CoachDatabase;

  constructor(database: CoachDatabase) {
    this.database = database;
  }

  /** Anything not given comes from the defaults for new scripts in `AppSettings`, including fade and hint settings. */
  create({ title, body, language, locale, strictness }: {
    title: string; body: string; language?: ScriptLanguage | undefined; locale?: string | undefined; strictness?: Strictness | undefined;
  }): Promise<StoredScript> {
    return this.database.withContext(["setting", "script", "settings", "documentState"], "readwrite", context =>
      this.createIn(context, { title, body, language, locale, strictness }));
  }

  /** Also used by the document repository to commit a new tab and its membership atomically. */
  async createIn(context: Context, { title, body, language, locale, strictness }: {
    title: string; body: string; language?: ScriptLanguage | undefined; locale?: string | undefined; strictness?: Strictness | undefined;
  }, id?: UUID): Promise<StoredScript> {
      const defaults = (await AppSettings.load(context)).newScripts;
      const all = await context.all("script");
      const order = Math.max(-1, ...all.map((record) => record.sortOrder)) + 1;
      const chosenLanguage = language ?? defaults.language;
      const script = Script.make({
        ...(id === undefined ? {} : { id }), title, body, language: chosenLanguage, localeIdentifier: locale ?? NewScripts.locale(defaults, chosenLanguage),
        strictness: strictness ?? defaults.strictness,
      });
      // Standalone scripts also project as documents. Share the durable operation
      // clock so same-millisecond creations retain their order across both APIs.
      const clock = (await context.get("documentState", "clock"))?.value ?? 0;
      const time = Math.max(SyncTime.now().getTime(), clock + 1,
        ...all.map(record => record.createdAt.getTime() + 1));
      const now = new Date(time);
      if (!Number.isFinite(now.getTime())) throw new RangeError("Script creation clock overflow");
      const record: ScriptRecord = {
        id: script.id, title: script.title, body: script.body, languageRaw: script.language,
        localeIdentifier: script.localeIdentifier, strictnessRaw: script.strictness,
        createdAt: now, sortOrder: order, updatedAt: now, needsUpload: true,
      };
      await context.put("script", record);
      await context.put("documentState", {key: "clock", value: time});
      let settings: ScriptSettingsRecord | undefined;
      const customFade = !sameJSON(FadeSettings.encode(defaults.fade), FadeSettings.encode(FadeSettings.default));
      const customHints = !sameJSON(HintSettings.encode(defaults.hints), HintSettings.encode(HintSettings.default));
      if (customFade || customHints) {
        const made: ScriptSettingsRecord = { id: script.id, updatedAt: distantPast(), needsUpload: false };
        if (customFade) made.fadeSettingsData = JSONCoding.encode(FadeSettings.encode(defaults.fade));
        if (customHints) made.hintSettingsData = JSONCoding.encode(HintSettings.encode(defaults.hints));
        touch(made);
        await context.put("settings", made);
        settings = made;
      }
      return stored(record, settings);
  }

  /** Scripts not deleted, in the user's order. */
  all({ includeArchived = false }: { includeArchived?: boolean } = {}): Promise<StoredScript[]> {
    return this.database.withContext(["script", "settings"], "readonly", async (context) => {
      const settings = await allSettings(context);
      return (await context.all("script"))
        .filter((record) => record.deletedAt === undefined)
        .sort((a, b) => a.sortOrder - b.sortOrder || comparePreciseDates(a.createdAt, a.createdAtReferenceSeconds, b.createdAt, b.createdAtReferenceSeconds) || ascii(a.id, b.id))
        .map((record) => stored(record, settings.get(record.id)))
        .filter((script) => includeArchived || script.archivedAt === undefined);
    });
  }

  /** Deleted scripts that can still be restored, most recently deleted first. */
  deleted(): Promise<StoredScript[]> {
    return this.database.withContext(["script", "settings"], "readonly", async (context) => {
      const settings = await allSettings(context);
      return (await context.all("script"))
        .filter((record) => record.deletedAt !== undefined)
        .sort((a, b) => b.deletedAt!.getTime() - a.deletedAt!.getTime() || ascii(a.id, b.id))
        .map((record) => stored(record, settings.get(record.id)));
    });
  }

  /** Any script, including archived and deleted ones. */
  script(id: UUID): Promise<StoredScript | undefined> {
    return this.database.withContext(["script", "settings"], "readonly", async (context) => {
      const record = await context.get("script", id);
      return record && storedIn(record, context);
    });
  }

  /** Changes the given fields. When the text changes, `mastery(scriptID)` moves stored mastery to the new text:
   *  unchanged words keep their history. */
  update(id: UUID, fields: {
    title?: string; body?: string; language?: ScriptLanguage; locale?: string; strictness?: Strictness;
  }): Promise<StoredScript> {
    return this.database.withContext([...projectionStores,"setting"],"readwrite",async context => {
      await requireEditable(context,id);
      return this.updateIn(context,id,fields);
    });
  }

  async updateIn(context: Context, id: UUID, {title,body,language,locale,strictness}: {
    title?: string; body?: string; language?: ScriptLanguage; locale?: string; strictness?: Strictness;
  }): Promise<StoredScript> {
      const record = await context.get("script",id);
      if (!record) throw StorageError.notFound();
      const accents = (await AppSettings.load(context)).newScripts;
      if (title !== undefined) record.title = title;
      if (body !== undefined) record.body = body;
      if (language !== undefined) {
        if (locale === undefined && language !== record.languageRaw) record.localeIdentifier = NewScripts.locale(accents, language);
        record.languageRaw = language;
      }
      if (locale !== undefined) record.localeIdentifier = locale;
      if (strictness !== undefined) record.strictnessRaw = strictness;
      touch(record);
      await context.put("script",record);
      return storedIn(record,context);
  }

  /** Applies a pending coach proposal and marks it accepted, in one save, so it can't apply twice. If the edit is
   *  already in the text (accepted on another device whose proposal hasn't synced yet), it's only marked accepted.
   *  Throws `proposalNotPending` once it was accepted or rejected, and `proposalNoLongerApplies` unless the text it
   *  replaces occurs exactly once in the script now. */
  accept(proposalID: UUID): Promise<StoredScript> {
    return this.database.withContext(["proposal", ...projectionStores], "readwrite", async (context) => {
      const proposalRecord = await context.get("proposal", proposalID);
      if (!proposalRecord || proposalRecord.deletedAt !== undefined) throw StorageError.notFound();
      const proposal = proposalValue(proposalRecord);
      if (proposal.status !== "pending") throw StorageError.proposalNotPending();
      const record = await context.get("script", proposal.scriptID);
      if (!record || record.deletedAt !== undefined) throw StorageError.notFound();
      await requireEditable(context,proposal.scriptID);
      const range = proposal.original === "" ? undefined : rangeOf(record.body, proposal.original);
      if (!range || rangeOf(record.body, proposal.original, range.upperBound) !== undefined) {
        throw StorageError.proposalNoLongerApplies();
      }

      if (!isInsideReplacement(range, proposal, record.body)) {
        record.body = record.body.slice(0, range.lowerBound) + proposal.replacement + record.body.slice(range.upperBound);
        touch(record);
        await context.put("script", record);
      }
      proposal.status = "accepted";
      proposalRecord.proposalData = JSONCoding.encode(ScriptEditProposal.encode(proposal));
      proposalRecord.statusRaw = proposal.status;
      touch(proposalRecord);
      await context.put("proposal", proposalRecord);
      return storedIn(record, context);
    });
  }

  archive(id: UUID): Promise<StoredScript> {
    return this.mutateSettings(id, (settings) => {
      settings.archivedAt = SyncTime.now();
      settings.archivedAtReferenceSeconds = undefined;
    });
  }

  unarchive(id: UUID): Promise<StoredScript> {
    return this.mutateSettings(id, (settings) => {
      settings.archivedAt = undefined;
      settings.archivedAtReferenceSeconds = undefined;
    });
  }

  /** Soft delete: the script and its takes stay stored, and `restore` brings it back. */
  delete(id: UUID): Promise<StoredScript> {
    return this.mutate(id, (record) => {
      record.deletedAt = SyncTime.now();
    });
  }

  restore(id: UUID): Promise<StoredScript> {
    return this.mutate(id, (record) => {
      record.deletedAt = undefined;
    });
  }

  /** Mastery for the script's current text, or undefined if none is stored yet. Mastery saved for an earlier version
   *  of the text, here or on another device, is moved to the current text. */
  async mastery(scriptID: UUID): Promise<MasterySnapshot | undefined> {
    const [record, stored] = await this.database.withContext(["script", "mastery"], "readonly", async (context) => {
      const record = await context.get("script", scriptID);
      if (!record) throw StorageError.notFound();
      return [record, await context.get("mastery", scriptID)] as const;
    });
    if (!stored) return undefined;
    let mastery: StoredMastery;
    try {
      mastery = JSONCoding.decode(StoredMastery.decode, stored.masteryData);
    } catch {
      return undefined;
    }
    return StoredMastery.snapshotFor(mastery, new ScriptDocument(scriptOf(record)));
  }

  /** Seeds or updates legacy snapshot-only history. TakeRepository.save now records rehearsal outcomes atomically;
   *  its evidence must not be replaced by a session's potentially stale snapshot.
   *  Ignored for another revision. Writes only the mastery record, never the script. */
  saveMastery(mastery: MasterySnapshot, scriptID: UUID): Promise<void> {
    return this.database.withContext(["script", "mastery"], "readwrite", async (context) => {
      const record = await context.get("script", scriptID);
      if (!record) throw StorageError.notFound();
      const document = new ScriptDocument(scriptOf(record));
      if (document.revision !== mastery.revision) return;
      const data = JSONCoding.encode(StoredMastery.encode({ snapshot: mastery, tokenTexts: document.tokens.map((token) => token.text) }));
      const stored = await context.get("mastery", scriptID);
      if (stored) {
        const previous = JSONCoding.decode(StoredMastery.decode, stored.masteryData);
        const current = StoredMastery.snapshotFor(previous, document);
        // Existing callers may still submit the session's precomputed snapshot
        // after TakeRepository.save has applied its outcomes atomically.
        if (previous.evidence || (current && current.rounds >= mastery.rounds)) return;
        stored.masteryData = data;
        touch(stored);
        await context.put("mastery", stored);
      } else {
        const made: MasteryRecord = { id: scriptID, masteryData: data, updatedAt: SyncTime.now(), needsUpload: true };
        await context.put("mastery", made);
      }
    });
  }

  fadeSettings(scriptID: UUID): Promise<FadeSettings> {
    return this.readSettings(scriptID, (settings) =>
      settings?.fadeSettingsData ? JSONCoding.decode(FadeSettings.decode, settings.fadeSettingsData) : { ...FadeSettings.default });
  }

  async setFadeSettings(settings: FadeSettings, scriptID: UUID): Promise<void> {
    await this.mutateSettings(scriptID, (record) => {
      record.fadeSettingsData = JSONCoding.encode(FadeSettings.encode(settings));
    });
  }

  hintSettings(scriptID: UUID): Promise<HintSettings> {
    return this.readSettings(scriptID, (settings) =>
      settings?.hintSettingsData ? JSONCoding.decode(HintSettings.decode, settings.hintSettingsData) : { ...HintSettings.default });
  }

  async setHintSettings(settings: HintSettings, scriptID: UUID): Promise<void> {
    await this.mutateSettings(scriptID, (record) => {
      record.hintSettingsData = JSONCoding.encode(HintSettings.encode(settings));
    });
  }

  /** Seconds. */
  targetDuration(scriptID: UUID): Promise<number | undefined> {
    return this.readSettings(scriptID, (settings) => settings?.targetDuration);
  }

  async setTargetDuration(seconds: number | undefined, scriptID: UUID): Promise<void> {
    await this.mutateSettings(scriptID, (record) => {
      record.targetDuration = seconds;
    });
  }

  /** Puts the given scripts in this order. Scripts not listed keep their place value. The order stays on this device. */
  reorder(ids: UUID[]): Promise<void> {
    return this.database.withContext(["script"], "readwrite", async (context) => {
      for (const [index, id] of ids.entries()) {
        const record = await context.get("script", id);
        if (!record) throw StorageError.notFound();
        record.sortOrder = index;
        await context.put("script", record);
      }
    });
  }

  private readSettings<T>(scriptID: UUID, body: (settings: ScriptSettingsRecord | undefined) => T): Promise<T> {
    return this.database.withContext(["script", "settings"], "readonly", async (context) => {
      if (!(await context.get("script", scriptID))) throw StorageError.notFound();
      return body(await context.get("settings", scriptID));
    });
  }

  private mutate(id: UUID, change: (record: ScriptRecord) => void): Promise<StoredScript> {
    return this.database.withContext(["script", "settings"], "readwrite", async (context) => {
      const record = await context.get("script", id);
      if (!record) throw StorageError.notFound();
      change(record);
      touch(record);
      await context.put("script", record);
      return storedIn(record, context);
    });
  }

  /** Writes only the script's settings record, never the script. */
  private mutateSettings(scriptID: UUID, change: (settings: ScriptSettingsRecord) => void): Promise<StoredScript> {
    return this.database.withContext(["script", "settings"], "readwrite", async (context) => {
      const record = await context.get("script", scriptID);
      if (!record) throw StorageError.notFound();
      const settings = await context.get("settings", scriptID) ?? { id: scriptID, updatedAt: distantPast(), needsUpload: false };
      change(settings);
      touch(settings);
      await context.put("settings", settings);
      return stored(record, settings);
    });
  }
}

async function requireEditable(context: Context,id: UUID): Promise<void> {
  const p = await project(context);
  const member = p.members.get(id);
  const owner = p.documents.find(d=>d.view.id===member?.documentID);
  if (!member?.tab || member.tab.deletedAt || member.deletes.length ||
      !owner?.visible || owner.view.recoveryRequired) throw StorageError.notFound();
}

async function storedIn(record: ScriptRecord, context: Context): Promise<StoredScript> {
  return stored(record, await context.get("settings", record.id));
}

async function allSettings(context: Context): Promise<Map<UUID, ScriptSettingsRecord>> {
  const settings = new Map<UUID, ScriptSettingsRecord>();
  for (const record of await context.all("settings")) if (!settings.has(record.id)) settings.set(record.id, record);
  return settings;
}

/** The script a record holds. */
export function scriptOf(record: ScriptRecord): Script {
  return {
    id: record.id, title: record.title, body: record.body,
    language: ScriptLanguage.allCases.find((language) => language === record.languageRaw) ?? "en",
    localeIdentifier: record.localeIdentifier,
    strictness: Strictness.allCases.find((strictness) => strictness === record.strictnessRaw) ?? "verbatim",
  };
}

/** The script a record holds, with its settings. */
export function stored(record: ScriptRecord, settings: ScriptSettingsRecord | undefined): StoredScript {
  return {
    script: scriptOf(record), createdAt: record.createdAt, updatedAt: record.updatedAt, archivedAt: settings?.archivedAt,
    deletedAt: record.deletedAt, sortOrder: record.sortOrder, targetDuration: settings?.targetDuration,
  };
}

function sameJSON(a: Parameters<typeof encodeJSON>[0], b: Parameters<typeof encodeJSON>[0]): boolean {
  return encodeJSON(a) === encodeJSON(b);
}

interface TextRange {
  lowerBound: number;
  upperBound: number;
}

/** A plain substring search: whole characters compared by canonical equivalence, starting at
 *  UTF-16 offset `from` (a grapheme boundary). Returns UTF-16 offsets. */
function rangeOf(text: string, target: string, from = 0): TextRange | undefined {
  const haystack = characters(text.slice(from));
  const needle = characters(target).map((character) => character.normalized);
  if (needle.length === 0) return undefined;
  for (let start = 0; start + needle.length <= haystack.length; start++) {
    if (needle.every((character, offset) => haystack[start + offset]!.normalized === character)) {
      const last = haystack[start + needle.length - 1]!;
      return { lowerBound: from + haystack[start]!.offset, upperBound: from + last.offset + last.length };
    }
  }
  return undefined;
}

function characters(text: string): { normalized: string; offset: number; length: number }[] {
  let offset = 0;
  return graphemes(text).map((character) => {
    const entry = { normalized: character.normalize("NFC"), offset, length: character.length };
    offset += character.length;
    return entry;
  });
}

/** Whether the original's only occurrence sits inside the replacement text, so the edit was applied already. */
function isInsideReplacement(range: TextRange, proposal: ScriptEditProposal, body: string): boolean {
  if (rangeOf(proposal.replacement, proposal.original) === undefined) return false;
  let searchStart = 0;
  for (;;) {
    const found = rangeOf(body, proposal.replacement, searchStart);
    if (!found) return false;
    if (found.lowerBound <= range.lowerBound && range.upperBound <= found.upperBound) return true;
    searchStart = found.lowerBound + (characters(body.slice(found.lowerBound))[0]?.length ?? 1);
  }
}
