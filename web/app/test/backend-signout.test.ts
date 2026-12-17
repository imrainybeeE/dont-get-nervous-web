import "../src/backend/services.ts";
import { IDBFactory } from "fake-indexeddb";
import { afterEach, expect, test, vi } from "vitest";
import { Backend, type BackendOptions } from "../src/backend/Backend.ts";
import { ChatMessage, JudgeExchange, JudgeQuestion } from "../../src/CoachAgent/index.ts";
import { LocalRehearsalCheckpointStore, ManualSessionClock, type RehearsalCheckpoint } from "../../src/Rehearsal/index.ts";
import { TakeMode } from "../../src/RehearsalAnalysis/index.ts";
import { AppSettings, InMemoryRemoteStore, JudgeSession, SecretItem, type RemoteFile } from "../../src/Storage/index.ts";
import { requestResult, type StoreName } from "../../src/Storage/Schema.ts";
import { RecordingJournal } from "../../src/Support/RecordingJournal.ts";
import { FakeIdentity, tokenResponse } from "../../test/GoogleSync/TestSupport.ts";
import { Sample, blobText } from "../../test/Storage/TestSupport.ts";
import { FakeBrowser } from "../../test/SpeechIO/FakeBrowser.ts";
import { chromium, webkit } from "playwright";
import { createServer } from "vite";
import { fileURLToPath } from "node:url";
import { reactAliases } from "../reactAliases.ts";
import { Tokens } from "../../src/GoogleSync/GoogleAuth.ts";

const opened: Backend[] = [];
const config = {clientID: "test.apps.googleusercontent.com"};
const unexpectedFetch: typeof fetch = async () => { throw new Error("Unexpected network request"); };
async function open(options: BackendOptions) {
  const backend = await Backend.open({fetch: unexpectedFetch, ...options});
  opened.push(backend);
  return backend;
}
afterEach(() => {
  for (const backend of opened.splice(0)) backend.close();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

function fakeGoogle(accounts: {email: string; sub: string}[]) {
  const identity = new FakeIdentity(accounts.map((_, i) => tokenResponse("fake-test-grant-" + i)));
  vi.stubGlobal("google", {accounts: {oauth2: identity}});
  const fetch: typeof globalThis.fetch = vi.fn(async (input) => {
    if (String(input) !== "https://openidconnect.googleapis.com/v1/userinfo") throw new Error("Unexpected Drive request");
    const account = accounts.shift();
    if (!account) throw new Error("No fake account");
    return new Response(JSON.stringify({...account, email_verified: true}), {status: 200});
  });
  return {fetch, identity};
}
const A = {email: "a@example.com", sub: "subject-a"};
const B = {email: "b@example.com", sub: "subject-b"};
const C = {email: "c@example.com", sub: "subject-c"};

function gate() {
  let enter!: () => void, release!: () => void;
  const entered = new Promise<void>(resolve => { enter = resolve; });
  const released = new Promise<void>(resolve => { release = resolve; });
  return {entered, release, wait: async () => { enter(); await released; }};
}

/** Real GoogleAuth and GoogleDriveRemoteStore, with isolated fake Drive accounts.
 * Inspect the authenticated destination and multipart payload, never print a grant. */
function driveHarness(grants: {account: typeof A; expires?: number}[]) {
  const identity = new FakeIdentity(grants.map(({expires}, i) => tokenResponse("synthetic-grant-" + i, expires ?? 3600)));
  vi.stubGlobal("google", {accounts: {oauth2: identity}});
  const drives = new Map([A, B, C].map(account => [account.sub, new InMemoryRemoteStore()]));
  const requests: {subject: string; method: string; path: string}[] = [];
  const files = (subject: string) => drives.get(subject)!;
  const wire = (file: RemoteFile) => ({id: file.id, name: file.name, modifiedTime: file.modifiedAt.toISOString(),
    size: String(file.size ?? 0), appProperties: file.properties});
  const json = (value: unknown, status = 200) => new Response(JSON.stringify(value), {status});
  const hooks: {before?: (index: number, path: string, method: string) => Promise<void>;
    afterUpload?: (subject: string) => Promise<number | undefined>} = {};
  const fetch: typeof globalThis.fetch = async (input, init) => {
    const url = new URL(String(input));
    const headers = new Headers(init?.headers);
    const index = grants.findIndex((_, i) => headers.get("Authorization") === "Bearer synthetic-grant-" + i);
    if (index < 0) throw new Error("Unexpected authentication");
    const account = grants[index]!.account;
    const method = init?.method ?? "GET";
    if (url.hostname === "openidconnect.googleapis.com") {
      await hooks.before?.(index, "userinfo", method);
      return json({...account, email_verified: true});
    }
    if (url.hostname !== "www.googleapis.com") throw new Error("Unexpected host");
    const path = url.pathname;
    requests.push({subject: account.sub, method, path});
    await hooks.before?.(index, path, method);
    const remote = files(account.sub);
    if (path.endsWith("/changes/startPageToken")) return json({startPageToken: (await remote.changes(undefined)).nextToken});
    if (path.endsWith("/changes")) {
      const change = await remote.changes(url.searchParams.get("pageToken") ?? undefined);
      return json({newStartPageToken: change.nextToken,
        changes: [...change.changed.map(file => ({fileId: file.id, file: wire(file)})),
          ...change.removedIDs.map(fileId => ({fileId, removed: true}))]});
    }
    if (method === "POST" || method === "PATCH") {
      const body = new TextDecoder().decode(init?.body as Uint8Array);
      const parts = body.split("\r\n\r\n");
      const metadata = JSON.parse(parts[1]!.split("\r\n")[0]!) as {name: string; appProperties: Record<string, string>};
      const payload = parts[2]!.split("\r\n--")[0]!;
      const status = await hooks.afterUpload?.(account.sub);
      if (status && status !== 200) return json({error: {message: "Synthetic failure"}}, status);
      const existing = method === "PATCH" ? await remote.metadata(path.split("/").at(-1)!) : undefined;
      return json(wire(await remote.upload(metadata.name, new TextEncoder().encode(payload), "application/json", metadata.appProperties, existing)));
    }
    if (path.endsWith("/files")) return json({files: (await remote.list()).map(wire)});
    const file = await remote.metadata(path.split("/").at(-1)!);
    if (!file) return json({error: {message: "Missing"}}, 404);
    if (url.searchParams.get("alt") === "media") return new Response(new Uint8Array(await remote.download(file)));
    if (method === "DELETE") { await remote.delete(file); return new Response(null, {status: 204}); }
    return json(wire(file));
  };
  return {fetch, files, requests, hooks, identity};
}

async function seed(backend: Backend, factory: IDBFactory) {
  const {script} = await backend.scripts.create({title: "Student A", body: "Private speech", language: "en"});
  const {detail, report} = Sample.take(script, new Date());
  const take = await backend.takes.save(detail, report, Sample.audioFile("private recording"));
  const thread = await backend.chat.createThread(script.id, "Private coaching");
  await backend.chat.append(ChatMessage.make({role: "user", parts: [{kind: "text", text: "Private question"}]}), thread.id);
  await backend.judges.save(JudgeSession.make({scriptID: script.id, difficulty: "standard",
    exchanges: [JudgeExchange.make({question: JudgeQuestion.make("Private judge question?")})]}));
  await backend.tabEditor.stageDraft(script.id, {body: "Private unsaved draft"});
  await backend.setSecret("claude", "fake-test-ai-key");
  await backend.setSpeechConsent("allowed");
  await AppSettings.setUploadRecordings(backend.database, true);
  const demo = await backend.createRehearsalSession(script.id, TakeMode.fullRun, {demo: true});
  const {recordingSegments: _, ...result} = await demo.finish();
  const checkpoint: RehearsalCheckpoint = {
    version: 1, takeID: result.take.id, phase: "finished", cursor: 0, result,
    recordingFileName: "pending-recording", recordingStretches: 1, finishedRecordingParts: 1,
  };
  const checkpoints = new LocalRehearsalCheckpointStore(factory);
  const journal = new RecordingJournal(factory);
  await checkpoints.save(checkpoint);
  await journal.finalizePart({takeID: checkpoint.takeID, scriptID: script.id,
    startedAt: checkpoint.result.take.startedAt, stretch: 0}, 0, Sample.audioFile("private interrupted voice"));
  return {script, take, thread, checkpoint, checkpoints, journal};
}

test("sign-in claims ownership even before the first sync; keep local survives a fresh facade", async () => {
  const indexedDB = new IDBFactory();
  const {fetch} = fakeGoogle([A, B]);
  const backend = await open({indexedDB, fetch});
  const auth = backend.createGoogleAuth(config);
  await auth.signIn();
  const {script} = await backend.scripts.create({title: "A's speech", body: "Private speech"});
  // A has never called startSync or uploaded anything.
  await backend.signOut(auth);
  await auth.signIn();
  expect(await backend.startSync(auth)).toBeUndefined();
  expect(backend.accountSwitch).toMatchObject({previousAccount: A.email, nextAccount: B.email, status: "choiceRequired"});
  const confirmation = backend.accountSwitch!.confirmation;
  await backend.resolveAccountSwitch("keepLocal", confirmation);
  expect(backend.accountSwitch?.status).toBe("localOnly");
  expect(await backend.syncNow()).toBeUndefined();
  expect(fetch).toHaveBeenCalledTimes(2); // userinfo only
  expect((await backend.scripts.script(script.id))?.script.body).toBe("Private speech");
  backend.close();
  const reopened = await open({indexedDB, fetch});
  const newAuth = reopened.createGoogleAuth(config);
  expect(await reopened.startSync(newAuth)).toBeUndefined();
  expect(reopened.accountSwitch?.status).toBe("localOnly");
  expect(reopened.accountSwitch?.confirmation).toBe(confirmation);
  expect(await reopened.resolveAccountSwitch("move", confirmation)).toBeDefined();
  expect(reopened.accountSwitch).toBeUndefined();
  expect(await reopened.startSync(newAuth)).toBeDefined();
  expect(fetch).toHaveBeenCalledTimes(2);
});

test("an ordinary sign-out keeps records, audio, journals, drafts and AI keys", async () => {
  const indexedDB = new IDBFactory();
  const {fetch} = fakeGoogle([A]);
  const backend = await open({indexedDB, fetch});
  const auth = backend.createGoogleAuth(config);
  await auth.signIn();
  await backend.startSync(auth);
  const data = await seed(backend, indexedDB);
  await backend.signOut(auth);
  expect(backend.syncEngine).toBeUndefined();
  expect(await auth.currentAccount).toBeUndefined();
  expect(await new SecretItem(backend.database, "dontgetnervous.google", "tokens").read()).toBeUndefined();
  expect((await backend.scripts.script(data.script.id))?.script.body).toBe("Private speech");
  expect(await backend.chat.messages(data.thread.id)).toHaveLength(1);
  expect(await backend.judges.sessions(data.script.id)).toHaveLength(1);
  expect(await blobText(await backend.takes.localAudio(data.take.id))).toBe("private recording");
  expect(await data.checkpoints.load()).toHaveLength(1);
  expect(await data.journal.recover()).toHaveLength(1);
  expect(await backend.secrets.readSecret("claude")).toBeDefined();
  expect(await AppSettings.uploadRecordings(backend.database)).toBe(true);
  expect(await backend.database.withContext(["documentDraft"], "readonly", c => c.all("documentDraft"))).toHaveLength(1);
});

test("remove data retires other tabs, drains late capture writes and clears all student data", async () => {
  const indexedDB = new IDBFactory();
  const {fetch} = fakeGoogle([A]);
  const values = new Map<string, string>();
  const documentStorage = {getItem: (key: string) => values.get(key) ?? null,
    removeItem: (key: string) => { values.delete(key); }};
  const backend = await open({indexedDB, fetch, documentStorage});
  const auth = backend.createGoogleAuth(config);
  await auth.signIn();
  await backend.startSync(auth);
  const data = await seed(backend, indexedDB);
  values.set("dgn.documents.v1", JSON.stringify([{id: data.script.id, title: "Private group", tabIDs: [data.script.id]}]));
  const other = await open({indexedDB, clock: new ManualSessionClock(), documentStorage});
  const browser = new FakeBrowser({noAvailabilityAPI: true});
  const session = await other.createRehearsalSession(data.script.id, TakeMode.fullRun, {platform: browser.platform});
  await session.start();
  expect(session.phase).toBe("listening");
  await session.flushCheckpoint();
  expect((await data.checkpoints.load()).some(value => value.takeID === session.takeID)).toBe(true);
  expect(other.secrets.secret("claude")).toBeDefined();
  other.tabEditor.selectTab(data.script.id);
  expect(other.tabEditor.getSnapshot().drafts).toHaveLength(1);
  expect(other.documents.getSnapshot().documents).not.toHaveLength(0);
  await backend.signOutAndRemoveData(auth);
  expect(backend.deviceRemoved).toBe(true);
  expect(other.deviceRemoved).toBe(true);
  expect(other.secrets.secret("claude")).toBeUndefined();
  expect(other.recoveredRehearsals).toEqual([]);
  expect(other.documents.getSnapshot().documents).toEqual([]);
  expect(other.tabEditor.getSnapshot().drafts).toEqual([]);
  expect(other.tabEditor.getSnapshot().active).toBeUndefined();
  await expect(other.scripts.all()).rejects.toThrow();
  // The old capture can settle after the delete but must never write old bytes
  // into a newly created checkpoint or recording-journal database.
  await session.finish();
  expect(await data.checkpoints.load()).toEqual([]);
  expect(await data.journal.recover()).toEqual([]);
  expect(values.has("dgn.documents.v1")).toBe(false);
  const fresh = await open({indexedDB, documentStorage});
  expect(await fresh.scripts.all()).toEqual([]);
  expect(await fresh.chat.messages(data.thread.id)).toEqual([]);
  expect(await fresh.judges.sessions(data.script.id)).toEqual([]);
  expect(await fresh.takes.detail(data.take.id)).toBeUndefined();
  expect(await fresh.takes.localAudio(data.take.id)).toBeUndefined();
  expect(fresh.recoveredRehearsals).toEqual([]);
  expect(await fresh.secrets.readSecret("claude")).toBeUndefined();
  expect(await fresh.createGoogleAuth(config).currentAccount).toBeUndefined();
  expect(await fresh.speechConsent()).toBe("notAsked");
  expect(await AppSettings.uploadRecordings(fresh.database)).toBe(false);
  const stores = Array.from(fresh.database.db.objectStoreNames).filter(name => name !== "documentMigration" && name !== "documentState") as StoreName[];
  const counts = await fresh.database.withContext(stores, "readonly", c =>
    Promise.all(stores.map(name => requestResult(c.transaction.objectStore(name).count()))));
  expect(counts.every(count => count === 0)).toBe(true);
  // An invalidated facade cannot later erase a new student's work.
  await fresh.scripts.create({title: "New student", body: "Fresh work"});
  await expect(other.signOutAndRemoveData()).rejects.toThrow("closed");
  expect(await fresh.scripts.all()).toHaveLength(1);
});

test("clear-account choice erases the old library and a new sign-in starts fresh", async () => {
  const indexedDB = new IDBFactory();
  const {fetch, files, requests} = driveHarness([{account: B}, {account: A}, {account: B}, {account: B}]);
  // B already has a library from another device.
  const bDevice = await open({indexedDB: new IDBFactory(), fetch});
  const bAuth = bDevice.createGoogleAuth(config);
  await bAuth.signIn();
  const {script: own} = await bDevice.scripts.create({title: "B's existing work", body: "B's own speech"});
  await bDevice.startSync(bAuth);
  expect(await bDevice.syncNow()).toMatchObject({pushed: 1, errors: 0});
  bDevice.close();
  const backend = await open({indexedDB, fetch});
  const auth = backend.createGoogleAuth(config);
  await auth.signIn();
  const {script: privateScript} = await backend.scripts.create({title: "A's work", body: "Private speech"});
  await backend.startSync(auth);
  expect(await backend.syncNow()).toMatchObject({pushed: 1, errors: 0});
  const bRequests = requests.filter(request => request.subject === B.sub).length;
  await auth.signIn();
  expect(await backend.startSync(auth)).toBeUndefined();
  expect(requests.filter(request => request.subject === B.sub)).toHaveLength(bRequests);
  await backend.resolveAccountSwitch("clear", backend.accountSwitch!.confirmation);
  expect(backend.deviceRemoved).toBe(true);
  const fresh = await open({indexedDB, fetch});
  const newAuth = fresh.createGoogleAuth(config);
  await newAuth.signIn();
  expect(await fresh.startSync(newAuth)).toBeDefined();
  expect(await fresh.scripts.all()).toEqual([]);
  expect(fresh.accountSwitch).toBeUndefined();
  expect(await fresh.syncNow()).toMatchObject({pulled: 1, errors: 0});
  expect((await fresh.scripts.all()).map(value => value.script.id)).toEqual([own.id]);
  const {script: added} = await fresh.scripts.create({title: "New work from B", body: "B's second speech"});
  expect(await fresh.syncNow()).toMatchObject({pushed: 1, errors: 0});
  expect(files(B.sub).allFiles.map(file => file.properties.id).sort()).toEqual([own.id, added.id].map(id => id.toLowerCase()).sort());
  expect(files(A.sub).allFiles.map(file => file.properties.id)).toEqual([privateScript.id.toLowerCase()]);
});

test.each([200, 401])("a delayed A upload response (%s) cannot resume with B credentials after a concurrent sign-in", async status => {
  const indexedDB = new IDBFactory();
  const {fetch, files, requests, hooks} = driveHarness([{account: A}, {account: B}]);
  const a = await open({indexedDB, fetch}), b = await open({indexedDB, fetch});
  const authA = a.createGoogleAuth(config), authB = b.createGoogleAuth(config);
  await authA.signIn();
  await a.scripts.create({title: "A's private work", body: "Private speech"});
  const old = await a.startSync(authA);
  if (!old) throw new Error("Missing A engine");
  const pause = gate();
  hooks.afterUpload = async subject => {
    if (subject === A.sub) { await pause.wait(); return status; }
    throw new Error("Unexpected B upload");
  };
  const syncing = old.syncNow().then(report => ({report}), error => ({error}));
  try {
    await pause.entered;
    await authB.signIn();
    expect(await b.startSync(authB)).toBeUndefined();
    expect(await b.syncNow()).toBeUndefined();
  } finally { pause.release(); }
  const result = await syncing;
  if ("report" in result) expect(result.report.errors).toBeGreaterThan(0);
  else expect(result.error).toMatchObject({reason: {kind: "notSignedIn"}});
  await expect(old.syncNow()).rejects.toMatchObject({reason: {kind: "notSignedIn"}});
  expect(requests.filter(request => request.subject === B.sub)).toEqual([]);
  expect(files(B.sub).allFiles).toEqual([]);
  expect(requests.filter(request => request.method === "POST")).toHaveLength(1);
});

test.each([false, true])("renewal is isolated from a wrong-subject grant or concurrent sign-in (concurrent=%s)", async concurrent => {
  const indexedDB = new IDBFactory();
  const {fetch, requests, files, hooks} = driveHarness(concurrent
    ? [{account: A}, {account: A}, {account: B}] : [{account: A}, {account: B}]);
  const a = await open({indexedDB, fetch}), b = await open({indexedDB, fetch});
  const authA = a.createGoogleAuth(config), authB = b.createGoogleAuth(config);
  await authA.signIn();
  await a.scripts.create({title: "A's private work", body: "Private speech"});
  const old = await a.startSync(authA);
  if (!old) throw new Error("Missing A engine");
  authA.invalidateAccessToken();
  const pause = gate();
  hooks.before = async (index, path) => { if (index === 1 && path === "userinfo") await pause.wait(); };
  const syncing = old.syncNow().then(report => ({report}), error => ({error}));
  try {
    await pause.entered;
    if (concurrent) {
      await authB.signIn();
      expect(await b.startSync(authB)).toBeUndefined();
    }
  } finally { pause.release(); }
  expect(await syncing).toMatchObject({error: {reason: {kind: concurrent ? "notSignedIn" : "unauthorized"}}});
  expect(requests).toEqual([]);
  expect(files(B.sub).allFiles).toEqual([]);
});

test("first verified sign-in cannot claim unowned legacy records or an orphaned recording journal", async () => {
  for (const orphan of [false, true]) {
    const indexedDB = new IDBFactory();
    const {fetch} = fakeGoogle([B]);
    const backend = await open({indexedDB, fetch});
    if (orphan) {
      await new RecordingJournal(indexedDB).finalizePart({
        takeID: crypto.randomUUID(), scriptID: crypto.randomUUID(), startedAt: new Date(), stretch: 0,
      }, 0, Sample.audioFile("orphaned private audio"));
    } else {
      await backend.scripts.create({title: "Legacy student", body: "Private legacy speech"});
    }
    const auth = backend.createGoogleAuth(config);
    await auth.signIn();
    expect(await backend.startSync(auth)).toBeUndefined();
    expect(backend.accountSwitch).toMatchObject({previousAccount: undefined, nextAccount: B.email, status: "choiceRequired"});
    await backend.resolveAccountSwitch("keepLocal", backend.accountSwitch!.confirmation);
    expect(await backend.syncNow()).toBeUndefined();
    expect(fetch).toHaveBeenCalledTimes(1);
  }
});

test("legacy grants require reconnect and malformed switch choices cannot authorize transfer", async () => {
  const indexedDB = new IDBFactory();
  const {fetch} = fakeGoogle([B]);
  const backend = await open({indexedDB, fetch});
  await backend.scripts.create({title: "Legacy work", body: "Private speech"});
  await new SecretItem(backend.database, "dontgetnervous.google", "tokens").write(Tokens.encode({
    account: {email: A.email}, accessToken: "synthetic-legacy-grant", expiresAt: new Date(Date.now() + 3600000),
  }));
  const auth = backend.createGoogleAuth(config);
  await expect(backend.startSync(auth)).rejects.toMatchObject({reason: {kind: "unauthorized"}});
  expect(await backend.database.withContext(["syncState"], "readonly", c => c.get("syncState", "remoteAccount"))).toBeUndefined();
  await auth.signIn();
  expect(await backend.startSync(auth)).toBeUndefined();
  await expect(backend.resolveAccountSwitch(undefined as unknown as "move", backend.accountSwitch!.confirmation)).rejects.toThrow("Invalid account switch choice");
  await expect(backend.resolveAccountSwitch("move", "")).rejects.toThrow("Account switch changed");
  expect(backend.accountSwitch?.status).toBe("choiceRequired");
  expect(fetch).toHaveBeenCalledTimes(1);
});

test("another tab's sign-in invalidates a stale explicit move", async () => {
  const indexedDB = new IDBFactory();
  const {fetch} = fakeGoogle([A, B, C]);
  const backend = await open({indexedDB, fetch});
  const auth = backend.createGoogleAuth(config);
  await auth.signIn();
  await auth.signIn();
  await backend.startSync(auth);
  const confirmation = backend.accountSwitch!.confirmation;
  const other = await open({indexedDB, fetch});
  const otherAuth = other.createGoogleAuth(config);
  await otherAuth.signIn();
  await expect(backend.resolveAccountSwitch("move", confirmation)).rejects.toMatchObject({reason: {kind: "notSignedIn"}});
  expect(await other.startSync(otherAuth)).toBeUndefined();
  expect(other.accountSwitch).toMatchObject({previousAccount: A.email, nextAccount: C.email, status: "choiceRequired"});
  await expect(other.resolveAccountSwitch("move", confirmation)).rejects.toThrow("Account switch changed");
  // Reopening the first tab's sync state for the now-current C account must
  // not turn the old B dialog into consent to transfer to C.
  expect(await backend.startSync(auth)).toBeUndefined();
  expect(backend.accountSwitch?.nextAccount).toBe(C.email);
  await expect(backend.resolveAccountSwitch("move", confirmation)).rejects.toThrow("Account switch changed");
});

test("an interrupted wipe is completed before a new facade can recover old journals", async () => {
  const indexedDB = new IDBFactory();
  const backend = await open({indexedDB});
  const data = await seed(backend, indexedDB);
  const originalDelete = indexedDB.deleteDatabase.bind(indexedDB);
  const deletion = vi.spyOn(indexedDB, "deleteDatabase").mockImplementation(name => {
    if (name === RecordingJournal.databaseName) throw new Error("Simulated interruption");
    return originalDelete(name);
  });
  await expect(backend.signOutAndRemoveData()).rejects.toThrow("Simulated interruption");
  expect(backend.deviceRemoved).toBe(true);
  expect(await data.journal.recover()).toHaveLength(1);
  expect(await data.checkpoints.load()).toHaveLength(1);
  deletion.mockRestore();
  const fresh = await open({indexedDB});
  expect(await fresh.scripts.all()).toEqual([]);
  expect(fresh.recoveredRehearsals).toEqual([]);
  expect(await data.journal.recover()).toEqual([]);
  expect(await data.checkpoints.load()).toEqual([]);
});

test("a blocked journal deletion holds the wipe and prevents opening a fresh facade", async () => {
  const indexedDB = new IDBFactory();
  const backend = await open({indexedDB});
  await seed(backend, indexedDB);
  const blocker = await requestResult<IDBDatabase>(indexedDB.open(RecordingJournal.databaseName, 1));
  let notify!: () => void;
  const blocked = new Promise<void>(resolve => { notify = resolve; });
  const unsubscribe = backend.subscribe(() => { if (backend.deviceRemovalBlocked) notify(); });
  const wipe = backend.signOutAndRemoveData();
  let fresh: Backend | undefined;
  const opening = open({indexedDB}).then(value => { fresh = value; return value; });
  try {
    await blocked;
    expect(fresh).toBeUndefined();
    expect(backend.deviceRemoved).toBe(true);
  } finally { blocker.close(); unsubscribe(); }
  await wipe;
  expect(backend.deviceRemovalBlocked).toBe(false);
  expect(await (await opening).scripts.all()).toEqual([]);
});

// Run the actual facade in separate pages sharing a real origin, IndexedDB and
// Web Locks. Use the source modules, not the production UI or CSP
// test fixture. No external services or real microphone are involved.
test.each([{name: "Chromium", engine: chromium}, {name: "WebKit", engine: webkit}])("real $name tabs cannot restore private work after an interrupted, blocked wipe", async ({engine}) => {
  const server = await createServer({
    configFile: false, root: fileURLToPath(new URL("../..", import.meta.url)),
    // The app's React-to-Preact aliases: the facade's modules import "react", which a clean install doesn't have.
    logLevel: "error", server: {host: "127.0.0.1", port: 0}, resolve: {alias: reactAliases},
    plugins: [{name: "account-isolation-probe", configureServer(server) {
      server.middlewares.use((request, response, next) => {
        if (request.url !== "/isolation-probe") { next(); return; }
        response.setHeader("Content-Type", "text/html");
        response.end("<!doctype html><title>Account isolation probe</title>");
      });
    }}],
  });
  await server.listen();
  try {
    const address = server.httpServer?.address();
    if (!address || typeof address === "string") throw new Error("Missing probe address");
    const browser = await engine.launch();
    try {
      const context = await browser.newContext();
      const wiping = await context.newPage(), stale = await context.newPage(), fresh = await context.newPage();
      const url = "http://127.0.0.1:" + address.port + "/isolation-probe";
      await Promise.all([wiping.goto(url), stale.goto(url), fresh.goto(url)]);
      const first = await wiping.evaluateHandle(async () => {
        // Run native imports inside the page; Vitest rewrites dynamic imports
        // in the Node test itself to an SSR-only helper.
        const {Backend} = await window.eval("import('/app/src/backend/Backend.ts')") as typeof import("../src/backend/Backend.ts");
        const backend = await Backend.open();
        const {script} = await backend.scripts.create({title: "A's work", body: "Private speech"});
        await backend.setSpeechConsent("allowed");
        await backend.setSecret("claude", "synthetic-browser-key");
        localStorage.setItem("dgn.documents.v1", JSON.stringify([{id: script.id, title: "Private group", tabIDs: [script.id]}]));
        return {backend, id: script.id, done: false};
      });
      const scriptID = await first.evaluate(value => value.id);
      await stale.bringToFront();
      const second = await stale.evaluateHandle(async id => {
        const {Backend} = await window.eval("import('/app/src/backend/Backend.ts')") as typeof import("../src/backend/Backend.ts");
        const {FakeBrowser} = await window.eval("import('/test/SpeechIO/FakeBrowser.ts')") as typeof import("../../test/SpeechIO/FakeBrowser.ts");
        const {RecordingJournal} = await window.eval("import('/src/Support/RecordingJournal.ts')") as typeof import("../../src/Support/RecordingJournal.ts");
        const {LocalRehearsalCheckpointStore} = await window.eval("import('/src/Rehearsal/RehearsalCheckpoint.ts')") as typeof import("../../src/Rehearsal/RehearsalCheckpoint.ts");
        const backend = await Backend.open();
        const fake = new FakeBrowser({noAvailabilityAPI: true});
        const session = await backend.createRehearsalSession(id, undefined, {platform: fake.platform});
        await session.start();
        if (session.phase !== "listening") throw new Error("Probe did not start capture");
        await session.flushCheckpoint();
        const journal = new RecordingJournal(indexedDB);
        await journal.finalizePart({takeID: session.takeID, scriptID: id, startedAt: new Date(), stretch: 0}, 0,
          new Blob(["private stale audio"], {type: "audio/wav"}));
        // Hold a real recorder chunk between Blob conversion and the journal's
        // IDB open. Release it only after the new library has been created.
        let releaseLate!: () => void, notifyLate!: () => void;
        const lateGate = new Promise<void>(resolve => { releaseLate = resolve; });
        const lateEntered = new Promise<void>(resolve => { notifyLate = resolve; });
        const recorder = fake.recorders[0];
        if (!recorder?.ondataavailable) throw new Error("Probe did not start recording");
        const chunk = new Blob(["private delayed audio"], {type: recorder.mimeType});
        const original = chunk.arrayBuffer.bind(chunk);
        Object.defineProperty(chunk, "arrayBuffer", {value: async () => {
          notifyLate();
          await lateGate;
          return original();
        }});
        recorder.ondataavailable({data: chunk});
        await lateEntered;
        const checkpoints = new LocalRehearsalCheckpointStore(indexedDB);
        const blocker = await new Promise<IDBDatabase>((resolve, reject) => {
          const request = indexedDB.open(RecordingJournal.databaseName, 1);
          request.onsuccess = () => resolve(request.result);
          request.onerror = () => reject(request.error);
        });
        return {backend, session, blocker, journal, checkpoints, releaseLate};
      }, scriptID);
      expect(await second.evaluate(async s => ({
        checkpoints: (await s.checkpoints.load()).length, journal: (await s.journal.recover()).length,
      }))).toEqual({checkpoints: 1, journal: 1});
      await first.evaluate(value => {
        void value.backend.signOutAndRemoveData().then(() => {value.done = true;}, () => {});
      });
      await wiping.waitForFunction(value => value.backend.deviceRemovalBlocked, first, {timeout: 10000});
      expect(await first.evaluate(value => value.done)).toBe(false);
      expect(await second.evaluate(s => s.backend.deviceRemoved)).toBe(true);
      expect(await second.evaluate(s => s.backend.documents.getSnapshot().documents.length)).toBe(0);
      const opening = await fresh.evaluateHandle(async () => {
        const {Backend} = await window.eval("import('/app/src/backend/Backend.ts')") as typeof import("../src/backend/Backend.ts");
        const state = {ready: false, task: Backend.open()};
        void state.task.then(() => { state.ready = true; }, () => {});
        return state;
      });
      expect(await opening.evaluate(value => value.ready)).toBe(false);
      // Interrupt the wipe by closing its actual tab while the journal delete
      // is blocked. The persisted intent must make the fresh tab finish it.
      await wiping.close();
      await second.evaluate(s => s.blocker.close());
      const empty = await opening.evaluate(async value => {
        const backend = await value.task;
        return {scripts: (await backend.scripts.all()).length, recovered: backend.recoveredRehearsals.length,
          secret: backend.secrets.secret("claude") === undefined, legacy: localStorage.getItem("dgn.documents.v1")};
      });
      expect(empty).toEqual({scripts: 0, recovered: 0, secret: true, legacy: null});
      const retired = await second.evaluate(async s => {
        s.releaseLate();
        const result = await s.session.finish();
        const rejects = async (operation: () => Promise<unknown>) => {
          try { await operation(); return false; } catch { return true; }
        };
        return {write: await rejects(() => s.backend.scripts.create({title: "Stale", body: "Private speech"})),
          save: await rejects(() => s.backend.saveRehearsal(result)),
          wipe: await rejects(() => s.backend.signOutAndRemoveData()),
          journal: (await s.journal.recover()).length, checkpoints: (await s.checkpoints.load()).length};
      });
      expect(retired).toEqual({write: true, save: true, wipe: true, journal: 0, checkpoints: 0});
      expect(await opening.evaluate(async value => {
        const backend = await value.task;
        await backend.scripts.create({title: "B's work", body: "Fresh work"});
        return (await backend.scripts.all()).length;
      })).toBe(1);
    } finally { await browser.close(); }
  } finally { await server.close(); }
}, 45000);
