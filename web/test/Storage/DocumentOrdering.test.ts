import { expect, test, vi } from "vitest";
import { DocumentRepository } from "../../src/Storage/DocumentRepository.ts";
import { Device } from "./TestSupport.ts";

test("frozen-clock document creation and explicit document and tab order survive repeated projections", async () => {
  vi.useFakeTimers({ toFake: ["Date"], now: new Date("2026-12-11T00:00:00Z") });
  try {
    for (let run = 0; run < 12; run++) {
      const device = await Device.make();
      const docs = new DocumentRepository(device.container);
      try {
        await docs.initialize({ getItem: () => null });
        // Force the UUID fallback to oppose creation order.
        const uuid = vi.spyOn(crypto, "randomUUID")
          .mockReturnValueOnce("ffffffff-ffff-4fff-8fff-ffffffffffff")
          .mockReturnValueOnce("00000000-0000-4000-8000-000000000001");
        const legacy = await device.scripts.create({ title: "Old speech", body: "Hello" });
        const document = await docs.create({ title: "New speech" });
        uuid.mockRestore();
        const second = await docs.addTab(document.id, { title: "Second" });
        const first = document.tabs[0]!.script.id;
        const copy = await docs.duplicate(document.id);
        const last = await device.scripts.create({ title: "Last speech", body: "" });
        expect(legacy.script.id > document.id).toBe(true);
        expect((await docs.list()).map(d => d.id)).toEqual([legacy.script.id, document.id, copy.id, last.script.id]);
        expect((await docs.document(document.id))?.tabs.map(t => t.script.id)).toEqual([first, second.script.id]);
        const order = [last.script.id, copy.id, document.id, legacy.script.id];
        await docs.reorderDocuments(order);
        await docs.reorderTabs(document.id, [second.script.id, first]);
        for (let read = 0; read < 3; read++) {
          expect((await docs.list()).map(d => d.id)).toEqual(order);
          expect((await docs.document(document.id))?.tabs.map(t => t.script.id)).toEqual([second.script.id, first]);
        }
      } finally {
        vi.restoreAllMocks();
        docs.close();
        device.container.close();
      }
    }
  } finally {
    vi.useRealTimers();
  }
});
