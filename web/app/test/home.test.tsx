import { IDBFactory } from "fake-indexeddb";
import { afterEach, expect, test, vi } from "vitest";
import { Backend } from "../src/backend/Backend.ts";
import { createDocumentActions, type DocumentResult } from "../src/data/documents.ts";
import type { ToastNotice } from "../src/components/Toast.tsx";
import { archive, documentHash, duplicate, firstRun, lastTime, menuPlacement, previewText, remove, rename } from "../src/home/homeLogic.ts";
import { moveBy, moveTo, sameOrder, slotAt } from "../src/home/reorder.ts";
import { dayInWords, deletedCount, loneTabs, recoveryTab, recoveryText } from "../src/home/deletedLogic.ts";

const opened: Backend[] = [];
const remoteFetch = vi.fn<typeof fetch>(async () => { throw new Error("Unexpected network call"); });
async function open(indexedDB = new IDBFactory()) {
  const backend = await Backend.open({ indexedDB, documentStorage: { getItem: () => null }, fetch: remoteFetch });
  opened.push(backend);
  return { backend, actions: createDocumentActions(backend) };
}
afterEach(() => {
  for (const backend of opened.splice(0)) backend.close();
  expect(remoteFetch).not.toHaveBeenCalled();
});
function success<T>(result: DocumentResult<T>): T {
  if (!result.ok) throw result.error;
  return result.value;
}

test("first run waits for ready and ends with the first saved document", async () => {
  const { backend, actions } = await open();
  expect(firstRun("loading", [])).toBe(false);
  expect(firstRun("error", [])).toBe(false);
  expect(firstRun("ready", [], Error("failed"))).toBe(false);
  expect(firstRun("ready", backend.documents.getSnapshot().documents)).toBe(true);
  const doc = success(await actions.createDocument({ kind: "sample", language: "en" }));
  expect(firstRun("ready", backend.documents.getSnapshot().documents)).toBe(false);
  expect(documentHash(doc)).toBe("#/doc/" + doc.id + "/" + doc.tabs[0]!.script.id);
  const pending = { ...doc, tabs: [], pendingTabIDs: [doc.tabs[0]!.script.id] };
  expect(documentHash(pending)).toBe(documentHash(doc));
  expect(documentHash({ ...pending, pendingTabIDs: [] })).toBeUndefined();
});

test("evidence uses report word counts, including zero, or the historical fallback", () => {
  expect(lastTime({ memoryWords: { said: 61, total: 64 } })).toBe("61 of 64 words from memory last time");
  expect(lastTime({ memoryWords: { said: 0, total: 0 } })).toBe("0 of 0 words from memory last time");
  expect(lastTime({ memoryWords: undefined })).toBe("Rehearsed before your last edit");
  expect(lastTime({ memoryWords: { said: 0, total: 99, hidden: 0, spoken: 9 } })).toBe("9 of 99 words last time");
  expect(lastTime({ memoryWords: { said: 5, total: 16, hidden: 7, spoken: 16 } })).toBe("16 of 16 words, 5 from memory last time");
  expect(lastTime({ memoryWords: { said: 60, total: 64, hidden: 64, spoken: 60 } })).toBe("60 of 64 words from memory last time");
});

test("rename, delete and toast undo use real actions and persist after reopening", async () => {
  const { backend, actions } = await open();
  const doc = success(await actions.createDocument({ kind: "empty" }));
  const notices: ToastNotice[] = [];
  const toast = (notice: ToastNotice) => notices.push(notice);
  const renameDocument = vi.spyOn(actions, "renameDocument");
  const deleteDocument = vi.spyOn(actions, "deleteDocument");
  await rename(actions, doc, "   ", toast);
  await rename(actions, doc, doc.title, toast);
  expect(renameDocument).not.toHaveBeenCalled();
  await rename(actions, doc, "  My speech  ", toast);
  expect(renameDocument).toHaveBeenCalledWith(doc.id, "My speech");
  const changed = backend.documents.getSnapshot().documents[0]!;
  expect(changed.title).toBe("My speech");
  await remove(actions, changed, toast);
  expect(deleteDocument).toHaveBeenCalledWith(doc.id);
  expect(backend.documents.getSnapshot().documents).toHaveLength(0);
  expect(notices[0]?.message).toBe("Deleted “My speech”");
  expect(notices[0]?.action?.label).toBe("Undo");
  const deleted = await open(backend.database.factory);
  expect(deleted.backend.documents.getSnapshot().documents).toHaveLength(0);
  notices[0]?.action?.onClick();
  await vi.waitFor(() => expect(backend.documents.getSnapshot().documents[0]?.title).toBe("My speech"));
  const restored = await open(backend.database.factory);
  expect(restored.backend.documents.getSnapshot().documents[0]?.title).toBe("My speech");
});

test("failed rename and delete report their actual errors", async () => {
  const { actions } = await open();
  const doc = success(await actions.createDocument({ kind: "empty" }));
  const toast = vi.fn();
  vi.spyOn(actions, "renameDocument").mockRejectedValue(Error("Rename failed"));
  vi.spyOn(actions, "deleteDocument").mockRejectedValue(Error("Delete failed"));
  await rename(actions, doc, "Changed", toast);
  await remove(actions, doc, toast);
  expect(toast.mock.calls).toEqual([[{ message: "Rename failed" }], [{ message: "Delete failed" }]]);
});

test("a card's preview leaves out section headings and blank lines but keeps speech that starts with #", () => {
  expect(previewText("# Opening\nGood morning, judges.\n\n## Problem\nEvery student has one.")).toBe("Good morning, judges.\nEvery student has one.");
  expect(previewText("Good morning everyone. Today I want to talk about sleep.\n\n\nSleep matters.")).toBe("Good morning everyone. Today I want to talk about sleep.\nSleep matters.");
  expect(previewText("Reason one:\n#1 is time.")).toBe("Reason one:\n#1 is time.");
  // A title made from the first sentence isn't repeated as the preview's start; a shortened title doesn't count.
  expect(previewText("各位评委好。今天我想谈谈一个问题。", "各位评委好")).toBe("今天我想谈谈一个问题。");
  expect(previewText("Good morning, judges. Today I want to tell you.", "Good morning, judges")).toBe("Today I want to tell you.");
  expect(previewText("# Opening\nGood morning, judges!\nSleep matters.", "Good morning, judges")).toBe("Sleep matters.");
  expect(previewText("We are the green team. We look after the garden.", "We are the green team. We look after the…")).toBe("We are the green team. We look after the garden.");
  expect(previewText("Good morning, judges and friends.", "Good morning, judges")).toBe("Good morning, judges and friends.");
  expect(previewText("Good morning.", "Good morning")).toBe("Good morning.");
});

test("Recently deleted says when, lists lone tabs, and offers a fix only where one exists", () => {
  const now = new Date(2026, 11, 11, 18);
  expect(dayInWords(new Date(2026, 11, 11, 1), now)).toBe("Today");
  expect(dayInWords(new Date(2026, 11, 10, 23), now)).toBe("Yesterday");
  expect(dayInWords(new Date(2026, 5, 28), now)).toBe("28 Jun");
  expect(dayInWords(new Date(2025, 5, 28), now)).toBe("28 Jun 2025");
  expect(dayInWords(undefined, now)).toBeUndefined();
  const tab = (parentDeleted: boolean) => ({ scriptID: "s", documentID: "d", deleteIDs: [], parentDeleted }) as never;
  expect(loneTabs([tab(true), tab(false)])).toHaveLength(1);
  expect(deletedCount([{}], [tab(true), tab(false)])).toBe(2);
  expect(recoveryTab({ id: "e", reason: "lateLegacyCollision", evidence: { scriptID: "s1", documentID: "d" } } as never)).toBe("s1");
  expect(recoveryTab({ id: "e", reason: "pendingScript", evidence: { scriptID: "s1", documentID: "d" } } as never)).toBeUndefined();
  expect(recoveryTab({ id: "e", reason: "corruptRecord", evidence: { opID: "o" } } as never)).toBeUndefined();
  expect(recoveryText({ id: "e", reason: "pendingScript", evidence: {} } as never)).toMatch(/still arriving/);
});

test("reordering moves one card and finds the slot under a dragged card", () => {
  expect(moveTo(["a", "b", "c"], "a", 2)).toEqual(["b", "c", "a"]);
  expect(moveTo(["a", "b", "c"], "c", 0)).toEqual(["c", "a", "b"]);
  expect(moveTo(["a", "b", "c"], "b", 9)).toEqual(["a", "c", "b"]);
  expect(moveTo(["a", "b"], "z", 0)).toEqual(["a", "b"]);
  expect(moveBy(["a", "b", "c"], "b", -1)).toEqual(["b", "a", "c"]);
  expect(moveBy(["a", "b", "c"], "a", -1)).toEqual(["a", "b", "c"]);
  const slots = [{ left: 0, top: 0, right: 100, bottom: 100 }, { left: 120, top: 0, right: 220, bottom: 100 }, { left: 0, top: 120, right: 100, bottom: 220 }];
  expect(slotAt(slots, 150, 50)).toBe(1);
  expect(slotAt(slots, 50, 400)).toBe(2);
  expect(slotAt(slots, 110, 10)).toBe(0);
  expect(sameOrder(["a", "b"], ["a", "b"]) && !sameOrder(["a", "b"], ["b", "a"])).toBe(true);
});

test("duplicate and archive tell the student what happened, and archive can be undone", async () => {
  const document = { id: "d1", title: "Pitch" } as never;
  const notices: ToastNotice[] = [];
  await duplicate({ duplicateDocument: async () => ({ ok: true, value: { title: "Pitch (copy 2)" } as never }) }, document, n => notices.push(n));
  expect(notices.at(-1)?.message, "names the copy it made").toBe("Made “Pitch (copy 2)”");
  const calls: boolean[] = [];
  await archive({ setArchived: async (_id: string, archived: boolean) => { calls.push(archived); return { ok: true, value: undefined } as never; } }, document, n => notices.push(n));
  expect(notices.at(-1)?.message).toBe("Archived “Pitch”");
  notices.at(-1)?.action?.onClick();
  await Promise.resolve();
  expect(calls).toEqual([true, false]);
});

test("a card's menu hangs from More, and a long press opens it clear of the finger", () => {
  const view = { left: 0, top: 0, right: 390, bottom: 844 };
  const menu = { width: 160, height: 290 };
  const inside = (at: { left: number; top: number }) => at.left >= 0 && at.top >= 0 && at.left + menu.width <= 320 && at.top + menu.height <= 568;
  const covers = (at: { left: number; top: number }, x: number, y: number) => x > at.left - 28 && x < at.left + menu.width + 28 && y > at.top - 28 && y < at.top + menu.height + 28;
  const button = { left: 330, top: 100, right: 374, bottom: 144 };
  expect(menuPlacement(menu, view, { kind: "button", button })).toEqual({ left: 214, top: 144 });
  expect(menuPlacement(menu, view, { kind: "button", button: { ...button, top: 700, bottom: 744 } })).toEqual({ left: 214, top: 410 });
  const card = { left: 16, top: 300, right: 186, bottom: 512 };
  const below = menuPlacement(menu, view, { kind: "press", card, x: 100, y: 420 });
  expect(below).toEqual({ left: 16, top: 520 });
  for (const [top, x, y] of [[330, 100, 450], [40, 260, 150], [150, 90, 260]] as const) {
    const tall = { left: x - 80, top, right: x + 80, bottom: top + 212 };
    const at = menuPlacement(menu, { ...view, bottom: 568, right: 320 }, { kind: "press", card: tall, x, y });
    expect(inside(at)).toBe(true);
    expect(covers(at, x, y)).toBe(false);
  }
});
