import { afterEach, expect, test, vi } from "vitest";
import { DocumentRepository } from "../../src/Storage/DocumentRepository.ts";
import { InMemoryRemoteStore } from "../../src/Storage/InMemoryRemoteStore.ts";
import { decodeEnvelope } from "../../src/Storage/SyncDatabase.ts";
import { parseUUID, newUUID } from "../../src/Support/UUID.ts";
import { Device, Sample } from "./TestSupport.ts";

vi.setConfig({testTimeout:30_000});

const opened: {device: Device; docs: DocumentRepository}[] = [];
async function open(remote: InMemoryRemoteStore, raw: string | null = null) {
  const device = await Device.make(remote);
  const docs = new DocumentRepository(device.container);
  opened.push({device, docs});
  await docs.initialize({getItem: () => raw});
  return {device, docs};
}
afterEach(() => {
  for (const {device, docs} of opened.splice(0)) { docs.close(); device.container.close(); }
});
async function sync(...devices: Device[]) {
  for (const d of devices) expect((await d.sync.syncNow()).errors).toBe(0);
}
class ImmutableRemote extends InMemoryRemoteStore {
  override upload(...args: Parameters<InMemoryRemoteStore["upload"]>): ReturnType<InMemoryRemoteStore["upload"]> {
    if (args[3].kind === "document" || args[3].kind === "documentop") expect(args[4]).toBeUndefined();
    return super.upload(...args);
  }
}

test("two offline devices retain additions, independent names, body edits and archive across sync", async () => {
  const remote = new ImmutableRemote(), a = await open(remote), b = await open(remote);
  const doc = await a.docs.create({title:"Group", body:Sample.body});
  const first = doc.tabs[0]!.script.id;
  await sync(a.device,b.device);
  const x = await a.docs.addTab(doc.id,{title:"A",body:"A body"});
  const y = await b.docs.addTab(doc.id,{title:"B",body:"B body"});
  await a.docs.renameDocument(doc.id,"Renamed group");
  await a.docs.renameTab(first,"Renamed tab");
  await b.docs.updateTab(first,{body:"Edited offline"});
  await b.docs.setArchived(doc.id,true);
  await sync(a.device,b.device,a.device,b.device);
  const c = await open(remote);
  await sync(c.device);
  const view = await a.docs.document(doc.id);
  // Legacy script sortOrder is intentionally device-local; the tab array is the synced order.
  const comparable = (d: typeof view) => d && ({...d,tabs:d.tabs.map(({sortOrder,...tab})=>tab)});
  expect(comparable(view)).toEqual(comparable(await b.docs.document(doc.id)));
  expect(comparable(view)).toEqual(comparable(await c.docs.document(doc.id)));
  expect(view?.title).toBe("Renamed group");
  expect(view?.archived).toBe(true);
  expect(view?.tabs.map(t => t.script.id).sort()).toEqual([first,x.script.id,y.script.id].sort());
  expect(view?.tabs.find(t=>t.script.id===first)?.script).toMatchObject({title:"Renamed tab",body:"Edited offline"});
  expect(await a.docs.list()).toEqual([]);
});

test("concurrent moves choose one owner without copying history; stale source order cannot reclaim it", async () => {
  const remote = new ImmutableRemote(), a = await open(remote), b = await open(remote);
  const source = await a.docs.create({title:"Source",body:Sample.body});
  const left = await a.docs.create({title:"Left"});
  const right = await a.docs.create({title:"Right"});
  const first = source.tabs[0]!.script;
  const second = await a.docs.addTab(source.id,{title:"Other"});
  const take = Sample.take(first,new Date());
  await a.device.takes.save(take.detail,take.report,undefined);
  await sync(a.device,b.device);
  await a.docs.reorderTabs(source.id,[second.script.id,first.id]);
  await a.docs.moveTab(first.id,source.id,left.id);
  await b.docs.moveTab(first.id,source.id,right.id);
  await sync(a.device,b.device,a.device,b.device);
  const owner = await a.docs.getTab(first.id);
  expect(owner).toEqual(await b.docs.getTab(first.id));
  expect([left.id,right.id]).toContain(owner?.documentID);
  expect((await a.docs.list()).flatMap(d=>d.tabs).filter(t=>t.script.id===first.id)).toHaveLength(1);
  expect((await a.docs.document(source.id))?.tabs.map(t=>t.script.id)).toEqual([second.script.id]);
  expect(await b.device.takes.detail(take.detail.id)).toBeDefined();
  await expect(a.docs.moveTab(first.id,source.id,right.id)).rejects.toMatchObject({reason:"staleOwner"});
});

test("concurrent delete tokens survive unrelated undo and independent tab masks", async () => {
  const remote = new ImmutableRemote(), a = await open(remote), b = await open(remote);
  const doc = await a.docs.create({title:"Group"});
  const second = await a.docs.addTab(doc.id,{title:"Second"});
  await sync(a.device,b.device);
  const d1 = await a.docs.deleteDocument(doc.id);
  const tabDelete = await b.docs.deleteTab(second.script.id);
  const d2 = await b.docs.deleteDocument(doc.id);
  await a.docs.restoreDocument(doc.id,[d1.deleteID]);
  await sync(a.device,b.device,a.device,b.device);
  expect(await a.docs.document(doc.id)).toBeUndefined();
  expect((await a.docs.deletedDocuments())[0]?.deleteIDs).toEqual([d2.deleteID]);
  expect((await a.docs.deletedTabs())[0]?.deleteIDs).toEqual([tabDelete.deleteID]);
  expect(await a.docs.restoreDocument(doc.id,[d1.deleteID])).toEqual({visible:false,remainingDeleteIDs:[d2.deleteID]});
  await a.docs.restoreDocument(doc.id,[d2.deleteID]);
  await sync(a.device,b.device);
  expect((await b.docs.document(doc.id))?.tabs.map(t=>t.script.id)).toEqual([doc.tabs[0]!.script.id]);
  expect((await b.device.scripts.script(second.script.id))?.deletedAt).toBeUndefined();
});

test("moving out while the parent is deleted keeps the tab visible and undo does not reclaim it", async () => {
  const remote = new ImmutableRemote(), a = await open(remote), b = await open(remote);
  const doc = await a.docs.create({title:"Source"}), dest = await a.docs.create({title:"Destination"});
  const id = doc.tabs[0]!.script.id;
  await sync(a.device,b.device);
  const token = await a.docs.deleteDocument(doc.id);
  await b.docs.moveTab(id,doc.id,dest.id);
  await sync(a.device,b.device,a.device);
  expect((await a.docs.getTab(id))?.documentID).toBe(dest.id);
  await a.docs.restoreDocument(doc.id,[token.deleteID]);
  expect((await a.docs.document(doc.id))?.tabs).toEqual([]);
});

test("immutable wire records are ignored by the frozen legacy candidate predicate and conflicts are quarantined", async () => {
  const remote = new ImmutableRemote(), a = await open(remote);
  const doc = await a.docs.create({title:"Original"});
  await a.docs.renameDocument(doc.id,"Verified");
  await sync(a.device);
  const oldKinds = ["script","settings","take","thread","message","proposal","mastery","setting","judge"];
  const legacyCandidate = (name: string, properties: Record<string,string>) => {
    const dash = name.indexOf("-");
    const prefix = name.slice(0,dash);
    return oldKinds.includes(properties.kind ?? prefix) || oldKinds.includes(prefix)
      || (name.endsWith(".json") && parseUUID(name.slice(dash+1,dash+37)) !== undefined);
  };
  const records = remote.allFiles.filter(f => f.properties.kind === "document" || f.properties.kind === "documentop");
  expect(records.length).toBeGreaterThan(1);
  for (const file of records) {
    expect(legacyCandidate(file.name,file.properties)).toBe(false);
    const envelope = decodeEnvelope(remote.content(file.name)!);
    expect(file.properties).toMatchObject({id:envelope.id.toLowerCase(),updatedAt:envelope.updatedAt,deleted:"0",schemaVersion:"1"});
  }
  const original = records.find(f=>f.properties.kind==="documentop" && (decodeEnvelope(remote.content(f.name)!).payload as {action?:string}).action==="renameDocument")!;
  const conflicting = JSON.parse(new TextDecoder().decode(remote.content(original.name)!));
  conflicting.payload.title = "Conflicting";
  await remote.upload(original.name,new TextEncoder().encode(JSON.stringify(conflicting)),"application/json",original.properties,undefined);
  expect((await a.device.sync.syncNow()).errors).toBeGreaterThan(0);
  const fresh = await open(remote);
  expect((await fresh.device.sync.syncNow()).errors).toBeGreaterThan(0);
  expect((await a.docs.document(doc.id))?.title).toBe("Original");
  expect((await fresh.docs.document(doc.id))?.title).toBe("Original");
  expect((await a.docs.recoveryEntries()).map(e=>e.reason)).toContain("lastVerifiedProjection");
  expect((await fresh.docs.recoveryEntries()).map(e=>e.reason)).toContain("corruptRecord");
  await expect(a.docs.renameDocument(doc.id,"Unsafe")).rejects.toMatchObject({reason:"corruptRecord"});
});

test("a remote future operation advances the shared local logical clock", async () => {
  const remote = new ImmutableRemote(), a = await open(remote);
  const doc = await a.docs.create({title:"Initial"});
  await sync(a.device);
  const id = newUUID(), updatedAt = "2099-01-01T00:00:00.000Z";
  const name = "documentop-v1-"+id.toLowerCase()+".json";
  await remote.upload(name,new TextEncoder().encode(JSON.stringify({kind:"documentop",id,updatedAt,payload:{schemaVersion:1,action:"renameDocument",documentID:doc.id,title:"Future"}})),
    "application/json",{kind:"documentop",id:id.toLowerCase(),updatedAt,deleted:"0",schemaVersion:"1"},undefined);
  await sync(a.device);
  await a.docs.renameDocument(doc.id,"After future");
  await sync(a.device);
  expect((await a.docs.document(doc.id))?.title).toBe("After future");
  const last = remote.allFiles.find(f=>f.properties.kind==="documentop" && f.properties.updatedAt==="2099-01-01T00:00:00.001Z");
  expect(last).toBeDefined();
});
