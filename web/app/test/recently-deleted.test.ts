import { IDBFactory } from "fake-indexeddb";
import { afterEach, expect, test } from "vitest";
import { Backend } from "../src/backend/Backend.ts";
import { createDocumentActions } from "../src/data/documents.ts";

const opened: Backend[] = [];
async function open(indexedDB: IDBFactory, now = () => new Date()) {
  const backend = await Backend.open({ indexedDB, documentStorage: { getItem: () => null }, now,
    fetch: async () => { throw new Error("Unexpected network call"); } });
  opened.push(backend);
  return backend;
}
afterEach(() => { for (const backend of opened.splice(0)) backend.close(); });
const days = (n: number) => n * 86_400_000;

test("opening the app empties Recently deleted of what was deleted 30 days ago, on a device that doesn't sync", async () => {
  const indexedDB = new IDBFactory();
  const first = await open(indexedDB), actions = createDocumentActions(first);
  const doc = await actions.createDocument({ kind: "text", title: "Old speech", body: "Good morning, judges.", language: "en" });
  if (!doc.ok) throw new Error("setup");
  await actions.deleteDocument(doc.value.id);
  first.close();

  const titles = (backend: Backend) => backend.documents.getSnapshot().deletedDocuments.map(d => d.document.title);
  const later = await open(indexedDB, () => new Date(Date.now() + days(29)));
  expect(titles(later), "29 days on, it still waits").toEqual(["Old speech"]);
  later.close();
  const month = await open(indexedDB, () => new Date(Date.now() + days(30) + 1000));
  expect(titles(month), "30 days on, it's gone").toEqual([]);
});

test("a speech deleted for good leaves Recently deleted and its link", async () => {
  const backend = await open(new IDBFactory()), actions = createDocumentActions(backend);
  const doc = await actions.createDocument({ kind: "text", title: "Speech", body: "Good morning, judges.", language: "en" });
  if (!doc.ok) throw new Error("setup");
  await actions.deleteDocument(doc.value.id);
  expect((await actions.removeForGood("document", doc.value.id)).ok).toBe(true);
  expect(backend.documents.getSnapshot().deletedDocuments).toEqual([]);
  expect((await actions.restoreDocument(doc.value.id)).ok && (await backend.documents.list()).length).toBe(0);
});
