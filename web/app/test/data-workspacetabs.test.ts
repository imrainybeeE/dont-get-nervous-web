import { IDBFactory } from "fake-indexeddb";
import { afterEach, expect, test } from "vitest";
import { Backend } from "../src/backend/Backend.ts";
import { workspaceMessages, workspaceTabs } from "../src/data/workspaceTabs.ts";

const opened: Backend[] = [];
afterEach(() => { for (const backend of opened.splice(0)) backend.close(); });

test("a document's tabs keep their order, empty tabs have no document, and parsing is reused until the text changes", async () => {
  const backend = await Backend.open({ indexedDB: new IDBFactory(), fetch: async () => { throw new Error("Unexpected network"); } });
  opened.push(backend);
  const doc = await backend.documents.create({ title: "Pitch", body: "Good morning judges.", language: "en" });
  await backend.documents.addTab(doc.id, { title: "Q&A answers" });
  const owner = {};
  const view = (await backend.documents.document(doc.id))!;
  const first = workspaceTabs(view, owner);
  expect(first.map(tab => [tab.name, !!tab.document])).toEqual([["Tab 1", true], ["Q&A answers", false]]);
  expect(workspaceTabs((await backend.documents.document(doc.id))!, owner)[0]!.document).toBe(first[0]!.document);
  await backend.scripts.update(first[0]!.id, { body: "Good evening judges." });
  const edited = workspaceTabs((await backend.documents.document(doc.id))!, owner);
  expect(edited[0]!.document).not.toBe(first[0]!.document);
  expect(edited[0]!.document!.tokens.map(t => t.text)).toEqual(["Good", "evening", "judges"]);
});

test("coach messages map to the panel's roles and drop anything else", () => {
  expect(workspaceMessages([
    { id: "1", role: "user", text: "Help" },
    { id: "2", role: "assistant", text: "Sure" },
    { id: "3", role: "tool" as never, text: "x" },
  ])).toEqual([{ id: "1", role: "me", text: "Help" }, { id: "2", role: "coach", text: "Sure" }]);
});
