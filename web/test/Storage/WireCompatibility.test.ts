// Checks the wire format against a fixture of synced files.
import { readFileSync } from "node:fs";
import { expect, test } from "vitest";
import { ChatMessage, ScriptEditProposal } from "../../src/CoachAgent/index.ts";
import { FadeSettings, HintSettings } from "../../src/Memorise/index.ts";
import { TakeDetail, TakeMode, TakeReport } from "../../src/RehearsalAnalysis/index.ts";
import { AppSettings } from "../../src/Storage/AppSettings.ts";
import { InMemoryRemoteStore } from "../../src/Storage/InMemoryRemoteStore.ts";
import { JudgeSession } from "../../src/Storage/JudgeRepository.ts";
import { SettingRecord } from "../../src/Storage/Schema.ts";
import { decodeEnvelope } from "../../src/Storage/SyncDatabase.ts";
import { SyncEngine } from "../../src/Storage/SyncEngine.ts";
import { RecordKind } from "../../src/Storage/SyncedModel.ts";
import { StoredMastery, SyncTime } from "../../src/Storage/Values.ts";
import { asObject, asString, decodeData, decodeJSONBytes, type JSONValue } from "../../src/Support/JSONCoding.ts";
import { Device } from "./TestSupport.ts";

interface FixtureFile {
  name: string;
  properties: Record<string, string>;
  data?: string;
  dataBase64?: string;
}
interface WireFixture {
  remoteFiles: FixtureFile[];
  syncTimeText: { millis: number; text: string }[];
  settingIDs: { key: string; id: string }[];
}
const fixture = JSON.parse(readFileSync(new URL("../../fixtures/wire.json", import.meta.url), "utf8")) as WireFixture;
const records = fixture.remoteFiles.filter((file) => file.properties.kind !== "audio");
const audioFiles = fixture.remoteFiles.filter((file) => file.properties.kind === "audio");

function bytes(file: FixtureFile): Uint8Array {
  if (file.data !== undefined) return new TextEncoder().encode(file.data);
  if (file.dataBase64 !== undefined) return decodeData(file.dataBase64);
  throw new Error(`Missing fixture data: ${file.name}`);
}

async function downloaded() {
  const remote = new InMemoryRemoteStore();
  for (const file of fixture.remoteFiles) {
    await remote.upload(file.name, bytes(file), "application/octet-stream", file.properties, undefined);
  }
  const device = await Device.make(remote);
  expect(await device.sync.syncNow()).toEqual({ pushed: 0, pulled: records.length, conflicts: 0, errors: 0 });
  return { device, remote };
}

function roundTrip<T>(data: JSONValue, codec: { decode(value: JSONValue, path?: string): T; encode(value: T): JSONValue }): void {
  const value = decodeJSONBytes(decodeData(data));
  expect(codec.encode(codec.decode(value))).toEqual(value);
}

test("downloads recorded records and decodes every nested payload", async () => {
  const { device, remote } = await downloaded();
  expect(new Set(records.map((file) => file.properties.kind))).toEqual(new Set(RecordKind.allCases.filter(kind => kind !== "document" && kind !== "documentop")));
  const settingFields = new Map<string, JSONValue>();
  for (const file of records) {
    const original = decodeEnvelope(bytes(file));
    const record = await device.container.withContext([original.kind], "readonly", (context) => context.get(original.kind, original.id));
    expect(record, file.name).toBeDefined();
    if (!record) throw new Error(file.name);
    expect(record.needsUpload).toBe(false);
    expect(record.remoteFileID).toBe(remote.allFiles.find((candidate) => candidate.name === file.name)?.id);
    expect(SyncTime.text(record.updatedAt)).toBe(original.updatedAt);
    expect(record.deletedAt && SyncTime.text(record.deletedAt)).toBe(original.deletedAt);
    expect(RecordKind.model(original.kind).payload(record)).toEqual(original.payload);
    const payload = asObject(asObject(decodeJSONBytes(bytes(file))).payload);
    switch (original.kind) {
      case "script":
      case "thread":
        break;
      case "settings":
        roundTrip(payload.fadeSettingsData!, FadeSettings);
        roundTrip(payload.hintSettingsData!, HintSettings);
        expect(await device.scripts.fadeSettings(original.id)).toEqual(FadeSettings.decode(decodeJSONBytes(decodeData(payload.fadeSettingsData))));
        expect(await device.scripts.hintSettings(original.id)).toEqual(HintSettings.decode(decodeJSONBytes(decodeData(payload.hintSettingsData))));
        expect(await device.scripts.targetDuration(original.id)).toBe(payload.targetDuration);
        break;
      case "take": {
        roundTrip(payload.modeData!, TakeMode);
        roundTrip(payload.detailData!, TakeDetail);
        roundTrip(payload.reportData!, TakeReport);
        expect(await device.takes.detail(original.id)).toEqual(TakeDetail.decode(decodeJSONBytes(decodeData(payload.detailData))));
        expect(await device.takes.report(original.id)).toEqual(TakeReport.decode(decodeJSONBytes(decodeData(payload.reportData))));
        const scriptID = asString(payload.scriptID);
        const active = await device.takes.takes(scriptID);
        const deleted = await device.takes.deletedTakes(scriptID);
        expect(active.some((take) => take.id === original.id)).toBe(original.deletedAt === undefined);
        expect(deleted.some((take) => take.id === original.id)).toBe(original.deletedAt !== undefined);
        break;
      }
      case "message":
        roundTrip(payload.messageData!, ChatMessage);
        expect(await device.chat.messages(asString(payload.threadID))).toContainEqual(ChatMessage.decode(decodeJSONBytes(decodeData(payload.messageData))));
        break;
      case "proposal":
        roundTrip(payload.proposalData!, ScriptEditProposal);
        expect((await device.chat.pending(asString(payload.scriptID))).some((proposal) => proposal.id === original.id)).toBe(payload.statusRaw === "pending");
        break;
      case "mastery":
        roundTrip(payload.masteryData!, StoredMastery);
        expect(await device.scripts.mastery(original.id)).toEqual(StoredMastery.decode(decodeJSONBytes(decodeData(payload.masteryData))).snapshot);
        break;
      case "setting":
        settingFields.set(asString(payload.key), decodeJSONBytes(decodeData(payload.valueData)));
        break;
      case "judge":
        roundTrip(payload.sessionData!, JudgeSession);
        expect(await device.judge.sessions(asString(payload.scriptID))).toContainEqual(JudgeSession.decode(decodeJSONBytes(decodeData(payload.sessionData))));
        break;
    }
  }
  expect(AppSettings.fields(await device.settings.settings())).toEqual(settingFields);
  expect(records.filter((file) => file.properties.deleted === "1")).toHaveLength(1);
  expect(audioFiles).toHaveLength(1);
  for (const file of audioFiles) {
    const takeID = asString(file.properties.id).toUpperCase();
    expect(await device.takes.localAudio(takeID)).toBeUndefined();
    const audio = await device.sync.ensureAudio(takeID);
    expect(new Uint8Array(await audio.arrayBuffer())).toEqual(bytes(file));
    const stored = await device.takes.localAudio(takeID);
    expect(stored).toBeDefined();
    expect(new Uint8Array(await stored!.arrayBuffer())).toEqual(bytes(file));
  }
});

test("reuploads recorded records and audio to a different Drive with identical JSON and metadata", async () => {
  const { device } = await downloaded();
  for (const file of audioFiles) await device.sync.ensureAudio(asString(file.properties.id).toUpperCase());
  const newDrive = new InMemoryRemoteStore();
  const sync = new SyncEngine({ container: device.container, remote: newDrive, audioStore: device.audio, accountID: "new@example.com" });
  const pending = await sync.prepareAccount();
  if (pending.kind !== "accountMismatch") throw new Error("Expected an account switch");
  await sync.moveAccount(pending.confirmation);
  expect(await sync.syncNow()).toEqual({ pushed: fixture.remoteFiles.length, pulled: 0, conflicts: 0, errors: 0 });
  expect(newDrive.allFiles.map((file) => file.name)).toEqual(fixture.remoteFiles.map((file) => file.name));
  for (const file of fixture.remoteFiles) {
    const uploaded = newDrive.allFiles.find((candidate) => candidate.name === file.name);
    expect(uploaded?.properties, file.name).toEqual(file.properties);
    const content = newDrive.content(file.name);
    expect(content, file.name).toBeDefined();
    if (!content) throw new Error(file.name);
    if (file.properties.kind === "audio") {
      expect(content, file.name).toEqual(bytes(file));
    } else {
      expect(decodeJSONBytes(content), file.name).toEqual(decodeJSONBytes(bytes(file)));
    }
  }
});

test("SyncTime matches every recorded timestamp in both directions", () => {
  for (const { millis, text } of fixture.syncTimeText) {
    expect(SyncTime.text(SyncTime.date(millis))).toBe(text);
    const parsed = SyncTime.parse(text);
    expect(parsed).toBeDefined();
    expect(SyncTime.millis(parsed!)).toBe(millis);
  }
});

test("SettingRecord IDs match the recording for every key", () => {
  for (const { key, id } of fixture.settingIDs) expect(SettingRecord.id(key), key).toBe(id);
  expect(new Set(fixture.settingIDs.map(({ key }) => key))).toEqual(new Set(AppSettings.fields(AppSettings.make()).keys()));
});
