// Recently deleted's "Delete for good" and its 30-day expiry.
import { afterEach, expect, test, vi } from "vitest";
import { DocumentError, DocumentRepository } from "../../src/Storage/DocumentRepository.ts";
import { InMemoryRemoteStore } from "../../src/Storage/InMemoryRemoteStore.ts";
import { Device, Sample } from "./TestSupport.ts";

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
const record = (device: Device, id: string) => device.container.withContext(["script"], "readonly", ctx => ctx.get("script", id));
const days = (n: number) => n * 86_400_000;

test("a tab deleted for good leaves Recently deleted with its text erased, here and on another device", async () => {
  const remote = new InMemoryRemoteStore(), a = await open(remote), b = await open(remote);
  const doc = await a.docs.create({title:"Speech", body:Sample.body});
  const tab = (await a.docs.addTab(doc.id, {title:"Q&A", body:"What does it cost?"})).script.id;
  await a.docs.deleteTab(tab);
  const deletedAt = (await a.docs.deletedTabs())[0]!;
  await a.docs.removeForGood("tab", tab);

  expect(await a.docs.deletedTabs()).toEqual([]);
  const erased = await record(a.device, tab);
  expect(erased?.body).toBe("");
  expect(erased?.deletedAt?.getTime(), "dated when the tab was deleted").toBeLessThanOrEqual(Date.now());
  expect(deletedAt.scriptID).toBe(tab);
  expect((await a.docs.document(doc.id))?.tabs.map(t => t.script.title)).toEqual([doc.tabs[0]!.script.title]);

  for (const device of [a.device, b.device]) expect((await device.sync.syncNow()).errors).toBe(0);
  await b.docs.refresh();
  expect(await b.docs.deletedTabs()).toEqual([]);
  expect((await record(b.device, tab))?.body).toBe("");
});

test("a speech deleted for good leaves Recently deleted with all of its tabs", async () => {
  const {device, docs} = await open();
  const doc = await docs.create({title:"Speech", body:Sample.body});
  const second = (await docs.addTab(doc.id, {title:"Two", body:"Second part."})).script.id;
  await docs.deleteDocument(doc.id);
  expect((await docs.deletedDocuments()).map(d => d.document.id)).toEqual([doc.id]);

  await docs.removeForGood("document", doc.id);
  expect(await docs.deletedDocuments()).toEqual([]);
  expect(await docs.deletedTabs()).toEqual([]);
  for (const id of [doc.tabs[0]!.script.id, second]) expect((await record(device, id))?.body).toBe("");
  await expect(docs.restoreDocument(doc.id)).resolves.toMatchObject({visible: false});
});

test("only something in Recently deleted can be deleted for good", async () => {
  const {docs} = await open();
  const doc = await docs.create({title:"Speech", body:Sample.body});
  await expect(docs.removeForGood("tab", doc.tabs[0]!.script.id)).rejects.toBeInstanceOf(DocumentError);
  await expect(docs.removeForGood("document", doc.id)).rejects.toBeInstanceOf(DocumentError);
  expect((await docs.document(doc.id))?.tabs[0]?.script.body).toBe(Sample.body);
});

test("a tab deleted before deletes were operations can be deleted for good", async () => {
  const {device, docs} = await open();
  const doc = await docs.create({title:"Speech", body:Sample.body});
  const tab = (await docs.addTab(doc.id, {title:"Old", body:"Old words."})).script.id;
  await device.scripts.delete(tab);
  await docs.refresh();
  expect((await docs.deletedTabs()).map(t => [t.scriptID, !!t.legacyDeletedAt])).toEqual([[tab, true]]);
  await docs.removeForGood("tab", tab);
  expect(await docs.deletedTabs()).toEqual([]);
  expect((await record(device, tab))?.body).toBe("");
});

test("after 30 days in Recently deleted, speeches and tabs are deleted for good, and their recordings are cleared", async () => {
  const {device, docs} = await open();
  const kept = await docs.create({title:"Kept", body:Sample.body});
  const tab = (await docs.addTab(kept.id, {title:"Gone tab", body:"Old words."})).script;
  const take = Sample.take(tab, new Date());
  await device.takes.save(take.detail, take.report, Sample.audioFile());
  const speech = await docs.create({title:"Gone speech", body:"Another speech."});
  await docs.deleteTab(tab.id);
  await docs.deleteDocument(speech.id);

  expect(await docs.removeExpired(new Date(Date.now() + days(29)))).toBe(0);
  expect((await docs.deletedTabs()).length).toBe(1);
  expect((await docs.deletedDocuments()).length).toBe(1);

  const later = new Date(Date.now() + days(30) + 1000);
  expect(await docs.removeExpired(later)).toBe(2);
  expect(await docs.deletedTabs()).toEqual([]);
  expect(await docs.deletedDocuments()).toEqual([]);
  expect(await docs.removeExpired(later), "nothing is removed twice").toBe(0);
  expect((await docs.document(kept.id))?.tabs.map(t => t.script.title)).toEqual([kept.tabs[0]!.script.title]);

  expect(await device.takes.clearExpiredRecordings(later)).toBe(1);
  expect((await device.takes.takes(tab.id))[0]?.hasAudio).toBe(false);
});
