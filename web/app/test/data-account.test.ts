import { IDBFactory } from "fake-indexeddb";
import { afterEach, expect, test, vi } from "vitest";
import { GoogleDriveRemoteStore, GoogleTimeoutError } from "../../src/GoogleSync/index.ts";
import { AppSettings, InMemoryRemoteStore, Persistence, RemoteStoreError } from "../../src/Storage/index.ts";
import { FakeIdentity, tokenResponse } from "../../test/GoogleSync/TestSupport.ts";
import { Backend } from "../src/backend/Backend.ts";
import { AccountData } from "../src/data/account.ts";

const config = {clientID: "test.apps.googleusercontent.com"};
const A = {email: "student-a@example.com", sub: "student-a"};
const B = {email: "student-b@example.com", sub: "student-b"};
const C = {email: "student-c@example.com", sub: "student-c"};
const opened: Backend[] = [];

afterEach(() => {
  for (const backend of opened.splice(0)) backend.close();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

function google(accounts: (typeof A)[], drives = new Map<string, InMemoryRemoteStore>()) {
  const identity = new FakeIdentity(accounts.map((_, i) => tokenResponse("synthetic-grant-" + i)));
  vi.stubGlobal("google", {accounts: {oauth2: identity}});
  // Real GoogleAuth and account-binding callbacks, with only the GIS and userinfo transport faked.
  const fetch: typeof globalThis.fetch = async (input) => {
    if (String(input) !== "https://openidconnect.googleapis.com/v1/userinfo") throw new Error("Unexpected network request");
    const account = accounts.shift();
    if (!account) throw new Error("No fake Google account");
    return new Response(JSON.stringify({...account, email_verified: true}));
  };
  const original = GoogleDriveRemoteStore.forCurrentAccount;
  vi.spyOn(GoogleDriveRemoteStore, "forCurrentAccount").mockImplementation(async auth => {
    const {store, account} = await original(auth);
    let remote = drives.get(account.email);
    if (!remote) { remote = new InMemoryRemoteStore(); drives.set(account.email, remote); }
    vi.spyOn(store, "list").mockImplementation(remote.list.bind(remote));
    vi.spyOn(store, "changes").mockImplementation(remote.changes.bind(remote));
    vi.spyOn(store, "metadata").mockImplementation(remote.metadata.bind(remote));
    vi.spyOn(store, "download").mockImplementation(remote.download.bind(remote));
    vi.spyOn(store, "upload").mockImplementation(remote.upload.bind(remote));
    vi.spyOn(store, "delete").mockImplementation(remote.delete.bind(remote));
    return {store, account};
  });
  return {fetch, drives, identity};
}

async function device(fetch: typeof globalThis.fetch, indexedDB = new IDBFactory(), persistence?: Persistence) {
  const backend = await Backend.open({indexedDB, fetch});
  opened.push(backend);
  const account = new AccountData(backend, persistence);
  await account.restore(config);
  await account.refreshSafety();
  return {backend, account, indexedDB};
}

async function createSpeech(backend: Backend) {
  return (await backend.scripts.create({title: "Test speech", body: "Words from memory", language: "en"})).script;
}

function gate() {
  let enter!: () => void, release!: () => void;
  const entered = new Promise<void>(resolve => { enter = resolve; });
  const released = new Promise<void>(resolve => { release = resolve; });
  return {entered, release, wait: async () => { enter(); await released; }};
}

test("signed out, first sign-in, coalesced sync and ordinary sign-out", async () => {
  const fake = google([A]);
  const first = await device(fake.fetch);
  const initial = first.account.getSnapshot();
  expect(initial).toMatchObject({email: undefined, syncEnabled: false, sync: {kind: "idle"}});
  expect(first.account.getSnapshot()).toBe(initial);
  expect(await first.account.syncNow()).toBeUndefined();
  expect(fake.drives.size).toBe(0);
  const changes = vi.fn();
  const unsubscribe = first.account.subscribe(changes);
  await first.account.prepare();
  await first.account.signIn();
  expect(first.account.getSnapshot()).toMatchObject({email: A.email, syncEnabled: true});
  const script = await createSpeech(first.backend);
  const remote = fake.drives.get(A.email)!;
  const upload = gate();
  remote.beforeNext("upload", upload.wait);
  const firstSync = first.account.syncNow();
  expect(first.account.syncNow()).toBe(firstSync);
  await upload.entered;
  expect(first.account.getSnapshot().sync.kind).toBe("syncing");
  upload.release();
  const report = await firstSync;
  expect(report?.pushed).toBeGreaterThan(0);
  expect(first.account.getSnapshot().sync).toEqual({kind: "complete", report});
  expect(changes).toHaveBeenCalled();
  unsubscribe();
  await first.account.signOut();
  expect(first.account.getSnapshot()).toMatchObject({email: undefined, syncEnabled: false, sync: {kind: "idle"}});
  expect((await first.backend.scripts.script(script.id))?.script.body).toBe(script.body);
  expect(await first.account.syncNow()).toBeUndefined();
});

test("second device reports a failed download and clears the exact error after retry", async () => {
  const fake = google([A, A]);
  const first = await device(fake.fetch);
  await first.account.signIn();
  const script = await createSpeech(first.backend);
  expect((await first.account.syncNow())?.errors).toBe(0);
  const remote = fake.drives.get(A.email)!;
  const second = await device(fake.fetch);
  await second.account.signIn();
  remote.beforeNext("download", async () => { throw new GoogleTimeoutError(); });
  const failed = await second.account.syncNow();
  expect(failed?.errors).toBeGreaterThan(0);
  expect(second.account.getSnapshot().sync).toEqual({kind: "error", report: failed});
  expect(second.account.getSnapshot().lastError).toEqual({
    reason: "network", message: "Google Drive isn't responding, your work is saved on this device.",
  });
  const retried = await second.account.syncNow();
  expect(retried?.errors).toBe(0);
  expect(second.account.getSnapshot().sync).toEqual({kind: "complete", report: retried});
  expect(second.account.getSnapshot().lastError).toBeUndefined();
  expect((await second.backend.scripts.script(script.id))?.script.body).toBe(script.body);
});

test("remembered account restores after reopening without another popup", async () => {
  const fake = google([A]);
  const first = await device(fake.fetch);
  await first.account.signIn();
  first.backend.close();
  const second = await device(fake.fetch, first.indexedDB);
  expect(second.account.getSnapshot()).toMatchObject({email: A.email, syncEnabled: true, sync: {kind: "idle"}});
  expect(fake.identity.requests).toHaveLength(1);
});

test("keep local and stale confirmation cannot authorize a different displayed account", async () => {
  const fake = google([A, B, C]);
  const {backend, account} = await device(fake.fetch);
  await account.signIn();
  const script = await createSpeech(backend);
  await account.signIn();
  const displayed = account.getSnapshot().accountSwitch!;
  expect(displayed).toMatchObject({previousAccount: A.email, nextAccount: B.email, status: "choiceRequired"});
  expect(account.getSnapshot().syncEnabled).toBe(false);
  expect(await account.syncNow()).toBeUndefined();
  await account.resolveAccountSwitch("keepLocal", displayed.confirmation);
  expect(account.getSnapshot().accountSwitch).toMatchObject({status: "localOnly"});
  expect(fake.drives.get(B.email)?.allFiles).toHaveLength(0);
  await account.signIn();
  const newer = account.getSnapshot().accountSwitch!;
  expect(newer.nextAccount).toBe(C.email);
  expect(newer.confirmation).not.toBe(displayed.confirmation);
  await expect(account.resolveAccountSwitch("move", displayed.confirmation)).rejects.toThrow("account choice changed");
  expect(account.getSnapshot().lastError?.reason).toBe("accountSwitchChanged");
  expect(account.getSnapshot().accountSwitch).toEqual(newer);
  expect(await account.syncNow()).toBeUndefined();
  expect(fake.drives.get(C.email)?.allFiles).toHaveLength(0);
  expect((await backend.scripts.script(script.id))?.script.body).toBe(script.body);
});

test("explicit move authorizes synchronization to the displayed destination", async () => {
  const fake = google([A, B]);
  const {backend, account} = await device(fake.fetch);
  await account.signIn();
  const script = await createSpeech(backend);
  await account.syncNow();
  await account.signIn();
  const displayed = account.getSnapshot().accountSwitch!;
  expect(displayed).toMatchObject({previousAccount: A.email, nextAccount: B.email});
  await account.resolveAccountSwitch("move", displayed.confirmation);
  expect(account.getSnapshot()).toMatchObject({syncEnabled: true, accountSwitch: undefined});
  expect((await account.syncNow())?.errors).toBe(0);
  expect(fake.drives.get(B.email)?.allFiles.some(file => file.name === "script-" + script.id.toLowerCase() + ".json")).toBe(true);
});

test("clear erases the old library and permits a fresh sign-in to the displayed account", async () => {
  const fake = google([A, B, B]);
  const {backend, account, indexedDB} = await device(fake.fetch);
  await account.signIn();
  await createSpeech(backend);
  await account.signIn();
  const clear = account.getSnapshot().accountSwitch!;
  expect(clear).toMatchObject({previousAccount: A.email, nextAccount: B.email});
  await account.resolveAccountSwitch("clear", clear.confirmation);
  expect(account.getSnapshot()).toMatchObject({deviceRemoved: true, email: undefined, syncEnabled: false, accountSwitch: undefined});
  const fresh = await device(fake.fetch, indexedDB);
  expect(await fresh.backend.scripts.all()).toHaveLength(0);
  await fresh.account.signIn();
  expect(fresh.account.getSnapshot()).toMatchObject({email: B.email, syncEnabled: true, accountSwitch: undefined});
  expect((await fresh.account.syncNow())?.errors).toBe(0);
});

test("sign out and remove data clears local choices and requires a fresh backend", async () => {
  const fake = google([A]);
  const {backend, account, indexedDB} = await device(fake.fetch);
  await account.signIn();
  await createSpeech(backend);
  await account.setUploadRecordings(true);
  await account.setSpeechConsent("allowed");
  await account.signOutAndRemoveData();
  expect(account.getSnapshot()).toMatchObject({deviceRemoved: true, deviceRemovalBlocked: false, operation: undefined,
    email: undefined, uploadRecordings: undefined, speechConsent: undefined});
  const fresh = await device(fake.fetch, indexedDB);
  expect(fresh.account.getSnapshot()).toMatchObject({email: undefined, uploadRecordings: false, speechConsent: "notAsked"});
  expect(await fresh.backend.scripts.all()).toHaveLength(0);
});

test("a blocked removal stays pending until the other IndexedDB connection closes", async () => {
  const fake = google([]);
  const {account, indexedDB} = await device(fake.fetch);
  // Hold an independent IndexedDB connection to prove that blocked removal is surfaced.
  const request = indexedDB.open("dontgetnervous");
  const hold = await new Promise<IDBDatabase>((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
  try {
    const removal = account.signOutAndRemoveData();
    await vi.waitFor(() => expect(account.getSnapshot()).toMatchObject({
      deviceRemoved: true, deviceRemovalBlocked: true, operation: "removing",
      email: undefined, uploadRecordings: undefined, speechConsent: undefined,
    }));
    hold.close();
    await removal;
    expect(account.getSnapshot()).toMatchObject({deviceRemoved: true, deviceRemovalBlocked: false, operation: undefined});
  } finally { hold.close(); }
});

test("local consent, persistence read and explicit request, and backup round trip", async () => {
  const fake = google([A, A]);
  let persisted = false;
  const storage = {
    persisted: vi.fn(async () => persisted),
    persist: vi.fn(async () => { persisted = true; return true; }),
    estimate: vi.fn(async () => ({usage: 25, quota: 100})),
  };
  const first = await device(fake.fetch, new IDBFactory(), new Persistence(storage));
  expect(first.account.getSnapshot()).toMatchObject({uploadRecordings: false, speechConsent: "notAsked",
    persistence: {status: "atRisk", persisted: false, usage: 25, quota: 100}});
  expect(storage.persist).not.toHaveBeenCalled();
  await first.account.setUploadRecordings(true);
  await first.account.setSpeechConsent("allowed");
  expect(first.account.getSnapshot()).toMatchObject({uploadRecordings: true, speechConsent: "allowed"});
  expect(await AppSettings.uploadRecordings(first.backend.database)).toBe(true);
  expect(await first.backend.speechConsent()).toBe("allowed");
  expect(storage.persist).not.toHaveBeenCalled();
  await first.account.requestPersistence();
  expect(storage.persist).toHaveBeenCalledTimes(1);
  expect(first.account.getSnapshot().persistence?.status).toBe("protected");
  await first.account.requestPersistence();
  expect(storage.persist).toHaveBeenCalledTimes(1);
  const script = await createSpeech(first.backend);
  await first.account.signIn();
  const backup = await first.account.exportBackup();
  const second = await device(fake.fetch);
  const imported = await second.account.importBackup(backup);
  expect(imported.inserted).toBeGreaterThan(0);
  expect((await second.backend.scripts.script(script.id))?.script.body).toBe(script.body);
  expect(second.account.getSnapshot()).toMatchObject({email: undefined, uploadRecordings: false, speechConsent: "notAsked"});
  await first.account.setUploadRecordings(false);
  await first.account.setSpeechConsent("onDeviceOnly");
  expect(first.account.getSnapshot()).toMatchObject({uploadRecordings: false, speechConsent: "onDeviceOnly"});
  // The rehearsal consent dialog writes through Backend, so Settings must
  // reflect its decision without a remount or an explicit refresh.
  await first.backend.setSpeechConsent("notAsked");
  await vi.waitFor(() => expect(first.account.getSnapshot().speechConsent).toBe("notAsked"));
});

test("a late failed sync cannot restore the report or error after sign-out", async () => {
  const fake = google([A]);
  const {account} = await device(fake.fetch);
  await account.signIn();
  const remote = fake.drives.get(A.email)!;
  const download = gate();
  remote.beforeNext("changes", async () => {
    await download.wait();
    throw new RemoteStoreError({kind: "network", message: "synthetic sensitive error"});
  });
  const syncing = account.syncNow();
  await download.entered;
  await account.signOut();
  download.release();
  expect(await syncing).toBeUndefined();
  expect(account.getSnapshot()).toMatchObject({email: undefined, syncEnabled: false, sync: {kind: "idle"}, lastError: undefined});
});
