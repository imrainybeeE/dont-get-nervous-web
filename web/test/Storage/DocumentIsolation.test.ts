import { afterEach, expect, test, vi } from "vitest";
import { ScriptEditProposal } from "../../src/CoachAgent/index.ts";
import { canonicalJSON, type DocumentOpPayload } from "../../src/Storage/DocumentRecords.ts";
import { project, projectionStores } from "../../src/Storage/DocumentProjection.ts";
import { DocumentRepository } from "../../src/Storage/DocumentRepository.ts";
import { InMemoryRemoteStore } from "../../src/Storage/InMemoryRemoteStore.ts";
import { decodeEnvelope } from "../../src/Storage/SyncDatabase.ts";
import { newUUID } from "../../src/Support/UUID.ts";
import { Device } from "./TestSupport.ts";

vi.setConfig({testTimeout:30_000});

const opened: {device: Device; docs: DocumentRepository}[] = [];
async function open(remote = new InMemoryRemoteStore()) {
  const device = await Device.make(remote);
  const docs = new DocumentRepository(device.container);
  opened.push({device, docs});
  await docs.initialize({getItem: () => null});
  return {device, docs};
}
afterEach(() => {
  for (const {device, docs} of opened.splice(0)) { docs.close(); device.container.close(); }
});

test("a conflicting remote rename leaves another document editable and syncing", async () => {
  const remote = new InMemoryRemoteStore(), a = await open(remote);
  const damaged = await a.docs.create({title:"Original", body:"Preserved speech"});
  const healthy = await a.docs.create({title:"Healthy", body:"Initial speech"});
  const damagedTab = damaged.tabs[0]!.script.id;
  const healthyTab = healthy.tabs[0]!.script.id;
  await a.docs.renameDocument(damaged.id,"Verified");
  expect((await a.device.sync.syncNow()).errors).toBe(0);

  const original = remote.allFiles.find(f => f.properties.kind === "documentop" &&
    (decodeEnvelope(remote.content(f.name)!).payload as DocumentOpPayload).action === "renameDocument")!;
  const originalBytes = remote.content(original.name)!;
  const envelope = decodeEnvelope(originalBytes);
  const variant = await remote.upload(original.name, new TextEncoder().encode(JSON.stringify({
    ...envelope, payload:{schemaVersion:1, action:"renameDocument", documentID:damaged.id, title:"Conflicting"},
  })), "application/json", original.properties, undefined);
  expect((await a.device.sync.syncNow()).errors).toBeGreaterThan(0);
  await a.docs.refresh();

  const snapshot = a.docs.getSnapshot();
  expect(snapshot.status).toBe("ready");
  expect(snapshot.error).toBeUndefined();
  const evidence = snapshot.recoveryEntries.find(e => e.reason === "corruptRecord")!;
  expect(evidence).toBeDefined();
  expect(snapshot.documents.find(d => d.id === damaged.id)).toMatchObject({
    title:"Original", recoveryRequired:true, recoveryEntryIDs:[evidence.id],
  });
  expect(snapshot.documents.find(d => d.id === healthy.id)).toMatchObject({
    recoveryRequired:false, recoveryEntryIDs:[],
  });
  expect(await a.docs.getTab(damagedTab)).toMatchObject({tab:{script:{body:"Preserved speech"}}});
  await expect(a.docs.renameDocument(damaged.id,"Unsafe")).rejects.toMatchObject({reason:"corruptRecord"});
  await expect(a.docs.updateTab(damagedTab,{body:"Unsafe"})).rejects.toMatchObject({reason:"corruptRecord"});
  await expect(a.docs.moveTab(healthyTab,healthy.id,damaged.id)).rejects.toMatchObject({reason:"corruptRecord"});
  await expect(a.docs.deleteDocument(damaged.id)).rejects.toMatchObject({reason:"corruptRecord"});
  await a.docs.stageDraft(damagedTab,{body:"Local recovery draft"});
  const damagedDraft = a.docs.getSnapshot().drafts.find(d => d.id === damagedTab)!;
  await expect(a.docs.saveDraft(damagedTab,damagedDraft.version)).rejects.toMatchObject({reason:"corruptRecord"});
  expect(a.docs.getSnapshot().drafts).toContainEqual(damagedDraft);

  const b = await open(remote);
  expect((await b.device.sync.syncNow()).errors).toBeGreaterThan(0);
  await a.docs.renameDocument(healthy.id,"Edited on A");
  await a.docs.stageDraft(healthyTab,{body:"Saved draft"});
  const draft = a.docs.getSnapshot().drafts.find(d => d.id === healthyTab)!;
  await a.docs.saveDraft(healthyTab,draft.version);
  const extra = await b.docs.addTab(healthy.id,{title:"Second tab"});
  await a.device.sync.syncNow();
  await b.device.sync.syncNow();
  await a.device.sync.syncNow();
  const fresh = await open(remote);
  await fresh.device.sync.syncNow();
  for (const client of [a,b,fresh]) {
    const view = await client.docs.document(healthy.id);
    expect(view).toMatchObject({title:"Edited on A", recoveryRequired:false});
    expect(view?.tabs.map(t => t.script.id)).toEqual([healthyTab,extra.script.id]);
    expect(view?.tabs[0]?.script.body).toBe("Saved draft");
    expect(await client.docs.document(damaged.id)).toMatchObject({
      title:"Original", recoveryRequired:true, recoveryEntryIDs:[evidence.id],
    });
    expect(await client.docs.recoveryEntries()).toContainEqual(evidence);
  }
  expect(await a.docs.recoveryEntries()).toContainEqual(expect.objectContaining({reason:"lastVerifiedProjection"}));
  expect(await remote.download(original)).toEqual(originalBytes);
  expect(await remote.metadata(variant.id)).toBeDefined();
  expect(remote.allFiles.filter(f => f.name === original.name)).toHaveLength(2);
});

test("conflicting payloads protect both destinations and the tab's projected owner", async () => {
  const {device,docs} = await open();
  const source = await docs.create({title:"Source"});
  const left = await docs.create({title:"Left"});
  const right = await docs.create({title:"Right"});
  const independent = await docs.create({title:"Independent"});
  const scriptID = source.tabs[0]!.script.id;
  const payload: DocumentOpPayload = {schemaVersion:1, action:"moveTab", scriptID, fromDocumentID:source.id, documentID:left.id};
  const variant = {...payload, documentID:right.id};
  await device.container.withContext(["documentop"],"readwrite",ctx => ctx.put("documentop",{
    id:newUUID(), updatedAt:new Date(), needsUpload:false, payload,
    conflicting:[canonicalJSON(payload),canonicalJSON(variant)],
  }));
  for (const d of [source,left,right]) {
    expect(await docs.document(d.id)).toMatchObject({recoveryRequired:true});
    await expect(docs.addTab(d.id)).rejects.toMatchObject({reason:"corruptRecord"});
  }
  expect(await docs.getTab(scriptID)).toMatchObject({documentID:source.id});
  await docs.setArchived(independent.id,true);
  expect(await docs.document(independent.id)).toMatchObject({archived:true,recoveryRequired:false});
  const created = await docs.create({title:"New speech"});
  expect(created.recoveryRequired).toBe(false);
  const order = (await docs.list()).map(d=>d.id).reverse();
  await docs.reorderDocuments(order);
  expect((await docs.list()).map(d=>d.id)).toEqual(order);
});

test("explicit identity collisions retain readable tabs and isolate the collided document", async () => {
  const {device,docs} = await open();
  const damaged = await docs.create({title:"Damaged",body:"Keep me"});
  const healthy = await docs.create({title:"Healthy"});
  const scriptID = damaged.tabs[0]!.script.id;
  await device.container.withContext(["documentop"],"readwrite",ctx => ctx.put("documentop",{
    id:newUUID(), updatedAt:new Date(), needsUpload:false,
    payload:{schemaVersion:1,action:"create",documentID:damaged.id,title:"Collision",createdAt:new Date().toISOString(),scriptIDs:[scriptID]},
  }));
  const view = await docs.document(damaged.id);
  expect(view).toMatchObject({recoveryRequired:true});
  const evidence = (await docs.recoveryEntries()).find(e => e.reason === "explicitIdentityCollision");
  expect(view?.recoveryEntryIDs).toEqual([evidence?.id]);
  expect(evidence).toBeDefined();
  await device.container.withContext(["documentop"],"readwrite",async ctx => {
    for (const op of await ctx.all("documentop")) {
      if (op.payload.action === "create" && op.payload.documentID === damaged.id)
        await ctx.put("documentop",{...op,needsUpload:!op.needsUpload,remoteFileID:newUUID()});
    }
  });
  expect((await docs.document(damaged.id))?.recoveryEntryIDs).toEqual([evidence?.id]);
  expect(await docs.recoveryEntries()).toContainEqual(evidence);
  expect(await docs.getTab(scriptID)).toMatchObject({tab:{script:{body:"Keep me"}}});
  await expect(docs.renameTab(scriptID,"Unsafe")).rejects.toMatchObject({reason:"corruptRecord"});
  await docs.renameDocument(healthy.id,"Still editable");
  expect(await docs.document(healthy.id)).toMatchObject({title:"Still editable",recoveryRequired:false});
});

test("conflicting home orders retain evidence without blocking document mutations", async () => {
  const {device,docs} = await open();
  const first = await docs.create({title:"First"});
  const second = await docs.create({title:"Second"});
  const payload: DocumentOpPayload = {schemaVersion:1,action:"reorderDocuments",documentIDs:[first.id,second.id]};
  const variants = [canonicalJSON(payload),canonicalJSON({...payload,documentIDs:[second.id,first.id]})];
  const op = {id:newUUID(),updatedAt:new Date(),needsUpload:false,payload,conflicting:variants};
  await device.container.withContext(["documentop"],"readwrite",ctx => ctx.put("documentop",op));
  const evidence = (await docs.recoveryEntries()).find(e => e.reason === "corruptRecord");
  expect(evidence).toBeDefined();
  await device.container.withContext(["documentop"],"readwrite",ctx =>
    ctx.put("documentop",{...op,conflicting:[...variants].reverse()}));
  expect(await docs.recoveryEntries()).toContainEqual(evidence);
  expect((await docs.list()).every(d=>!d.recoveryRequired)).toBe(true);
  await docs.renameDocument(first.id,"Still editable");
  const order = (await docs.list()).map(d=>d.id).reverse();
  await docs.reorderDocuments(order);
  expect((await docs.list()).map(d=>d.id)).toEqual(order);
  expect(await docs.document(first.id)).toMatchObject({title:"Still editable",recoveryRequired:false});
  expect(await docs.recoveryEntries()).toContainEqual(evidence);
  expect((await device.container.withContext([...projectionStores],"readonly",project)).corrupt).toBe(true);
});

test("mixed envelope and payload variants protect the current owners even when sources are stale", async () => {
  const {device,docs} = await open();
  const source = await docs.create({title:"Former owner"});
  const current = await docs.create({title:"Current owner"});
  const destination = await docs.create({title:"Destination"});
  const other = await docs.create({title:"Other tab owner"});
  const healthy = await docs.create({title:"Healthy"});
  const scriptID = source.tabs[0]!.script.id, otherID = other.tabs[0]!.script.id;
  await docs.moveTab(scriptID,source.id,current.id);
  const id = newUUID(), updatedAt = new Date();
  const payload: DocumentOpPayload = {schemaVersion:1,action:"moveTab",scriptID,fromDocumentID:source.id,documentID:destination.id};
  const variant: DocumentOpPayload = {schemaVersion:1,action:"deleteTab",scriptID:otherID};
  const evidenceBytes = [canonicalJSON(payload),canonicalJSON({kind:"documentop",id,updatedAt,payload:variant}),"invalid evidence"];
  await device.container.withContext(["documentop"],"readwrite",ctx => ctx.put("documentop",{
    id,updatedAt,needsUpload:false,payload,conflicting:evidenceBytes,
  }));
  const entry = (await docs.recoveryEntries()).find(e=>e.reason==="corruptRecord");
  expect(entry?.evidence).toEqual({opID:id,variants:[...evidenceBytes].sort()});
  for (const d of [source,current,destination,other]) {
    expect(await docs.document(d.id)).toMatchObject({recoveryRequired:true,recoveryEntryIDs:[entry?.id]});
    await expect(docs.renameDocument(d.id,"Unsafe")).rejects.toMatchObject({reason:"corruptRecord"});
  }
  expect(await docs.getTab(scriptID)).toMatchObject({documentID:current.id});
  expect(await docs.getTab(otherID)).toMatchObject({documentID:other.id});
  await expect(docs.deleteTab(scriptID)).rejects.toMatchObject({reason:"corruptRecord"});
  await docs.updateTab(healthy.tabs[0]!.script.id,{body:"Still editable"});
  await device.container.withContext(["documentop"],"readwrite",ctx => ctx.put("documentop",{
    id,updatedAt,needsUpload:false,payload:variant,conflicting:[...evidenceBytes].reverse(),
  }));
  expect(await docs.recoveryEntries()).toContainEqual(entry);
  for (const d of [source,current,destination,other])
    expect(await docs.document(d.id)).toMatchObject({recoveryRequired:true,recoveryEntryIDs:[entry?.id]});
  expect(await docs.document(healthy.id)).toMatchObject({recoveryRequired:false,tabs:[{script:{body:"Still editable"}}]});
});

test("script updates and proposal acceptance respect document isolation", async () => {
  const {device, docs} = await open();
  const damaged = await docs.create({title:"Damaged", body:"Original speech"});
  const healthy = await docs.create({title:"Healthy", body:"Original speech"});
  const damagedID = damaged.tabs[0]!.script.id;
  const healthyID = healthy.tabs[0]!.script.id;

  const payload: DocumentOpPayload = {schemaVersion:1, action:"renameDocument", documentID:damaged.id, title:"Variant A"};
  await device.container.withContext(["documentop"], "readwrite", ctx => ctx.put("documentop", {
    id:newUUID(), updatedAt:new Date(), needsUpload:false, payload,
    conflicting:[canonicalJSON(payload), canonicalJSON({...payload, title:"Variant B"})],
  }));

  await expect(device.scripts.update(damagedID, {body:"Unsafe"})).rejects.toMatchObject({reason:{kind:"notFound"}});
  await device.scripts.update(healthyID, {body:"Updated speech"});

  const safe = ScriptEditProposal.make({scriptID:healthyID, original:"Updated", replacement:"Improved", reason:"Test"});
  const unsafe = ScriptEditProposal.make({scriptID:damagedID, original:"Original", replacement:"Changed", reason:"Test"});
  await device.chat.save(safe, undefined);
  await device.chat.save(unsafe, undefined);

  await expect(device.scripts.accept(unsafe.id)).rejects.toMatchObject({reason:{kind:"notFound"}});
  expect((await device.scripts.accept(safe.id)).script.body).toBe("Improved speech");
  expect(await device.chat.pending(healthyID)).toEqual([]);
  expect(await device.chat.pending(damagedID)).toHaveLength(1);
  expect((await docs.getTab(damagedID))?.tab.script.body).toBe("Original speech");
  expect((await docs.document(damaged.id))?.recoveryRequired).toBe(true);
  expect((await docs.document(healthy.id))?.recoveryRequired).toBe(false);
  expect(await docs.recoveryEntries()).toContainEqual(expect.objectContaining({reason:"corruptRecord"}));
  expect((await device.container.withContext([...projectionStores], "readonly", project)).corrupt).toBe(true);
});
