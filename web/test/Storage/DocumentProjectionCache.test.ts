// Reads at an unchanged document revision reuse one projection instead of replaying the whole log.
import { IDBFactory } from "fake-indexeddb";
import { afterEach, expect, test, vi } from "vitest";
import { DocumentRepository } from "../../src/Storage/DocumentRepository.ts";
import { CoachStore, Context } from "../../src/Storage/Schema.ts";

afterEach(() => { vi.restoreAllMocks(); });

test("reads at an unchanged revision reuse the projection; any write, here or on another connection, is seen", async () => {
  const factory = new IDBFactory();
  const [here, there] = [await CoachStore.open(factory), await CoachStore.open(factory)];
  const docs = new DocumentRepository(here), other = new DocumentRepository(there);
  try {
    await docs.initialize({ getItem: () => null });
    await other.initialize({ getItem: () => null });
    const speech = await docs.create({ title: "Pitch" });
    const tab = speech.tabs[0]!.script.id;
    const first = await docs.list();

    const wholeStoreReads = vi.spyOn(Context.prototype, "all");
    const again = await docs.list();
    expect(again[0]).toBe(first[0]);
    expect((await docs.document(speech.id))?.title).toBe("Pitch");
    expect((await docs.getTab(tab))?.tab.script.id).toBe(tab);
    expect(wholeStoreReads).not.toHaveBeenCalled();

    // A write's own transaction projects what it just wrote, before the revision moves on commit.
    expect((await docs.updateTab(tab, { title: "Opening" })).script.title).toBe("Opening");
    expect((await docs.list())[0]!.tabs[0]!.script.title).toBe("Opening");
    expect(wholeStoreReads).toHaveBeenCalled();

    await other.renameDocument(speech.id, "Final pitch");
    expect((await docs.document(speech.id))?.title).toBe("Final pitch");
  } finally {
    docs.close(); other.close(); here.close(); there.close();
  }
});
