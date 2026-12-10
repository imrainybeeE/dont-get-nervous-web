import { expect, test } from "vitest";
import { InMemoryRemoteStore, SyncEngine } from "../../src/Storage/index.ts";
import { Device, Sample } from "./TestSupport.ts";

test("switching Google accounts requires explicit move", async () => {
  const device = await Device.make();
  await device.scripts.create({ title: "Refill", body: Sample.body, language: "en" });
  const driveA = new InMemoryRemoteStore();
  await new SyncEngine({ container: device.container, remote: driveA, audioStore: device.audio, accountID: "a@example.com" }).syncNow();
  expect(driveA.allFiles).toHaveLength(1);
  const driveB = new InMemoryRemoteStore();
  const engine = new SyncEngine({ container: device.container, remote: driveB, audioStore: device.audio, accountID: "b@example.com" });
  await expect(engine.syncNow()).rejects.toMatchObject({reason: {kind: "notSignedIn"}});
  expect(driveB.operations).toEqual([]);
  const state = await engine.prepareAccount();
  expect(state.kind).toBe("accountMismatch");
  if (state.kind !== "accountMismatch") throw new Error("Expected account choice");
  await engine.moveAccount(state.confirmation);
  const report = await engine.syncNow();
  expect(report.pushed).toBe(1);
  expect(driveB.allFiles).toHaveLength(1);
  expect((await engine.syncNow()).pushed).toBe(0);
});
