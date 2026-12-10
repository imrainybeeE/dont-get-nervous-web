// A `SyncedModel` value per record kind; the record itself is plain data in its IndexedDB store.
import {
  asNumber, asObject, asString, decodeData, decodeDate, decodeJSONBytes, DecodingError, encodeData, encodeJSONBytes, encodePreciseDate,
  optionalField, requiredField, type JSONObject, type JSONValue,
} from "../Support/JSONCoding.ts";
import { parseUUID, type UUID } from "../Support/UUID.ts";
import { AudioStore } from "./AudioStore.ts";
import { decodeDocument, decodeDocumentOp, encodeDocument, immutableKind, type DocumentPayload, type DocumentOpPayload } from "./DocumentRecords.ts";
import type {
  ChatMessageRecord, ChatThreadRecord, JudgeSessionRecord, MasteryRecord, ProposalRecord, ScriptRecord,
  ScriptSettingsRecord, SettingRecord, StoreRecords, SyncedRecord, TakeRecord,
} from "./Schema.ts";
import { distantPast, SyncTime } from "./Values.ts";

/** The record types that sync. Each becomes one Drive file, `<kind>-<id>.json`. Uploads go in this order: an accepted
 *  proposal goes before the script it edited, so a sync cut short can't leave it pending beside the edited text. */
export type RecordKind = "proposal" | "script" | "settings" | "take" | "thread" | "message" | "mastery" | "setting" | "judge" | "document" | "documentop";

export const RecordKind = {
  allCases: ["proposal", "script", "settings", "take", "thread", "message", "mastery", "setting", "judge", "document", "documentop"] as const,
  /** `RecordKind(rawValue:)`. */
  make(raw: string): RecordKind | undefined {
    return RecordKind.allCases.find((kind) => kind === raw);
  },
  fileName(kind: RecordKind, id: UUID): string {
    return `${kind}-${immutableKind(kind) ? "v1-" : ""}${id.toLowerCase()}.json`;
  },
  model<K extends RecordKind>(kind: K): SyncedModel<StoreRecords[K], Payloads[K]> {
    return models[kind];
  },
};

/** A synced record's fields that travel as `Payload`: a plain copy of everything except the sync bookkeeping. */
export interface SyncedModel<R extends SyncedRecord, P> {
  readonly kind: RecordKind;
  make(id: UUID, payload: P): R;
  payload(record: R): P;
  /** Copies the payload onto the record, in place. */
  apply(record: R, payload: P): void;
  encodePayload(payload: P): JSONObject;
  decodePayload(value: JSONValue, path: string): P;
  /** The recording on this device the record names, if any. */
  localAudioFileName(record: R): string | undefined;
}

/** Marks a local edit: newer than any version seen so far, and waiting for upload. */
export function touch(record: SyncedRecord): void {
  record.updatedAt = SyncTime.stamp(record.updatedAt);
  record.needsUpload = true;
}

// Payloads

export interface ScriptPayload {
  title: string;
  body: string;
  languageRaw: string;
  localeIdentifier: string;
  strictnessRaw: string;
  createdAt: Date;
  createdAtReferenceSeconds?: number | undefined;
}

export interface ScriptSettingsPayload {
  fadeSettingsData?: Uint8Array | undefined;
  hintSettingsData?: Uint8Array | undefined;
  targetDuration?: number | undefined;
  archivedAt?: Date | undefined;
  archivedAtReferenceSeconds?: number | undefined;
}

export interface TakePayload {
  scriptID: UUID;
  revisionRaw: string;
  startedAt: Date;
  startedAtReferenceSeconds?: number | undefined;
  duration: number;
  modeData: Uint8Array;
  detailData: Uint8Array;
  reportData: Uint8Array;
  audioFileName?: string | undefined;
  fromMemory: number;
  accuracy: number;
}

export interface ChatThreadPayload {
  scriptID: UUID;
  title: string;
  createdAt: Date;
  createdAtReferenceSeconds?: number | undefined;
}

export interface ChatMessagePayload {
  threadID: UUID;
  createdAt: Date;
  createdAtReferenceSeconds?: number | undefined;
  messageData: Uint8Array;
}

export interface ProposalPayload {
  scriptID: UUID;
  threadID?: UUID | undefined;
  proposalData: Uint8Array;
  statusRaw: string;
}

export interface MasteryPayload {
  masteryData: Uint8Array;
}

export interface SettingPayload {
  key: string;
  valueData: Uint8Array;
}

export interface JudgeSessionPayload {
  scriptID: UUID;
  startedAt: Date;
  startedAtReferenceSeconds?: number | undefined;
  sessionData: Uint8Array;
}

export interface Payloads {
  proposal: ProposalPayload;
  script: ScriptPayload;
  settings: ScriptSettingsPayload;
  take: TakePayload;
  thread: ChatThreadPayload;
  message: ChatMessagePayload;
  mastery: MasteryPayload;
  setting: SettingPayload;
  judge: JudgeSessionPayload;
  document: DocumentPayload;
  documentop: DocumentOpPayload;
}

function decodeUUID(value: JSONValue, path: string): UUID {
  const id = parseUUID(asString(value, path));
  if (id === undefined) throw new DecodingError(path, "expected a UUID");
  return id;
}

/** Sets `key` unless the value is undefined, as optionals are left out of the wire format. */
function put(object: JSONObject, key: string, value: JSONValue | undefined): JSONObject {
  if (value !== undefined) object[key] = value;
  return object;
}

const sync = { deletedAt: undefined, needsUpload: false, remoteFileID: undefined } as const;

// Conformances

const script: SyncedModel<ScriptRecord, ScriptPayload> = {
  kind: "script",
  make(id, p) {
    const record: ScriptRecord = { id, ...p, sortOrder: 0, updatedAt: distantPast(), ...sync };
    script.apply(record, p);
    return record;
  },
  payload: (r) => ({
    title: r.title, body: r.body, languageRaw: r.languageRaw, localeIdentifier: r.localeIdentifier, strictnessRaw: r.strictnessRaw,
    createdAt: r.createdAt, createdAtReferenceSeconds: r.createdAtReferenceSeconds,
  }),
  apply(r, p) {
    r.title = p.title;
    r.body = p.body;
    r.languageRaw = p.languageRaw;
    r.localeIdentifier = p.localeIdentifier;
    r.strictnessRaw = p.strictnessRaw;
    r.createdAt = p.createdAt;
    r.createdAtReferenceSeconds = p.createdAtReferenceSeconds;
  },
  encodePayload: (p) => ({
    title: p.title, body: p.body, languageRaw: p.languageRaw, localeIdentifier: p.localeIdentifier, strictnessRaw: p.strictnessRaw,
    createdAt: encodePreciseDate(p.createdAt, p.createdAtReferenceSeconds),
  }),
  decodePayload(value, path) {
    const o = asObject(value, path);
    return {
      title: requiredField(o, "title", asString, path),
      body: requiredField(o, "body", asString, path),
      languageRaw: requiredField(o, "languageRaw", asString, path),
      localeIdentifier: requiredField(o, "localeIdentifier", asString, path),
      strictnessRaw: requiredField(o, "strictnessRaw", asString, path),
      createdAt: requiredField(o, "createdAt", decodeDate, path),
      createdAtReferenceSeconds: requiredField(o, "createdAt", asNumber, path),
    };
  },
  localAudioFileName: () => undefined,
};

const settings: SyncedModel<ScriptSettingsRecord, ScriptSettingsPayload> = {
  kind: "settings",
  make(id, p) {
    const record: ScriptSettingsRecord = { id, updatedAt: distantPast(), ...sync };
    settings.apply(record, p);
    return record;
  },
  payload: (r) => ({
    fadeSettingsData: r.fadeSettingsData, hintSettingsData: r.hintSettingsData, targetDuration: r.targetDuration, archivedAt: r.archivedAt, archivedAtReferenceSeconds: r.archivedAtReferenceSeconds,
  }),
  apply(r, p) {
    r.fadeSettingsData = p.fadeSettingsData;
    r.hintSettingsData = p.hintSettingsData;
    r.targetDuration = p.targetDuration;
    r.archivedAt = p.archivedAt;
    r.archivedAtReferenceSeconds = p.archivedAtReferenceSeconds;
  },
  encodePayload(p) {
    const o: JSONObject = {};
    put(o, "fadeSettingsData", p.fadeSettingsData && encodeData(p.fadeSettingsData));
    put(o, "hintSettingsData", p.hintSettingsData && encodeData(p.hintSettingsData));
    put(o, "targetDuration", p.targetDuration);
    return put(o, "archivedAt", p.archivedAt && encodePreciseDate(p.archivedAt, p.archivedAtReferenceSeconds));
  },
  decodePayload(value, path) {
    const o = asObject(value, path);
    return {
      fadeSettingsData: optionalField(o, "fadeSettingsData", decodeData, path),
      hintSettingsData: optionalField(o, "hintSettingsData", decodeData, path),
      targetDuration: optionalField(o, "targetDuration", asNumber, path),
      archivedAt: optionalField(o, "archivedAt", decodeDate, path),
      archivedAtReferenceSeconds: optionalField(o, "archivedAt", asNumber, path),
    };
  },
  localAudioFileName: () => undefined,
};

/** The outer recording reference is authoritative, including for old purged take JSON. */
export function canonicalTakeDetail(data: Uint8Array, name: string | undefined): Uint8Array {
  const detail = asObject(decodeJSONBytes(data));
  if (detail.audioFileName === name) return data;
  if (name === undefined) delete detail.audioFileName;
  else detail.audioFileName = name;
  return encodeJSONBytes(detail);
}

const take: SyncedModel<TakeRecord, TakePayload> = {
  kind: "take",
  make: (id, p) => ({
    id, scriptID: p.scriptID, revisionRaw: p.revisionRaw, startedAt: p.startedAt, startedAtReferenceSeconds: p.startedAtReferenceSeconds, duration: p.duration,
    modeData: p.modeData, detailData: canonicalTakeDetail(p.detailData, p.audioFileName), reportData: p.reportData,
    audioFileName: AudioStore.isValidRecordingName(p.audioFileName, id) ? p.audioFileName : undefined,
    audioRemoteFileID: undefined, fromMemory: p.fromMemory, accuracy: p.accuracy, updatedAt: distantPast(), ...sync,
  }),
  payload: (r) => ({
    scriptID: r.scriptID, revisionRaw: r.revisionRaw, startedAt: r.startedAt, startedAtReferenceSeconds: r.startedAtReferenceSeconds, duration: r.duration, modeData: r.modeData,
    detailData: canonicalTakeDetail(r.detailData, r.audioFileName), reportData: r.reportData, audioFileName: r.audioFileName, fromMemory: r.fromMemory, accuracy: r.accuracy,
  }),
  apply(r, p) {
    r.scriptID = p.scriptID;
    r.revisionRaw = p.revisionRaw;
    r.startedAt = p.startedAt;
    r.startedAtReferenceSeconds = p.startedAtReferenceSeconds;
    r.duration = p.duration;
    r.modeData = p.modeData;
    r.detailData = canonicalTakeDetail(p.detailData, p.audioFileName);
    r.reportData = p.reportData;
    delete r.quarantined;
    const name = AudioStore.isValidRecordingName(p.audioFileName, r.id) ? p.audioFileName : undefined;
    // An ID for a different recording name cannot identify this recording. A deliberate purge retains the old ID
    // until the sync engine has safely removed it from Drive.
    if (name !== undefined && name !== r.audioFileName) r.audioRemoteFileID = undefined;
    r.audioFileName = name;
    r.fromMemory = p.fromMemory;
    r.accuracy = p.accuracy;
  },
  encodePayload: (p) => put({
    scriptID: p.scriptID, revisionRaw: p.revisionRaw, startedAt: encodePreciseDate(p.startedAt, p.startedAtReferenceSeconds), duration: p.duration,
    modeData: encodeData(p.modeData), detailData: encodeData(p.detailData), reportData: encodeData(p.reportData),
    fromMemory: p.fromMemory, accuracy: p.accuracy,
  }, "audioFileName", p.audioFileName),
  decodePayload(value, path) {
    const o = asObject(value, path);
    return {
      scriptID: requiredField(o, "scriptID", decodeUUID, path),
      revisionRaw: requiredField(o, "revisionRaw", asString, path),
      startedAt: requiredField(o, "startedAt", decodeDate, path),
      startedAtReferenceSeconds: requiredField(o, "startedAt", asNumber, path),
      duration: requiredField(o, "duration", asNumber, path),
      modeData: requiredField(o, "modeData", decodeData, path),
      detailData: requiredField(o, "detailData", decodeData, path),
      reportData: requiredField(o, "reportData", decodeData, path),
      audioFileName: optionalField(o, "audioFileName", asString, path),
      fromMemory: requiredField(o, "fromMemory", asNumber, path),
      accuracy: requiredField(o, "accuracy", asNumber, path),
    };
  },
  localAudioFileName: (r) => r.audioFileName,
};

const thread: SyncedModel<ChatThreadRecord, ChatThreadPayload> = {
  kind: "thread",
  make: (id, p) => ({ id, scriptID: p.scriptID, title: p.title, createdAt: p.createdAt, createdAtReferenceSeconds: p.createdAtReferenceSeconds, updatedAt: distantPast(), ...sync }),
  payload: (r) => ({ scriptID: r.scriptID, title: r.title, createdAt: r.createdAt, createdAtReferenceSeconds: r.createdAtReferenceSeconds }),
  apply(r, p) {
    r.scriptID = p.scriptID;
    r.title = p.title;
    r.createdAt = p.createdAt;
    r.createdAtReferenceSeconds = p.createdAtReferenceSeconds;
  },
  encodePayload: (p) => ({ scriptID: p.scriptID, title: p.title, createdAt: encodePreciseDate(p.createdAt, p.createdAtReferenceSeconds) }),
  decodePayload(value, path) {
    const o = asObject(value, path);
    return {
      scriptID: requiredField(o, "scriptID", decodeUUID, path),
      title: requiredField(o, "title", asString, path),
      createdAt: requiredField(o, "createdAt", decodeDate, path),
      createdAtReferenceSeconds: requiredField(o, "createdAt", asNumber, path),
    };
  },
  localAudioFileName: () => undefined,
};

const message: SyncedModel<ChatMessageRecord, ChatMessagePayload> = {
  kind: "message",
  make: (id, p) => ({ id, threadID: p.threadID, createdAt: p.createdAt, createdAtReferenceSeconds: p.createdAtReferenceSeconds, messageData: p.messageData, updatedAt: distantPast(), ...sync }),
  payload: (r) => ({ threadID: r.threadID, createdAt: r.createdAt, createdAtReferenceSeconds: r.createdAtReferenceSeconds, messageData: r.messageData }),
  apply(r, p) {
    r.threadID = p.threadID;
    r.createdAt = p.createdAt;
    r.createdAtReferenceSeconds = p.createdAtReferenceSeconds;
    r.messageData = p.messageData;
  },
  encodePayload: (p) => ({ threadID: p.threadID, createdAt: encodePreciseDate(p.createdAt, p.createdAtReferenceSeconds), messageData: encodeData(p.messageData) }),
  decodePayload(value, path) {
    const o = asObject(value, path);
    return {
      threadID: requiredField(o, "threadID", decodeUUID, path),
      createdAt: requiredField(o, "createdAt", decodeDate, path),
      createdAtReferenceSeconds: requiredField(o, "createdAt", asNumber, path),
      messageData: requiredField(o, "messageData", decodeData, path),
    };
  },
  localAudioFileName: () => undefined,
};

const proposal: SyncedModel<ProposalRecord, ProposalPayload> = {
  kind: "proposal",
  make: (id, p) => ({
    id, scriptID: p.scriptID, threadID: p.threadID, proposalData: p.proposalData, statusRaw: p.statusRaw, updatedAt: distantPast(), ...sync,
  }),
  payload: (r) => ({ scriptID: r.scriptID, threadID: r.threadID, proposalData: r.proposalData, statusRaw: r.statusRaw }),
  apply(r, p) {
    r.scriptID = p.scriptID;
    r.threadID = p.threadID;
    r.proposalData = p.proposalData;
    r.statusRaw = p.statusRaw;
  },
  encodePayload: (p) => put(
    { scriptID: p.scriptID, proposalData: encodeData(p.proposalData), statusRaw: p.statusRaw }, "threadID", p.threadID,
  ),
  decodePayload(value, path) {
    const o = asObject(value, path);
    return {
      scriptID: requiredField(o, "scriptID", decodeUUID, path),
      threadID: optionalField(o, "threadID", decodeUUID, path),
      proposalData: requiredField(o, "proposalData", decodeData, path),
      statusRaw: requiredField(o, "statusRaw", asString, path),
    };
  },
  localAudioFileName: () => undefined,
};

const mastery: SyncedModel<MasteryRecord, MasteryPayload> = {
  kind: "mastery",
  make: (id, p) => ({ id, masteryData: p.masteryData, updatedAt: distantPast(), ...sync }),
  payload: (r) => ({ masteryData: r.masteryData }),
  apply(r, p) {
    r.masteryData = p.masteryData;
  },
  encodePayload: (p) => ({ masteryData: encodeData(p.masteryData) }),
  decodePayload: (value, path) => ({ masteryData: requiredField(asObject(value, path), "masteryData", decodeData, path) }),
  localAudioFileName: () => undefined,
};

const setting: SyncedModel<SettingRecord, SettingPayload> = {
  kind: "setting",
  make: (id, p) => ({ id, key: p.key, valueData: p.valueData, updatedAt: distantPast(), ...sync }),
  payload: (r) => ({ key: r.key, valueData: r.valueData }),
  apply(r, p) {
    r.key = p.key;
    r.valueData = p.valueData;
  },
  encodePayload: (p) => ({ key: p.key, valueData: encodeData(p.valueData) }),
  decodePayload(value, path) {
    const o = asObject(value, path);
    return { key: requiredField(o, "key", asString, path), valueData: requiredField(o, "valueData", decodeData, path) };
  },
  localAudioFileName: () => undefined,
};

const judge: SyncedModel<JudgeSessionRecord, JudgeSessionPayload> = {
  kind: "judge",
  make: (id, p) => ({ id, scriptID: p.scriptID, startedAt: p.startedAt, startedAtReferenceSeconds: p.startedAtReferenceSeconds, sessionData: p.sessionData, updatedAt: distantPast(), ...sync }),
  payload: (r) => ({ scriptID: r.scriptID, startedAt: r.startedAt, startedAtReferenceSeconds: r.startedAtReferenceSeconds, sessionData: r.sessionData }),
  apply(r, p) {
    r.scriptID = p.scriptID;
    r.startedAt = p.startedAt;
    r.startedAtReferenceSeconds = p.startedAtReferenceSeconds;
    r.sessionData = p.sessionData;
  },
  encodePayload: (p) => ({ scriptID: p.scriptID, startedAt: encodePreciseDate(p.startedAt, p.startedAtReferenceSeconds), sessionData: encodeData(p.sessionData) }),
  decodePayload(value, path) {
    const o = asObject(value, path);
    return {
      scriptID: requiredField(o, "scriptID", decodeUUID, path),
      startedAt: requiredField(o, "startedAt", decodeDate, path),
      startedAtReferenceSeconds: requiredField(o, "startedAt", asNumber, path),
      sessionData: requiredField(o, "sessionData", decodeData, path),
    };
  },
  localAudioFileName: () => undefined,
};

const models: { [K in RecordKind]: SyncedModel<StoreRecords[K], Payloads[K]> } = {
  proposal, script, settings, take, thread, message, mastery, setting, judge,
  document: {
    kind: "document",
    make: (id, payload) => ({id, payload, updatedAt: new Date(0), needsUpload: false}),
    payload: r => r.payload,
    apply: () => { throw new Error("Immutable document"); },
    encodePayload: encodeDocument,
    decodePayload: decodeDocument,
    localAudioFileName: () => undefined,
  },
  documentop: {
    kind: "documentop",
    make: (id, payload) => ({id, payload, updatedAt: new Date(0), needsUpload: false}),
    payload: r => r.payload,
    apply: () => { throw new Error("Immutable document operation"); },
    encodePayload: encodeDocument,
    decodePayload: decodeDocumentOp,
    localAudioFileName: () => undefined,
  },
};
