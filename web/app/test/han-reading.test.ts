import { IDBFactory } from "fake-indexeddb";
import { afterEach, expect, test, vi } from "vitest";
import { Backend } from "../src/backend/Backend.ts";
import { HanReading } from "../../src/ScriptModel/index.ts";

const opened: Backend[] = [];
afterEach(() => { for (const backend of opened.splice(0)) backend.close(); vi.restoreAllMocks(); });
async function open(indexedDB: IDBFactory) {
  const backend = await Backend.open({ indexedDB, documentStorage: { getItem: () => null }, fetch: async () => { throw new Error("Unexpected network call"); } });
  opened.push(backend);
  return backend;
}

test("an English-only library never fetches the Han reading table; one with a Han character waits for it", async () => {
  const load = vi.spyOn(HanReading, "load");
  const indexedDB = new IDBFactory();
  const backend = await open(indexedDB);
  await backend.documents.create({ title: "Pitch", body: "Good morning, judges.", language: "en" });
  expect(load).not.toHaveBeenCalled();

  let finish!: () => void;
  load.mockImplementation(() => new Promise<void>(resolve => { finish = resolve; }));
  const writing = backend.documents.create({ title: "演讲", body: "大家早上好。", language: "zh" });
  await vi.waitFor(() => expect(load).toHaveBeenCalled());
  expect(backend.documents.getSnapshot().documents.map(d => d.title), "nothing shows the Mandarin speech before the table").toEqual(["Pitch"]);
  finish();
  await writing;
  await vi.waitFor(() => expect(backend.documents.getSnapshot().documents.map(d => d.title)).toContain("演讲"));
});
