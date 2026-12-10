// The device secrets store as GoogleAuth's TokenStorage.
import { IDBFactory } from "fake-indexeddb";
import { expect, test } from "vitest";
import { SecretItem } from "../../src/Storage/SecretVault.ts";
import { CoachStore } from "../../src/Storage/Schema.ts";

test("replace writes only over credentials it accepts", async () => {
  const database = await CoachStore.open(new IDBFactory());
  const item = new SecretItem(database, "test-tokens", "google");
  expect(await item.replace(new Uint8Array([2]), (stored) => stored !== undefined)).toBe(false);
  expect(await item.read()).toBeUndefined();
  await item.write(new Uint8Array([1]));
  expect(await item.replace(new Uint8Array([2]), (stored) => stored?.[0] === 1)).toBe(true);
  expect(await item.read()).toEqual(new Uint8Array([2]));
  expect(await item.replace(new Uint8Array([3]), (stored) => stored?.[0] === 1)).toBe(false);
  expect(await item.read()).toEqual(new Uint8Array([2]));
  database.close();
});
