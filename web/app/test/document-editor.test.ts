import { IDBFactory } from "fake-indexeddb";
import { afterEach, expect, test, vi } from "vitest";
import { Backend } from "../src/backend/Backend.ts";
import { InMemoryRemoteStore, SyncEngine } from "../../src/Storage/index.ts";

vi.setConfig({testTimeout:30_000});
const opened: Backend[] = [];
afterEach(() => { for (const backend of opened.splice(0)) backend.close(); });

async function device(remote: InMemoryRemoteStore, indexedDB = new IDBFactory()) {
  const backend = await Backend.open({indexedDB, documentStorage:{getItem:()=>null}});
  opened.push(backend);
  const engine = new SyncEngine({container:backend.database, remote, audioStore:backend.audio, accountID:"student@example.com"});
  return {backend, indexedDB, async sync() {
    expect((await engine.syncNow()).errors).toBe(0);
    await backend.documents.refresh();
  }};
}

test("active tab follows a synced move by script ID, preserving its unsaved draft", async () => {
  const remote = new InMemoryRemoteStore(), a = await device(remote), b = await device(remote);
  const source = await a.backend.documents.create({title:"Source",body:"Saved body"});
  const destination = await a.backend.documents.create({title:"Destination"});
  const id = source.tabs[0]!.script.id;
  await a.sync(); await b.sync();
  const editor = a.backend.tabEditor;
  expect(editor).toBeDefined();
  editor.selectTab(id);
  await editor.stageDraft(id,{body:"Unsaved body"});
  const before = editor.getSnapshot();
  expect(editor.getSnapshot()).toBe(before);
  expect(before.active).toMatchObject({kind:"live",scriptID:id,documentID:source.id,draft:{body:"Unsaved body"}});
  const changed = vi.fn();
  const unsubscribe = editor.subscribe(changed);
  try {
    await b.backend.documents.moveTab(id,source.id,destination.id);
    await b.sync(); await a.sync();
    expect(changed).toHaveBeenCalled();
    expect(editor.getSnapshot().active).toMatchObject({kind:"live",scriptID:id,documentID:destination.id,draft:{body:"Unsaved body"}});
    expect((await a.backend.documents.getTab(id))?.tab.script.body).toBe("Saved body");
    await editor.saveDraft(id);
    expect(editor.getSnapshot().active?.draft).toBeUndefined();
    expect((await a.backend.documents.getTab(id))?.tab.script.body).toBe("Unsaved body");
    expect((await a.backend.documents.getTab(id))?.documentID).toBe(destination.id);
  } finally { unsubscribe(); }
});

test.each(["tab", "document", "legacy"] as const)("remote %s deletion exposes unsaved draft recovery and refuses masked writes", async kind => {
  const remote = new InMemoryRemoteStore(), a = await device(remote), b = await device(remote);
  const group = await a.backend.documents.create({title:"Group",body:"Saved body"});
  const other = await a.backend.documents.create({title:"Other"});
  const id = group.tabs[0]!.script.id;
  await a.sync(); await b.sync();
  const editor = a.backend.tabEditor;
  expect(editor).toBeDefined();
  editor.selectTab(id);
  await editor.stageDraft(id,{title:"Draft title",body:"Unsaved body"});
  const token = kind === "document" ? await b.backend.documents.deleteDocument(group.id)
    : kind === "tab" ? await b.backend.documents.deleteTab(id) : undefined;
  if (kind === "legacy") await b.backend.scripts.delete(id);
  await b.sync(); await a.sync();
  const recovery = {kind:"deleted",scriptID:id,documentID:group.id,draft:{title:"Draft title",body:"Unsaved body"}};
  expect(editor.getSnapshot().active).toMatchObject(recovery);
  expect(editor.getSnapshot().recoveryDrafts).toEqual([expect.objectContaining(recovery)]);
  await expect(editor.saveDraft(id)).rejects.toMatchObject({reason:"deleted"});
  expect(await a.backend.documents.getTab(id)).toBeUndefined();
  expect((await a.backend.scripts.script(id))?.script.body).toBe("Saved body");
  editor.selectTab(other.tabs[0]!.script.id);
  expect(editor.getSnapshot().recoveryDrafts).toEqual([expect.objectContaining(recovery)]);
  if (token?.kind === "document") await b.backend.documents.restoreDocument(group.id,[token.deleteID]);
  else if (token?.kind === "tab") await b.backend.documents.restoreTab(id,[token.deleteID]);
  else {
    const stamp = (await b.backend.documents.deletedTabs()).find(t=>t.scriptID===id)?.legacyDeletedAt;
    expect(stamp).toBeDefined();
    await b.backend.documents.restoreLegacyTab(id,stamp!);
  }
  await b.sync(); await a.sync();
  editor.selectTab(id);
  expect(editor.getSnapshot().active).toMatchObject({...recovery,kind:"live"});
  expect((await a.backend.documents.getTab(id))?.tab.script.body).toBe("Saved body");
  await editor.saveDraft(id);
  expect((await a.backend.documents.getTab(id))?.tab.script).toMatchObject({title:"Draft title",body:"Unsaved body"});
  expect(editor.getSnapshot().recoveryDrafts).toEqual([]);
});

function close(backend: Backend) {
  backend.close();
  opened.splice(opened.indexOf(backend),1);
}

test("reload preserves a draft before remote deletion, after deletion and after restoration until explicit save", async () => {
  const remote = new InMemoryRemoteStore(), a = await device(remote), b = await device(remote);
  const doc = await a.backend.documents.create({title:"Group",body:"Saved"});
  const id = doc.tabs[0]!.script.id;
  await a.sync(); await b.sync();
  await a.backend.tabEditor.stageDraft(id,{body:"Private draft",title:"Draft title"});
  close(a.backend);
  const token = await b.backend.documents.deleteTab(id);
  await b.sync();
  const reopened = await device(remote,a.indexedDB);
  reopened.backend.tabEditor.selectTab(id);
  expect(reopened.backend.tabEditor.getSnapshot().active?.draft).toEqual({body:"Private draft",title:"Draft title"});
  await reopened.sync();
  expect(reopened.backend.tabEditor.getSnapshot().recoveryDrafts).toEqual([expect.objectContaining({kind:"deleted",scriptID:id,draft:{body:"Private draft",title:"Draft title"}})]);
  close(reopened.backend);
  const recovered = await device(remote,a.indexedDB);
  expect(recovered.backend.tabEditor.getSnapshot().recoveryDrafts).toHaveLength(1);
  await expect(recovered.backend.tabEditor.saveDraft(id)).rejects.toMatchObject({reason:"deleted"});
  await b.backend.documents.restoreTab(id,[token.deleteID]);
  await b.sync(); await recovered.sync();
  close(recovered.backend);
  const restored = await device(remote,a.indexedDB);
  restored.backend.tabEditor.selectTab(id);
  expect(restored.backend.tabEditor.getSnapshot().active).toMatchObject({kind:"live",draft:{body:"Private draft",title:"Draft title"}});
  expect((await restored.backend.documents.getTab(id))?.tab.script.body).toBe("Saved");
  expect((await b.backend.documents.getTab(id))?.tab.script.body).toBe("Saved");
  b.backend.tabEditor.selectTab(id);
  expect(b.backend.tabEditor.getSnapshot().active?.draft).toBeUndefined();
  await restored.backend.tabEditor.saveDraft(id);
  close(restored.backend);
  const saved = await device(remote,a.indexedDB);
  saved.backend.tabEditor.selectTab(id);
  expect(saved.backend.tabEditor.getSnapshot().active?.draft).toBeUndefined();
  expect((await saved.backend.documents.getTab(id))?.tab.script).toMatchObject({body:"Private draft",title:"Draft title"});
});

test("reload preserves a deleted draft until explicit discard without restoring or changing the script", async () => {
  const remote = new InMemoryRemoteStore(), a = await device(remote), b = await device(remote);
  const doc = await a.backend.documents.create({title:"Group",body:"Saved"});
  const id = doc.tabs[0]!.script.id;
  await a.sync(); await b.sync();
  await a.backend.tabEditor.stageDraft(id,{body:"Discard me"});
  await b.backend.documents.deleteDocument(doc.id);
  await b.sync(); await a.sync();
  close(a.backend);
  const reopened = await device(remote,a.indexedDB);
  expect(reopened.backend.tabEditor.getSnapshot().recoveryDrafts).toEqual([expect.objectContaining({scriptID:id,draft:{body:"Discard me"}})]);
  await reopened.backend.tabEditor.discardDraft(id);
  close(reopened.backend);
  const discarded = await device(remote,a.indexedDB);
  expect(discarded.backend.tabEditor.getSnapshot().recoveryDrafts).toEqual([]);
  expect(await discarded.backend.documents.getTab(id)).toBeUndefined();
  expect((await discarded.backend.scripts.script(id))?.script.body).toBe("Saved");
});
