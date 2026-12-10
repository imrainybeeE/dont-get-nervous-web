import { IDBFactory } from "fake-indexeddb";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { Backend } from "../src/backend/Backend.ts";
import { CoachStore, requestResult } from "../../src/Storage/Schema.ts";

// These exercise multiple real IndexedDB connections; allow for CPU contention in the full suite.
vi.setConfig({testTimeout:30_000});

const opened: Backend[] = [];
let indexedDB: IDBFactory;
let values: Map<string, string>;
beforeEach(() => {
  indexedDB = new IDBFactory();
  values = new Map();
  vi.stubGlobal("localStorage", {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => values.set(key, value),
  });
});
afterEach(() => {
  for (const backend of opened.splice(0)) backend.close();
  vi.unstubAllGlobals();
});
async function open(): Promise<Backend> {
  const backend = await Backend.open({ indexedDB });
  opened.push(backend);
  return backend;
}

test("separate browser connections preserve both document identities and titles", async () => {
  const a = await open();
  const b = await open();
  const first = await a.documents.create({ title: "First", body: "First body" });
  const second = await b.documents.create({ title: "Second", body: "Second body" });
  const reopened = await open();
  expect((await reopened.documents.list()).map(d => [d.id, d.title]).sort()).toEqual(
    [[first.id, "First"], [second.id, "Second"]].sort(),
  );
}, 30_000);

test("concurrent first edits have one owner and one document", async () => {
  const a = await open();
  const legacy = await a.scripts.create({ title: "Legacy", body: "Original" });
  const id = legacy.script.id;
  const [x, y] = await Promise.all([
    a.documents.addTab(id, { title: "A" }), a.documents.addTab(id, { title: "B" }),
  ]);
  const docs = await a.documents.list();
  expect(docs.map(d => d.id)).toEqual([id]);
  expect(docs[0]?.tabs.map(t => t.script.id).sort()).toEqual([id, x.script.id, y.script.id].sort());
});

test("restoring a document does not restore an independently deleted tab", async () => {
  const a = await open();
  const doc = await a.documents.create({ title: "Group" });
  const b = await a.documents.addTab(doc.id, { title: "B" });
  await a.documents.deleteTab(b.script.id);
  await a.documents.deleteDocument(doc.id);
  await a.documents.restoreDocument(doc.id);
  expect((await a.documents.document(doc.id))?.tabs.map(t => t.script.id)).toEqual(
    doc.tabs.map(t => t.script.id),
  );
});

test("migration keeps raw evidence, unions duplicate groups, and is idempotent across opens", async () => {
  const a = await open();
  const first = await a.scripts.create({title:"First",body:"Original first"});
  const second = await a.scripts.create({title:"Second",body:"Original second"});
  const group = first.script.id;
  const raw = JSON.stringify([
    {id:group.toLowerCase(),title:" Original title ",tabIDs:[group,group,"invalid"]},
    {id:group,title:"Other title",tabIDs:[second.script.id]},
    {invalid:true},
  ]);
  values.set("dgn.documents.v1",raw);
  const b = await open();
  const migrated = await b.documents.document(group);
  expect(migrated?.tabs.map(t=>t.script.id).sort()).toEqual([group,second.script.id].sort());
  expect((await b.documents.recoveryEntries()).map(e=>e.reason)).toEqual(expect.arrayContaining(["invalidOrDuplicateMember","invalidEntry","competingImport"]));
  const c = await open();
  expect(await c.documents.document(group)).toEqual(migrated);
  expect(await c.documents.recoveryEntries()).toEqual(await b.documents.recoveryEntries());
  expect(values.get("dgn.documents.v1")).toBe(raw);
  expect((await c.scripts.script(group))?.script.body).toBe("Original first");
  await c.documents.renameDocument(group,"User title");
  values.set("dgn.documents.v1",JSON.stringify([{id:group,title:"Stale baseline",tabIDs:[group,second.script.id]}]));
  const d = await open();
  expect((await d.documents.document(group))?.title).toBe("User title");
});

test("stable snapshots refresh after another connection writes; stale reorder is atomic", async () => {
  const a = await open(), b = await open();
  const group = await a.documents.create({title:"Group"});
  await b.documents.refresh();
  const before = b.documents.getSnapshot();
  expect(b.documents.getSnapshot()).toBe(before);
  const second = await a.documents.addTab(group.id,{title:"New tab"});
  await b.documents.refresh();
  const after = b.documents.getSnapshot();
  expect(after).not.toBe(before);
  expect(after.documents[0]?.tabs).toHaveLength(2);
  await expect(b.documents.reorderTabs(group.id,[second.script.id])).rejects.toMatchObject({reason:"staleOrder"});
  await b.documents.refresh();
  expect(b.documents.getSnapshot()).toBe(after);
});

test.each([1,2])("version %i upgrade preserves existing dirty records, secrets and recordings", async version => {
  const request = indexedDB.open("upgrade-documents",version);
  request.onupgradeneeded = () => {
    const db = request.result;
    for (const name of ["script","settings","take","thread","message","proposal","mastery","setting","judge"]) {
      db.createObjectStore(name,{keyPath:"id"}).createIndex("remoteFileID","remoteFileID");
    }
    db.createObjectStore("syncState",{keyPath:"key"});
    db.createObjectStore("secrets");
    db.createObjectStore("recordings");
    if (version===2) {
      for (const name of ["document","documentop"]) db.createObjectStore(name,{keyPath:"id"}).createIndex("remoteFileID","remoteFileID");
      db.createObjectStore("documentState",{keyPath:"key"});
      db.createObjectStore("documentMigration",{keyPath:"key"});
    }
  };
  const old = await requestResult<IDBDatabase>(request);
  const id = "AAAAAAAA-AAAA-4AAA-8AAA-AAAAAAAAAAAA";
  const dirty = {id,title:"Legacy",body:"Original",needsUpload:true,updatedAt:new Date("2026-12-11")};
  const seed = {id,updatedAt:new Date(0),payload:{schemaVersion:1},needsUpload:true};
  const op = {id:"BBBBBBBB-BBBB-4BBB-8BBB-BBBBBBBBBBBB",updatedAt:new Date("2026-12-11"),needsUpload:true,payload:{schemaVersion:1,action:"renameDocument",documentID:id,title:"Existing document"}};
  const clock = {key:"clock",value:op.updatedAt.getTime()};
  const migration = {key:"original-snapshot",raw:"[]",entries:[]};
  const tx = old.transaction(["script","settings","secrets","recordings",...(version===2?["document","documentop","documentState","documentMigration"]:[])],"readwrite");
  const committed = new Promise<void>((resolve,reject)=>{tx.oncomplete=()=>resolve();tx.onabort=()=>reject(tx.error);});
  tx.objectStore("script").put(dirty);
  tx.objectStore("settings").put({id,needsUpload:true,archivedAt:new Date("2026-12-12")});
  tx.objectStore("secrets").put("fixture-secret",["service","account"]);
  tx.objectStore("recordings").put(new Uint8Array([1,2,3]),"fixture.m4a");
  if (version===2) {
    tx.objectStore("document").put(seed);
    tx.objectStore("documentop").put(op);
    tx.objectStore("documentState").put(clock);
    tx.objectStore("documentMigration").put(migration);
  }
  await committed;
  old.close();
  const upgraded = await CoachStore.open(indexedDB,"upgrade-documents");
  try {
    expect(upgraded.db.version).toBe(4);
    const records = await upgraded.withContext(["script","settings","secrets","recordings","document","documentop","documentState","documentMigration","documentDraft"],"readonly",async ctx=>({
      script:await ctx.get("script",id),settings:await ctx.get("settings",id),
      secret:await requestResult(ctx.transaction.objectStore("secrets").get(["service","account"])),
      audio:await requestResult(ctx.transaction.objectStore("recordings").get("fixture.m4a")),
      documents:await ctx.all("document"),ops:await ctx.all("documentop"),drafts:await ctx.all("documentDraft"),
      state:await ctx.all("documentState"),migration:await ctx.all("documentMigration"),
    }));
    expect(records).toMatchObject({script:dirty,settings:{id,needsUpload:true,archivedAt:new Date("2026-12-12")},
      secret:"fixture-secret",audio:new Uint8Array([1,2,3]),documents:version===2?[seed]:[],ops:version===2?[op]:[],drafts:[],
      state:version===2?[clock]:[],migration:version===2?[migration]:[]});
  } finally {upgraded.close();}
});
