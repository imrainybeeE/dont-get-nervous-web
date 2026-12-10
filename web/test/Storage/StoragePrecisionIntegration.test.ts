import { readFileSync } from "node:fs";
import { expect, test } from "vitest";
import { InMemoryRemoteStore } from "../../src/Storage/InMemoryRemoteStore.ts";
import { SyncEngine } from "../../src/Storage/SyncEngine.ts";
import { asObject, decodeData, decodeJSONBytes, encodeData, encodeJSONBytes } from "../../src/Support/JSONCoding.ts";
import { Device } from "./TestSupport.ts";

interface FixtureFile {
  name: string;
  properties: Record<string, string>;
  data?: string;
  dataBase64?: string;
}

test("all six payload dates survive pull and reupload", async () => {
  const fixture = JSON.parse(readFileSync(new URL("../../fixtures/wire.json", import.meta.url), "utf8")) as { remoteFiles: FixtureFile[] };
  const dates = new Map([
    ["script", "createdAt"], ["settings", "archivedAt"], ["take", "startedAt"],
    ["thread", "createdAt"], ["message", "createdAt"], ["judge", "startedAt"],
  ]);
  const seconds = 818600000.123456;
  const remote = new InMemoryRemoteStore();
  const expected = new Map<string, string>();
  const audioIDs: string[] = [];
  for (const file of fixture.remoteFiles) {
    const kind = file.properties.kind!;
    const field = dates.get(kind);
    let data: Uint8Array;
    if (file.data !== undefined) {
      const envelope = asObject(JSON.parse(file.data));
      if (field !== undefined) {
        const payload = asObject(envelope.payload);
        payload[field] = seconds;
        const nestedKey = kind === "take" ? "detailData" : kind === "message" ? "messageData" : kind === "judge" ? "sessionData" : undefined;
        if (nestedKey) {
          const nested = asObject(decodeJSONBytes(decodeData(payload[nestedKey])));
          nested[field] = seconds;
          payload[nestedKey] = encodeData(encodeJSONBytes(nested));
        }
        expected.set(file.name, field);
      }
      data = encodeJSONBytes(envelope);
    } else {
      data = decodeData(file.dataBase64);
      if (kind === "audio") audioIDs.push(file.properties.id!.toUpperCase());
    }
    await remote.upload(file.name, data, "application/octet-stream", file.properties, undefined);
  }
  expect(new Set([...expected.values()])).toEqual(new Set(dates.values()));
  expect(new Set(fixture.remoteFiles.filter((f) => expected.has(f.name)).map((f) => f.properties.kind))).toEqual(new Set(dates.keys()));
  const device = await Device.make(remote);
  expect((await device.sync.syncNow()).errors).toBe(0);
  for (const id of audioIDs) await device.sync.ensureAudio(id);
  const destination = new InMemoryRemoteStore();
  const sync = new SyncEngine({ container: device.container, remote: destination, audioStore: device.audio, accountID: "new@example.com" });
  const pending = await sync.prepareAccount();
  if (pending.kind !== "accountMismatch") throw new Error("Expected an account switch");
  await sync.moveAccount(pending.confirmation);
  expect((await sync.syncNow()).errors).toBe(0);
  for (const [name, field] of expected) {
    const bytes = destination.content(name);
    expect(bytes, name).toBeDefined();
    if (!bytes) throw new Error(name);
    expect(asObject(asObject(decodeJSONBytes(bytes)).payload)[field], name).toBe(seconds);
  }
});
