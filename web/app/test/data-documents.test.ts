import { IDBFactory } from "fake-indexeddb";
import { act, createElement, StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, test, vi } from "vitest";
import { Backend } from "../src/backend/Backend.ts";
import { useBackend } from "../src/backend/BackendContext.tsx";
import {
  createDocumentActions, documentSamples, resolveDocumentRoute, resolveTab,
  useDocumentActions, useDocumentList, useDocument, useTab, useDocumentRoute,
  useRecentlyDeleted, useRecoveryEntries, useDrafts, titleFromText, type DocumentResult,
} from "../src/data/documents.ts";
import { DocumentError, StorageError } from "../../src/Storage/index.ts";

// The real React hooks run under a real StrictMode root; only context lookup is injected.
vi.mock("../src/backend/BackendContext.tsx", () => ({ useBackend: vi.fn() }));

const opened: Backend[] = [];
const remoteFetch = vi.fn<typeof fetch>(async () => { throw new Error("Unexpected network call"); });
const missing = "AAAAAAAA-AAAA-4AAA-8AAA-AAAAAAAAAAAA";
async function open(indexedDB = new IDBFactory(), raw: string | null = null) {
  const backend = await Backend.open({ indexedDB, documentStorage: { getItem: () => raw }, fetch: remoteFetch });
  opened.push(backend);
  return { backend, actions: createDocumentActions(backend) };
}
afterEach(() => {
  for (const backend of opened.splice(0)) backend.close();
  expect(remoteFetch).not.toHaveBeenCalled();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});
function success<T>(result: DocumentResult<T>): T {
  if (!result.ok) throw result.error;
  return result.value;
}
function failure(result: DocumentResult<unknown>) {
  if (result.ok) throw new Error("Expected a typed error");
  return result.error;
}
const ids = (doc: { tabs: { script: { id: string } }[] }) => doc.tabs.map(t => t.script.id);
const route = (doc: string, script: string) => "#/doc/" + doc + "/" + script;

test("a new speech is named from its text: the first heading, else the first sentence past any greeting, cut at a word", async () => {
  expect(titleFromText("Good morning, everyone.\n\n# Opening\nToday I will talk.")).toBe("Opening");
  expect(titleFromText("Good morning, judges. Today I want to tell you about memory.")).toBe("Today I want to tell you about memory");
  expect(titleFromText("We are the green team. we look after the school garden."), "handwriting's lowercase sentence start").toBe("We are the green team");
  expect(titleFromText("Good morning, Mr. Tan and teachers.")).toBe("Good morning, Mr. Tan and teachers");
  expect(titleFromText("Selamat pagi Pn. Siti dan rakan-rakan. Hari ini saya bercerita.")).toBe("Hari ini saya bercerita");
  expect(titleFromText("Yang Berbahagia Tuan Pengetua. Assalamualaikum dan salam sejahtera. Hari ini saya ingin bercerita tentang tidur."),
    "a sentence a word over the limit keeps its last word").toBe("Hari ini saya ingin bercerita tentang tidur");
  expect(titleFromText("Today I want to tell you about a problem every student has, but nobody talks about."))
    .toBe("A problem every student has");
  expect(titleFromText("Ladies and gentlemen, today I will talk about why every student should learn to swim. It saves lives."),
    "a greeting that runs into the topic keeps it").toBe("Why every student should learn to swim");
  expect(titleFromText("Thank you, Mr. Tan. My speech today is about the power of reading every day.")).toBe("The power of reading every day");
  expect(titleFromText("Selamat pagi semua. Hari ini saya ingin bercakap tentang kepentingan membaca setiap hari."))
    .toBe("Kepentingan membaca setiap hari");
  expect(titleFromText("Today I will talk about it.")).toBe("Today I will talk about it");
  expect(titleFromText("Reason one:\n#1 is time.")).toBe("Reason one: #1 is time");
  expect(titleFromText("各位评委好。今天我想谈谈一个每个学生都有的问题。")).toBe("一个每个学生都有的问题");
  // Real openings, by kind: a greeting before the topic, a thanks, a self-introduction, a question, an announced topic.
  for (const [opening, title] of [
    ["Ladies and gentlemen, the river behind our school is dying.", "The river behind our school is dying"],
    ["大家好，今天我要讲的是为什么我们需要睡觉。睡眠很重要。", "为什么我们需要睡觉"],
    ["谢谢主持人。今天我想谈谈学校里的塑料问题和解决办法。", "学校里的塑料问题和解决办法"],
    ["Yang Berhormat tuan pengerusi majlis, barisan hakim yang arif, Tajuk saya ialah alam sekitar.", "Alam sekitar"],
    ["Hello everyone! My name is Aisyah and I am here to talk about bullying in schools.", "Bullying in schools"],
    ["In this speech I am going to explain how bees make honey.", "How bees make honey"],
    ["Have you ever wondered why the sky is blue?", "Why the sky is blue"],
    ["My speech is about the importance of reading books every single day.", "The importance of reading books every single day"],
    ["I will talk about rivers today.", "I will talk about rivers today"],
    ["Good morning, Mr. Tan and teachers.", "Good morning, Mr. Tan and teachers"],
    ["谢谢主持人。今天我的题目是网络安全。", "网络安全"],
    ["Good morning everyone. My name is Aina and I am from SMK Damansara. Today my topic is the future of farming.", "The future of farming"],
    ["Technology has changed the way every single student in our school learns and plays.", "Technology has changed"],
  ] as const) expect(titleFromText(opening), opening).toBe(title);
  expect(titleFromText("  \n\n ")).toBe("Untitled speech");
  // Dictation often comes back unpunctuated, so the thanks at the end runs on from the topic.
  expect(titleFromText("selamat pagi para hakim hari ini saya ingin bercakap tentang sampah di sekolah terima kasih")).toBe("Sampah di sekolah");
  expect(titleFromText("good morning everyone today I will talk about why we need more trees thank you very much")).toBe("Why we need more trees");
  expect(titleFromText("Today I will talk about why we should say thank you more.")).toBe("Why we should say thank you more");
  const { actions } = await open();
  const made = success(await actions.createDocument({ kind: "text", body: "Selamat pagi, para hakim. Hari ini saya ingin bercakap.", language: "ms" }));
  expect(made.title).toBe("Hari ini saya ingin bercakap");
  expect(success(await actions.createDocument({ kind: "empty" })).title).toBe("Untitled speech");
});

test("a long opening is cut at its last comma before the limit, else at a word, and never ends in an ellipsis", () => {
  expect(titleFromText("Good morning honourable judges and distinguished guests of this school."), "no dangling joining word")
    .toBe("Good morning honourable judges");
  expect(titleFromText("Have you ever wondered why the sky turns orange at sunset over the Straits of Malacca every evening?"),
    "no dangling preposition").not.toMatch(/ over$/);
  expect(titleFromText("今天我的题目是：保护环境。我们每天都在用塑料。"), "no colon after a lead-in").toBe("保护环境");
  expect(titleFromText("Good morning. My topic today is: the power of kindness.")).toBe("The power of kindness");
  expect(titleFromText("Assalamualaikum dan salam sejahtera. Para hakim yang dihormati. Sungai di belakang sekolah kami semakin tercemar."),
    "a line that only names who is greeted").toBe("Sungai di belakang sekolah kami semakin tercemar");
  expect(titleFromText("Students should sleep more. Here is why."), "a topic that starts with an addressee word").toBe("Students should sleep more");
  expect(titleFromText("Hello judges, I want to share why everyone should learn to swim.")).toBe("Why everyone should learn to swim");
  expect(titleFromText("Hello. I am Wei Jie, and I believe homework should be banned in every school."), "a self-introduction goes")
    .toBe("I believe homework should be banned");
  expect(titleFromText("Good morning everyone. The sky at sunset over the sea is something we all love to watch."), "no dangling verb")
    .not.toMatch(/ is$/);
  expect(titleFromText("Imagine walking to school the way every student in our town did fifty years ago."), "no dangling \"the way\"")
    .not.toMatch(/the way$/);
  expect(titleFromText("Ladies and gentlemen, distinguished guests, the river behind our school is dying."), "the people greeted go with the greeting")
    .toBe("The river behind our school is dying");
  expect(titleFromText("Selamat pagi kepada semua hakim yang dihormati sekalian."))
    .toBe("Selamat pagi kepada semua hakim");
  expect(titleFromText("Good morning Pn. Aminah, En. Rahman and Dr. Tan.")).toBe("Good morning Pn. Aminah");
  expect(titleFromText("Assalamualaikum dan selamat pagi kepada Tuan Pengetua, guru-guru dan rakan-rakan sekalian."))
    .toBe("Assalamualaikum dan selamat pagi");
  expect(titleFromText("尊敬的校长，各位老师，亲爱的同学们，大家早上好今天我想和大家分享一个关于睡眠的故事以及它如何影响我们的学习和生活。"))
    .toBe("一个关于睡眠的故事以及它如何影响我们的学习和生活");
  expect(titleFromText("Supercalifragilisticexpialidocious-and-then-some-more-words")).toBe("Supercalifragilisticexpialidocious-and");
  const mandarin = titleFromText("# 气候变化对马来西亚沿海社区的长远影响以及我们每一个中学生可以采取的日常行动建议和具体方法");
  expect(mandarin, "a Mandarin cut drops a trailing joining word too").not.toMatch(/(?:和|及|与|或|的)$/u);
  expect([...mandarin].length).toBeLessThanOrEqual(40);
  for (const body of ["Good morning Pn. Aminah, En. Rahman and Dr. Tan. Today I will talk.", "a ".repeat(60), "x".repeat(90),
    "Selamat pagi Yang Berbahagia Tuan Pengetua Encik Ahmad bin Abdullah dan guru-guru."]) {
    const title = titleFromText(body);
    expect(title, body).not.toMatch(/…/);
    expect([...title].length, body).toBeLessThanOrEqual(40);
  }
});

test("a copy is never named like one still in Recently deleted", async () => {
  const { actions } = await open();
  const doc = success(await actions.createDocument({ kind: "text", title: "Pitch", body: "Good morning judges.", language: "en" }));
  const copy = success(await actions.duplicateDocument(doc.id));
  success(await actions.deleteDocument(copy.id));
  expect(success(await actions.duplicateDocument(doc.id)).title).toBe("Pitch (copy 2)");
});

test("create from text, empty and each public sample; add, rename and reorder persist", async () => {
  const { backend, actions } = await open();
  const first = success(await actions.createDocument({ kind: "text", title: "Speech", tabTitle: "Draft", body: "Good morning.", language: "en" }));
  const firstID = first.tabs[0]!.script.id;
  expect(first.tabs[0]!.script).toMatchObject({ title: "Draft", body: "Good morning.", language: "en" });
  const empty = success(await actions.createDocument({ kind: "empty" }));
  expect(empty.title).toBe("Untitled speech");
  expect(empty.tabs[0]!.script.body).toBe("");
  expect(documentSamples.map(s => s.language)).toEqual(["en", "ms", "zh"]);
  for (const sample of documentSamples) {
    const made = success(await actions.createDocument({ kind: "sample", language: sample.language }));
    expect(made.title).toBe(sample.title);
    expect(made.tabs[0]!.script.language).toBe(sample.language);
    expect(made.tabs[0]!.script.body.trim().length).toBeGreaterThan(0);
  }
  const second = success(await actions.addTab(first.id, { title: "Second", body: "Next" }));
  const secondID = second.script.id;
  success(await actions.renameDocument(first.id, "New speech"));
  success(await actions.renameTab(firstID, "Opening"));
  success(await actions.reorderTabs(first.id, [secondID, firstID]));
  const actual = backend.documents.getSnapshot().documents.find(d => d.id === first.id)!;
  expect(actual.title).toBe("New speech");
  expect(actual.tabs.map(t => t.script.title)).toEqual(["Second", "Opening"]);
  expect(ids(actual)).toEqual([secondID, firstID]);
  const reopened = await open(backend.database.factory);
  expect(reopened.backend.documents.getSnapshot().documents.find(d => d.id === first.id)).toEqual(actual);
});

test("every committed change notifies once, repeated reads, refresh and no-op reorder do not notify", async () => {
  const { backend, actions } = await open();
  const snapshots: unknown[] = [];
  const before = backend.documents.getSnapshot();
  const off = backend.documents.subscribe(() => snapshots.push(backend.documents.getSnapshot()));
  try {
    const doc = success(await actions.createDocument({ kind: "empty" }));
    const firstID = doc.tabs[0]!.script.id;
    expect(snapshots).toHaveLength(1);
    expect(snapshots[0]).not.toBe(before);
    const second = success(await actions.addTab(doc.id));
    expect(snapshots).toHaveLength(2);
    success(await actions.renameTab(firstID, "First"));
    expect(snapshots).toHaveLength(3);
    success(await actions.renameDocument(doc.id, "Speech"));
    expect(snapshots).toHaveLength(4);
    success(await actions.reorderTabs(doc.id, [second.script.id, firstID]));
    expect(snapshots).toHaveLength(5);
    const stable = backend.documents.getSnapshot();
    success(await actions.reorderTabs(doc.id, [second.script.id, firstID]));
    success(await actions.refresh());
    expect(backend.documents.getSnapshot()).toBe(stable);
    expect(snapshots).toHaveLength(5);
    const undo = success(await actions.deleteTab(firstID));
    expect(snapshots).toHaveLength(6);
    success(await undo());
    expect(snapshots).toHaveLength(7);
    const secondConnection = await open(backend.database.factory);
    success(await secondConnection.actions.renameDocument(doc.id, "Cross-tab change"));
    await backend.documents.refresh();
    expect(snapshots).toHaveLength(8);
    expect(backend.documents.getSnapshot().documents[0]?.title).toBe("Cross-tab change");
  } finally { off(); }
  success(await actions.renameDocument(backend.documents.getSnapshot().documents[0]!.id, "After unsubscribe"));
  expect(snapshots).toHaveLength(8);
});

test("tab moves follow identity; stale owner and invalid orders are typed and do not write", async () => {
  const { backend, actions } = await open();
  const source = success(await actions.createDocument({ kind: "text", title: "Source", body: "Original" }));
  const destination = success(await actions.createDocument({ kind: "empty", title: "Destination" }));
  const scriptID = source.tabs[0]!.script.id;
  const beforeID = destination.tabs[0]!.script.id;
  expect(resolveDocumentRoute(backend.documents.getSnapshot(), route(source.id.toLowerCase(), scriptID.toLowerCase())))
    .toMatchObject({ kind: "live", documentID: source.id, scriptID, canonicalHash: route(source.id, scriptID) });
  success(await actions.moveTab(scriptID, source.id, destination.id, beforeID));
  expect(resolveDocumentRoute(backend.documents.getSnapshot(), route(source.id, scriptID)))
    .toMatchObject({ kind: "live", documentID: destination.id, canonicalHash: route(destination.id, scriptID), tab: { script: { body: "Original" } } });
  expect(ids(backend.documents.getSnapshot().documents.find(d => d.id === destination.id)!)).toEqual([scriptID, beforeID]);
  const stable = backend.documents.getSnapshot();
  expect(failure(await actions.moveTab(scriptID, source.id, destination.id))).toMatchObject({ reason: "staleOwner" });
  expect(failure(await actions.reorderTabs(destination.id, [scriptID]))).toMatchObject({ reason: "staleOrder" });
  expect(failure(await actions.reorderTabs(destination.id, [scriptID, scriptID]))).toMatchObject({ reason: "invalidOrder" });
  expect(backend.documents.getSnapshot()).toBe(stable);
  expect(failure(await actions.renameDocument(missing, "Missing"))).toBeInstanceOf(DocumentError);
});

test("delete and undo target exact operations; explicit restore does not restore independently deleted tabs", async () => {
  const { backend, actions } = await open();
  const doc = success(await actions.createDocument({ kind: "text", body: "Original" }));
  const firstID = doc.tabs[0]!.script.id;
  const secondID = success(await actions.addTab(doc.id)).script.id;
  const snap = () => backend.documents.getSnapshot();
  const undoTab = success(await actions.deleteTab(firstID));
  expect(resolveTab(snap(), firstID)).toMatchObject({ kind: "deleted", reason: "tab", deletedTab: { scriptID: firstID } });
  expect(success(await undoTab()).visible).toBe(true);
  success(await actions.deleteTab(firstID));
  expect(success(await undoTab()).visible).toBe(false); // Old toast cannot cancel a later delete.
  const undoDoc = success(await actions.deleteDocument(doc.id));
  expect(resolveTab(snap(), secondID)).toMatchObject({ kind: "deleted", reason: "document", deletedDocument: { document: { id: doc.id } } });
  expect(resolveTab(snap(), firstID)).toMatchObject({ kind: "deleted", reason: "tab",
    deletedTab: { parentDeleted: true }, deletedDocument: { document: { id: doc.id } } });
  expect(success(await undoDoc()).visible).toBe(true);
  expect(resolveTab(snap(), firstID).kind).toBe("deleted");
  expect(success(await actions.restoreTab(firstID)).visible).toBe(true);
  success(await actions.deleteDocument(doc.id));
  expect(success(await undoDoc()).visible).toBe(false);
  expect(success(await actions.restoreDocument(doc.id)).visible).toBe(true);
  expect(snap().deletedTabs).toEqual([]);
  expect(snap().deletedDocuments).toEqual([]);
  expect(resolveTab(snap(), firstID)).toMatchObject({ kind: "live", tab: { script: { body: "Original" } } });
});

test("legacy deletion requires its observed timestamp and exposes the restore choice", async () => {
  const { backend, actions } = await open();
  const doc = success(await actions.createDocument({ kind: "empty" }));
  const id = doc.tabs[0]!.script.id;
  await backend.scripts.delete(id);
  await backend.documents.refresh();
  const resolution = resolveTab(backend.documents.getSnapshot(), id);
  expect(resolution).toMatchObject({ kind: "deleted", reason: "legacy" });
  if (resolution.kind !== "deleted" || !resolution.deletedTab?.legacyDeletedAt) throw new Error("Missing deletion timestamp");
  expect(failure(await actions.restoreLegacyTab(id, new Date(0)))).toMatchObject({ reason: "invalidUndo" });
  expect(success(await actions.restoreLegacyTab(id, resolution.deletedTab.legacyDeletedAt)).visible).toBe(true);
});

test("routes distinguish invalid, missing, loading, failure, pending payload and recovery", async () => {
  const { backend, actions } = await open();
  const doc = success(await actions.createDocument({ kind: "empty" }));
  const id = doc.tabs[0]!.script.id;
  const snap = backend.documents.getSnapshot();
  for (const link of [route(doc.id, id) + "/extra", "#/doc/" + doc.id + "//x", "#/doc/" + doc.id + "%2F", "#/doc/" + doc.id + "?x=1", "#/doc/" + doc.id + "?", "#/doc/" + doc.id + "#x"])
    expect(resolveDocumentRoute(snap, link), "a speech that's here, after a garbled tab part, opens at its first tab")
      .toMatchObject({ kind: "live", canonicalHash: route(doc.id, id) });
  expect(resolveDocumentRoute(snap, "#/doc/not-a-uuid/" + id)).toEqual({ kind: "unavailable", reason: "invalidRoute" });
  expect(resolveDocumentRoute(snap, route(doc.id, missing)), "a link to a speech that's here, with a tab it hasn't, opens its first tab")
    .toMatchObject({ kind: "live", canonicalHash: route(doc.id, id) });
  expect(resolveDocumentRoute(snap, route(missing, missing))).toMatchObject({ kind: "unavailable", reason: "notFound" });
  expect(resolveDocumentRoute(snap, "#/doc/" + doc.id + "/not-a-tab"), "or a tab part that isn't an ID")
    .toMatchObject({ kind: "live", canonicalHash: route(doc.id, id) });
  expect(resolveDocumentRoute(snap, "#/doc/" + doc.id), "a link without a tab opens the first tab")
    .toMatchObject({ kind: "live", canonicalHash: route(doc.id, id) });
  expect(resolveDocumentRoute(snap, "#/doc/" + missing)).toMatchObject({ kind: "unavailable", reason: "notFound" });
  expect(resolveTab({ ...snap, status: "loading" }, id)).toMatchObject({ kind: "unavailable", reason: "loading" });
  const error = new DocumentError("persistenceFailed");
  expect(resolveTab({ ...snap, status: "error", error }, id)).toMatchObject({ kind: "unavailable", reason: "error", error });
  const pending = { ...doc, tabs: [], pendingTabIDs: [id] };
  expect(resolveTab({ ...snap, documents: [pending] }, id)).toMatchObject({ kind: "unavailable", reason: "pendingData", documentID: doc.id });
  const recovery = { ...doc, recoveryRequired: true };
  expect(resolveTab({ ...snap, documents: [recovery] }, id)).toMatchObject({ kind: "unavailable", reason: "recoveryRequired", document: recovery });
});

test("recover a migration group using explicitly chosen scripts", async () => {
  const indexedDB = new IDBFactory();
  const { backend } = await open(indexedDB);
  const script = await backend.scripts.create({ title: "Legacy", body: "Original" });
  const migrated = await open(indexedDB, JSON.stringify([{ invalid: true }]));
  const entries = migrated.backend.documents.getSnapshot().recoveryEntries;
  const entry = entries.find(e => e.reason === "invalidEntry")!;
  expect(entry).toBeDefined();
  const recovered = success(await migrated.actions.recoverGroup(entry.id, { title: "Recovered", scriptIDs: [script.script.id] }));
  expect(recovered.title).toBe("Recovered");
  expect(recovered.tabs[0]!.script.body).toBe("Original");
  expect(resolveTab(migrated.backend.documents.getSnapshot(), script.script.id)).toMatchObject({ kind: "live", documentID: recovered.id });
  expect(failure(await migrated.actions.recoverGroup(missing, { scriptIDs: [script.script.id] }))).toMatchObject({ reason: "notFound" });
});

test("drafts stage without altering saved body, survive deletion, save explicitly and discard", async () => {
  const { backend, actions } = await open();
  const doc = success(await actions.createDocument({ kind: "text", body: "Saved" }));
  const id = doc.tabs[0]!.script.id;
  const read = () => resolveTab(backend.documents.getSnapshot(), id);
  success(await actions.stageDraft(id, { body: "Unsaved" }));
  success(await actions.stageDraft(id, { title: "New title" }));
  expect(read()).toMatchObject({ kind: "live", tab: { script: { body: "Saved" } }, draft: { body: "Unsaved", title: "New title" } });
  const undo = success(await actions.deleteTab(id));
  expect(read()).toMatchObject({ kind: "deleted", draft: { body: "Unsaved", title: "New title" } });
  expect(failure(await actions.saveDraft(id))).toMatchObject({ reason: "deleted" });
  success(await undo());
  expect(success(await actions.saveDraft(id))?.script).toMatchObject({ body: "Unsaved", title: "New title" });
  expect(backend.documents.getSnapshot().drafts).toEqual([]);
  success(await actions.stageDraft(id, { body: "Discard me" }));
  success(await actions.discardDraft(id));
  expect(read()).toMatchObject({ kind: "live", tab: { script: { body: "Unsaved" } } });
  expect(backend.documents.getSnapshot().drafts).toEqual([]);
  expect(success(await actions.saveDraft(id))).toBeUndefined();
});

test("action failures preserve known error objects and normalize unexpected failures", async () => {
  const { backend, actions } = await open();
  const storage = StorageError.notFound();
  vi.spyOn(backend.documents, "renameTab").mockRejectedValueOnce(storage).mockRejectedValueOnce("raw failure");
  expect(failure(await actions.renameTab(missing, "Name"))).toBe(storage);
  expect(failure(await actions.renameTab(missing, "Name"))).toMatchObject({ name: "DocumentError", reason: "persistenceFailed" });
});

// Node has no DOM package. A null-rendering probe needs only the root's event and focus
// interfaces; ReactDOM itself runs the real hook subscription and StrictMode effect replay.
function nullRoot() {
  const addEventListener = () => undefined;
  const removeEventListener = () => undefined;
  const doc = { nodeType: 9, addEventListener, removeEventListener, activeElement: null, body: null };
  const win = { document: doc, HTMLIFrameElement: class {}, event: undefined };
  Object.assign(doc, { defaultView: win });
  const container = {
    nodeType: 1, nodeName: "DIV", tagName: "DIV", namespaceURI: "http://www.w3.org/1999/xhtml",
    ownerDocument: doc, addEventListener, removeEventListener, textContent: "",
  };
  vi.stubGlobal("window", win);
  vi.stubGlobal("document", doc);
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  return createRoot(container as unknown as HTMLElement);
}

test("real React StrictMode replay subscribes once per hook, updates all views, and cleans up", async () => {
  const { backend, actions } = await open();
  const doc = success(await actions.createDocument({ kind: "empty" }));
  const id = doc.tabs[0]!.script.id;
  vi.mocked(useBackend).mockReturnValue(backend);
  const original = backend.documents.subscribe.bind(backend.documents);
  let subscribed = 0, unsubscribed = 0, active = 0;
  vi.spyOn(backend.documents, "subscribe").mockImplementation(listener => {
    subscribed++; active++;
    const off = original(listener);
    return () => { unsubscribed++; active--; off(); };
  });
  function readHooks() {
    return {
      list: useDocumentList(), document: useDocument(doc.id), tab: useTab(id),
      route: useDocumentRoute(route(doc.id, id)), deleted: useRecentlyDeleted(),
      recovery: useRecoveryEntries(), drafts: useDrafts(), actions: useDocumentActions(),
    };
  }
  let view: ReturnType<typeof readHooks> | undefined;
  function Probe() { view = readHooks(); return null; }
  const root = nullRoot();
  try {
    await act(async () => root.render(createElement(StrictMode, null, createElement(Probe))));
    expect(subscribed).toBe(14);
    expect(unsubscribed).toBe(7);
    expect(active).toBe(7);
    expect(view?.list.documents).toHaveLength(1);
    expect(view?.document.document?.id).toBe(doc.id);
    expect(view?.document.recoveryRequired).toBe(false);
    expect(view?.tab.kind).toBe("live");
    expect(view?.route.kind).toBe("live");
    expect(view?.recovery.entries).toEqual([]);
    const stableActions = view?.actions;
    await act(async () => { success(await actions.stageDraft(id, { body: "Draft" })); });
    expect(view?.drafts.drafts).toHaveLength(1);
    await act(async () => { success(await actions.deleteTab(id)); });
    expect(view?.tab.kind).toBe("deleted");
    expect(view?.route.kind).toBe("deleted");
    expect(view?.deleted.tabs).toHaveLength(1);
    expect(view?.drafts.recoveryDrafts).toHaveLength(1);
    expect(view?.actions).toBe(stableActions);
    expect(active).toBe(7);
    expect(subscribed).toBe(14);
  } finally {
    try { await act(async () => root.unmount()); }
    finally { vi.unstubAllGlobals(); }
  }
  expect(active).toBe(0);
  expect(unsubscribed).toBe(subscribed);
});

test("later copies are numbered, and a copy of a copy counts from the original's name", async () => {
  const { actions } = await open();
  const doc = success(await actions.createDocument({ kind: "text", title: "Pitch", body: "Good morning judges.", language: "en" }));
  const copy = success(await actions.duplicateDocument(doc.id));
  expect(copy.title).toBe("Pitch (copy)");
  expect(success(await actions.duplicateDocument(doc.id)).title).toBe("Pitch (copy 2)");
  expect(success(await actions.duplicateDocument(copy.id)).title).toBe("Pitch (copy 3)");
});

test("duplicate copies every tab and its practice settings but no takes; archive and reorder persist", async () => {
  const { backend, actions } = await open();
  const doc = success(await actions.createDocument({ kind: "text", title: "Pitch", tabTitle: "Opening", body: "Good morning judges.", language: "en" }));
  const second = success(await actions.addTab(doc.id, { title: "Close", body: "Thank you.", language: "ms", strictness: "meaning" }));
  await backend.scripts.setTargetDuration(90, second.script.id);
  await backend.scripts.setFadeSettings({ ...(await backend.scripts.fadeSettings(second.script.id)), cleanRoundsToHidden: 5 }, second.script.id);
  const copy = success(await actions.duplicateDocument(doc.id));
  expect(copy.id).not.toBe(doc.id);
  expect(copy.title).toBe("Pitch (copy)");
  expect(copy.tabs.map(t => [t.script.title, t.script.body, t.script.language, t.script.strictness]))
    .toEqual([["Opening", "Good morning judges.", "en", "verbatim"], ["Close", "Thank you.", "ms", "meaning"]]);
  expect(ids(copy).some(id => ids(doc).includes(id) || id === second.script.id)).toBe(false);
  const copied = copy.tabs[1]!.script.id;
  expect(await backend.scripts.targetDuration(copied)).toBe(90);
  expect((await backend.scripts.fadeSettings(copied)).cleanRoundsToHidden).toBe(5);
  expect(await backend.takes.takes(copied)).toEqual([]);
  expect(failure(await actions.duplicateDocument("00000000-0000-4000-8000-000000000000"))).toMatchObject({ reason: "notFound" });

  const visible = () => backend.documents.getSnapshot().documents.filter(d => !d.archived).map(d => d.id);
  success(await actions.reorderDocuments([copy.id, doc.id]));
  expect(visible()).toEqual([copy.id, doc.id]);
  success(await actions.setArchived(copy.id, true));
  expect(visible()).toEqual([doc.id]);
  expect(backend.documents.getSnapshot().documents.find(d => d.id === copy.id)?.archived).toBe(true);
  const reopened = await open(backend.database.factory);
  expect(reopened.backend.documents.getSnapshot().documents.filter(d => !d.archived).map(d => d.id)).toEqual([doc.id]);
  success(await reopened.actions.setArchived(copy.id, false));
  expect(reopened.backend.documents.getSnapshot().documents.filter(d => !d.archived).map(d => d.id)).toEqual([copy.id, doc.id]);
});

test("a new speech's first tab is named as a person would, not \"Tab 1\"", async () => {
  const { actions } = await open();
  expect(success(await actions.createDocument({ kind: "sample", language: "en" })).tabs[0]!.script.title).toBe("Main speech");
  expect(success(await actions.createDocument({ kind: "text", body: "Good morning.", language: "en" })).tabs[0]!.script.title).toBe("Main speech");
  expect(success(await actions.createDocument({ kind: "text", tabTitle: "Draft", body: "Good morning.", language: "en" })).tabs[0]!.script.title).toBe("Draft");
});
