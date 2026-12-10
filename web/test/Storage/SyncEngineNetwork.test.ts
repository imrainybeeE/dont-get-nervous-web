import { expect, test } from "vitest";
import { GoogleTimeoutError } from "../../src/GoogleSync/index.ts";
import { InMemoryRemoteStore, RemoteStoreError, SyncEngine } from "../../src/Storage/index.ts";
import { Device } from "./TestSupport.ts";

const timeout = new GoogleTimeoutError();
const message = "Google Drive isn't responding, your work is saved on this device.";

test("file failures retain the Drive timeout reason and successful retries clear it", async () => {
  const remote = new InMemoryRemoteStore();
  const a = await Device.make(remote), b = await Device.make(remote);
  await a.scripts.create({title:"Speech",body:"Good morning.",language:"en"});
  remote.beforeNext("upload",async()=>{throw timeout;});
  expect((await a.sync.syncNow()).errors).toBe(1);
  expect(a.sync.networkErrors).toEqual([message]);
  expect((await a.sync.syncNow()).errors).toBe(0);
  expect(a.sync.networkErrors).toEqual([]);
  remote.beforeNext("download",async()=>{throw timeout;});
  expect((await b.sync.syncNow()).errors).toBe(1);
  expect(b.sync.networkErrors).toEqual([message]);
  expect((await b.sync.syncNow()).errors).toBe(0);
  expect(b.sync.networkErrors).toEqual([]);
});

test("a failed changes feed still rejects and exposes its network reason", async () => {
  const remote = new InMemoryRemoteStore(), device = await Device.make(remote);
  remote.failAll(new RemoteStoreError({kind:"network",message:"Offline"}));
  await expect(device.sync.syncNow()).rejects.toMatchObject({reason:{kind:"network"}});
  expect(device.sync.networkErrors).toEqual(["Offline"]);
  remote.failAll(undefined);
  await device.sync.syncNow();
  expect(device.sync.networkErrors).toEqual([]);
});

test("a later local lock failure clears the previous attempt's network message", async () => {
  const remote = new InMemoryRemoteStore(), device = await Device.make(remote);
  let failLock = false;
  const sync = new SyncEngine({
    container:device.container,remote,audioStore:device.audio,accountID:"student@example.com",
    lock:{async run<T>(body:()=>Promise<T>) {
      if (failLock) throw new Error("Local lock unavailable");
      return body();
    }},
  });
  remote.failAll(timeout);
  await expect(sync.syncNow()).rejects.toBeInstanceOf(GoogleTimeoutError);
  expect(sync.networkErrors).toEqual([message]);
  failLock = true;
  await expect(sync.syncNow()).rejects.toThrow("Local lock unavailable");
  expect(sync.networkErrors).toEqual([]);
});
