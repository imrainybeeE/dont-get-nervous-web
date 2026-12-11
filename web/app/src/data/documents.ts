import { useCallback, useMemo, useSyncExternalStore } from "react";
import type { ScriptLanguage } from "../../../src/ScriptModel/index.ts";
import {
  DocumentError, StorageError, type DeletedDocumentView, type DeletedTabView,
  type DocumentDraft, type DocumentSnapshot, type DocumentView, type MigrationRecoveryEntry,
  type NewTab, type RestoreResult, type StoredScript, type UndoToken,
} from "../../../src/Storage/index.ts";
import { parseUUID, type UUID } from "../../../src/Support/UUID.ts";
import type { Backend } from "../backend/Backend.ts";
import { useBackend } from "../backend/BackendContext.tsx";
import { sampleScripts } from "../backend/sampleScripts.ts";
import { shortTitle } from "./shortTitle.ts";
export { shortTitle };

export type { DeletedDocumentView, DeletedTabView, DocumentDraft, DocumentView, MigrationRecoveryEntry, NewTab, RestoreResult, StoredScript };

/** UI operations always resolve to a typed result, including storage failures. */
export type DocumentActionError = DocumentError | StorageError;
export type DocumentResult<T> = { ok: true; value: T } | { ok: false; error: DocumentActionError };
export type DocumentUndo = () => Promise<DocumentResult<RestoreResult>>;

async function result<T>(operation: () => Promise<T>): Promise<DocumentResult<T>> {
  try {
    return { ok: true, value: await operation() };
  } catch (error) {
    return { ok: false, error: error instanceof DocumentError || error instanceof StorageError
      ? error : new DocumentError("persistenceFailed") };
  }
}

type CreateFields = Omit<NewTab, "title" | "body"> & { title?: string; tabTitle?: string };
export type CreateDocumentInput =
  | (CreateFields & { kind: "empty" })
  | (CreateFields & { kind: "text"; body: string })
  | (Omit<CreateFields, "language"> & { kind: "sample"; language: ScriptLanguage });

/** The segmenter ends a sentence after any honorific ("Mr. | Tan"), and never before a lowercase word, which recognised
 * handwriting often starts a sentence with ("team. we"). */
const honorific = /\b(?:Mr|Mrs|Ms|Dr|Prof|En|Pn|Tn|Cik)\.\s*$/u;
/** An opening that only greets the room, which says nothing about the speech. */
const salutation = /^(?:my name is|nama saya|我叫|我的名字是|good (?:morning|afternoon|evening)|ladies and gentlemen|honou?rable|dear |greetings|hello|hi |thank you|thanks|assalamualaikum|salam |selamat (?:pagi|petang|tengah hari|sejahtera)|yang (?:amat )?(?:berbahagia|dihormati|berhormat|mulia)|tuan pengerusi|terima kasih|尊敬的|各位|大家好|早上好|下午好|老师们|同学们|谢谢|感谢)/iu;
/** "I am Wei Jie", "Saya Aina": a self-introduction by name (a capital after it), which says nothing about the speech. */
const introduction = /^(?:I am|I'm|Saya(?: ialah)?) \p{Lu}/u;
const greets = (text: string) => salutation.test(text) || introduction.test(text);
/** Who a greeting addresses ("teachers", "para hakim", "同学们"): a greeting's comma followed by these is still the greeting. */
const addressees = /\b(?:mr|mrs|ms|dr|prof|en|pn|tn|cik|tuan|puan|para|yang|guru|guru-guru|cikgu|rakan|rakan-rakan|hakim|barisan|sekalian|semua|hadirin|judges?|teachers?|friends?|everyone|everybody|all|students?|guests?|audience|principal|members?|panel|ladies|gentlemen|distinguished|honou?rable|dear|fellow|chair(?:person)?)\b|老师|同学|评委|校长|来宾|朋友|各位|大家|主持人/iu;
/** A sentence without the greeting it opens with ("Ladies and gentlemen, the river is dying" → "The river is dying"). */
function withoutGreeting(sentence: string): string {
  let rest = sentence;
  // The greeting goes, and so does each clause after it that only says who it greets ("…, distinguished guests, …").
  for (let greeted = false; ;) {
    const found = /^([^,，]+)[,，]\s*(\S.*)$/su.exec(rest);
    if (!found || !(greets(found[1]!) || (greeted && addressedTo.test(found[1]!)))) break;
    greeted = true;
    rest = found[2]!;
  }
  // Nothing but the people greeted is left ("Good morning, teachers and friends."): that is still the greeting.
  if (rest === sentence || addressedTo.test(rest.split(/[,，.!?。！？]/u)[0]!)) return sentence;
  rest = rest.replace(/^(?:and|dan)\s+/iu, "").replace(/^和/u, "");
  return rest.charAt(0).toLocaleUpperCase() + rest.slice(1);
}
/** A clause that starts by naming who is greeted. */
const addressedTo = new RegExp(`^(?:and |dan |和)?(?:the |my |our )?(?:${addressees.source})`, "iu");
/** Words that only announce the topic ("Today I will talk about …"); what follows them names the speech. */
const leadIns = [
  /\bI(?:'d| would| will|'ll|'m going to| am going to| want to| wish to| hope to| shall|'m here to| am here to)?(?: like to)? (?:talk|speak|tell you|share|present|discuss)(?: with you| to you| with everyone)? (?:about|on) /iu,
  /\bI(?:'d| would| will|'ll|'m going to| am going to| want to| hope to)?(?: like to)? (?:explain|show you|describe) /iu,
  // "I want to share why …": the question word starts the topic, so it stays.
  /\bI(?:'d| would| will|'ll|'m going to| am going to| want to| hope to)?(?: like to)? (?:talk|speak|tell you|share|explain|show you)(?: with you| to you| with everyone)? (?=(?:why|how|what|when|where|who) )/iu,
  /\bhave you ever (?:wondered|thought about|asked yourself) /iu,
  /\b(?:my speech|this speech|my talk)(?: today)? is (?:about|on) |\bthe (?:topic|title) of my speech(?: today)? is:? |\b(?:today,? )?my (?:topic|title)(?: today)? is:? /iu,
  /\bsaya (?:ingin |mahu |hendak |akan )?(?:bercakap|bercerita|berkongsi|berucap|membincangkan|menyampaikan (?:pidato|ucapan)) (?:tentang|mengenai|berkenaan) /iu,
  /\b(?:tajuk|topik)(?: (?:pidato|ucapan))? saya (?:pada )?(?:hari ini )?(?:ialah|adalah) |\bpidato saya (?:pada )?(?:hari ini )?(?:adalah )?(?:tentang|mengenai|bertajuk) /iu,
  /我(?:今天)?(?:想|要|将|希望)?(?:和|跟|与|向)?(?:大家)?(?:谈谈|谈一谈|分享|讲讲|讲一讲|说说|聊聊|介绍)(?:一下)?(?:关于)?|我(?:今天)?(?:演讲|讲)?的(?:题目|主题)是|我(?:今天)?(?:想|要|将)?(?:讲|说|谈|分享)的是/u,
];
/** The topic a lead-in announces, as a title ("Today I want to talk about why we sleep" → "Why we sleep"), when it is
 *  more than a word. */
function topicOf(sentence: string): string | undefined {
  for (const leadIn of leadIns) {
    const found = leadIn.exec(sentence);
    if (!found) continue;
    // "I will talk about rivers today": the time it is said isn't part of the topic.
    const topic = sentence.slice(found.index + found[0].length).replace(/^[\s:：,，、]+/u, "").trim().replace(/[.!?。！？]+$/u, "").replace(/,?\s*(?:today|this morning|hari ini)$|今天$/iu, "")
      // Unpunctuated dictation runs on into the closing thanks.
      .replace(/[\s,，]*(?:\b(?:thank you|thanks|terima kasih|sekian)(?: (?:very much|so much|everyone|all|semua|sekalian))?|谢谢(?:大家)?)$/iu, "")
      // "…tentang tajuk: Kepentingan Membaca", "…题目是《保护环境》": the label and the title marks aren't the title.
      .replace(/^\p{L}+\s*[:：]\s*(?=\S)/u, "").replace(/^《(.+)》$/u, "$1");
    const enough = /\p{Script=Han}/u.test(topic) ? [...topic].length >= 2 : topic.split(/\s+/u).length >= 2;
    if (enough) return topic.charAt(0).toLocaleUpperCase() + topic.slice(1);
  }
  return undefined;
}
/** Words that show a line only addresses people ("Para hakim yang dihormati", "Respected judges:"). */
const respectful = /dihormati|berbahagia|berhormat|\bhormat|respected|esteemed|honou?rable|distinguished|\bdear\b|尊敬|亲爱/iu;
const scripts = ["Latin", "Han", "Arabic", "Tamil", "Devanagari", "Thai", "Hangul", "Cyrillic"].map(name => new RegExp(`\\p{Script=${name}}`, "gu"));
/** The writing system most of the text is in (its index in `scripts`). */
const mainScript = (text: string) => scripts.map(script => text.match(script)?.length ?? 0).reduce((best, count, index, all) => count > all[best]! ? index : best, 0);

/** The first sentence that isn't only a greeting (the greeting when nothing else follows). A sentence that only
 * addresses people, or one in another language than the speech (a greeting in each of the audience's languages), is
 * passed over too. */
function firstSentence(prose: string): string | undefined {
  const main = mainScript(prose);
  const parts = [...new Intl.Segmenter(undefined, { granularity: "sentence" }).segment(prose)].map(part => part.segment);
  const next = () => {
    let sentence = parts.shift();
    while (sentence !== undefined && honorific.test(sentence) && parts.length) sentence += parts.shift();
    return sentence?.split(/(?<=\p{Ll}{2}[.!?])\s+(?=\p{Ll})/u)[0]?.trim();
  };
  let sentence = next();
  // A greeting that runs into the topic ("Ladies and gentlemen, today I will talk about …") is kept for its topic.
  // So is a short sentence after it that only names who is greeted ("Assalamualaikum. Para hakim yang dihormati. …").
  let greeted = false;
  while (sentence !== undefined && !topicOf(sentence) && parts.some(part => part.trim())
    && (greets(sentence) || mainScript(sentence) !== main
      || (addressedTo.test(sentence) && sentence.split(/\s+/u).length <= 8 && (greeted || respectful.test(sentence) || /[:：]$/u.test(sentence))))) {
    greeted = true;
    sentence = next() ?? sentence;
  }
  return sentence;
}

/** Whether a line only opens the speech: it greets, addresses the room, announces the topic or leads into the next line. */
export function onlyOpens(line: string): boolean {
  return greets(line) || /[:：]$/u.test(line) || topicOf(line) !== undefined || addressedTo.test(line) && respectful.test(line);
}

/** Lines as prose: a line break ends a sentence, unless the line runs on into the next (a colon at its end, or a
 *  sentence wrapped mid-way, so the next line goes on in lowercase or in Han). */
function runOn(lines: readonly string[]): string {
  return lines.reduce((text, line, index) => {
    if (index === 0) return line;
    const before = lines[index - 1]!;
    const han = /\p{Script=Han}$/u.test(before) && /^\p{Script=Han}/u.test(line);
    const continues = /[:：]$/u.test(before) || !/[.!?。！？…;；"”’)）》」]$/u.test(before) && (/^\p{Ll}/u.test(line) || han);
    return text + (continues ? /[\p{Script=Han}：]$/u.test(before) ? "" : " " : "\n") + line;
  }, "");
}

/** A new speech's title from its text: the first heading (without #), else the first sentence, made short enough
 * (`shortTitle`). "Untitled speech" only when there is no text. */
export function titleFromText(body: string, limit = 40): string {
  const lines = body.split(/\r?\n/).map(line => line.trim()).filter(Boolean);
  const heading = lines.find(line => /^#{1,6}\s+\S/.test(line))?.replace(/^#+\s*/, "");
  const prose = runOn(lines.filter(line => !/^#{1,6}\s/.test(line)));
  const first = heading ?? firstSentence(prose);
  if (!first) return "Untitled speech";
  const title = topicOf(first) ?? (heading ? first : withoutGreeting(first));
  // A title a word or so over is kept whole: cutting it would drop the word that matters ("… why the sky is blue").
  const whole = title.trim().replace(/[.。]$/u, "");
  if (!/\p{Script=Han}/u.test(whole) && [...whole].length <= limit + 10 && !/[,，;]/u.test(whole)) return whole;
  return shortTitle(title, limit);
}


/** A new speech's first tab, named as a person would rather than the store's "Tab 1" (later tabs are "Untitled tab"). */
const firstTab = "Main speech";

/** Only bundled public samples are offered. Each explicit creation makes a new document. */
export const documentSamples: readonly { title: string; language: ScriptLanguage }[] =
  sampleScripts.map(({ title, language }) => ({ title, language }));

/** Actions are bound to one backend, with no additional cache or optimistic writes. */
export function createDocumentActions(backend: Pick<Backend, "documents" | "tabEditor"> & Partial<Pick<Backend, "scripts">>) {
  const { documents, tabEditor, scripts } = backend;
  const undo = (token: UndoToken): DocumentUndo => () => result(() => token.kind === "document"
    ? documents.restoreDocument(token.targetID, [token.deleteID])
    : documents.restoreTab(token.targetID, [token.deleteID]));

  return {
    createDocument: (input: CreateDocumentInput): Promise<DocumentResult<DocumentView>> => result(async () => {
      if (input.kind === "sample") {
        const { kind, language, ...fields } = input;
        const sample = sampleScripts.find(s => s.language === language);
        if (!sample) throw new DocumentError("notFound");
        return documents.create({ ...fields, title: fields.title ?? sample.title, tabTitle: fields.tabTitle ?? firstTab, body: sample.body, language });
      }
      const { kind, ...fields } = input;
      return documents.create({ ...fields, title: fields.title ?? (input.kind === "text" ? titleFromText(input.body) : "Untitled speech"), tabTitle: fields.tabTitle ?? firstTab });
    }),
    addTab: (documentID: UUID, input?: NewTab) => result(() => documents.addTab(documentID, input)),
    renameTab: (scriptID: UUID, title: string) => result(() => documents.renameTab(scriptID, title)),
    renameDocument: (documentID: UUID, title: string) => result(() => documents.renameDocument(documentID, title)),
    /** A new document "<title> (copy)" with a copy of every tab, in one transaction; no takes. Each tab's practice
     *  settings (fading, hints, target time) are copied after; if that fails the copy keeps the defaults. */
    duplicateDocument: (documentID: UUID): Promise<DocumentResult<DocumentView>> => result(async () => {
      const source = (await documents.document(documentID))?.tabs ?? [];
      const copy = await documents.duplicate(documentID);
      await Promise.all(copy.tabs.map(async (tab, index) => {
        const from = source[index]?.script.id;
        if (!from || !scripts) return;
        const [fade, hints, target] = await Promise.all([scripts.fadeSettings(from), scripts.hintSettings(from), scripts.targetDuration(from)]);
        await scripts.setFadeSettings(fade, tab.script.id);
        await scripts.setHintSettings(hints, tab.script.id);
        if (target !== undefined) await scripts.setTargetDuration(target, tab.script.id);
      })).catch(() => undefined);
      return copy;
    }),
    setArchived: (documentID: UUID, archived: boolean) => result(() => documents.setArchived(documentID, archived)),
    /** The visible (unarchived) order; documents left out keep their places after these. */
    reorderDocuments: (documentIDs: readonly UUID[]) => result(() => documents.reorderDocuments([...documentIDs])),
    reorderTabs: (documentID: UUID, scriptIDs: readonly UUID[]) => result(() => documents.reorderTabs(documentID, [...scriptIDs])),
    moveTab: (scriptID: UUID, fromDocumentID: UUID, toDocumentID: UUID, beforeScriptID?: UUID) =>
      result(() => documents.moveTab(scriptID, fromDocumentID, toDocumentID, beforeScriptID)),
    deleteTab: (scriptID: UUID): Promise<DocumentResult<DocumentUndo>> =>
      result(async () => undo(await documents.deleteTab(scriptID))),
    deleteDocument: (documentID: UUID): Promise<DocumentResult<DocumentUndo>> =>
      result(async () => undo(await documents.deleteDocument(documentID))),
    restoreTab: (scriptID: UUID, deleteIDs?: readonly UUID[]) =>
      result(() => documents.restoreTab(scriptID, deleteIDs && [...deleteIDs])),
    restoreDocument: (documentID: UUID, deleteIDs?: readonly UUID[]) =>
      result(() => documents.restoreDocument(documentID, deleteIDs && [...deleteIDs])),
    restoreLegacyTab: (scriptID: UUID, expectedDeletedAt: Date) =>
      result(() => documents.restoreLegacyTab(scriptID, expectedDeletedAt)),
    removeForGood: (kind: "document" | "tab", id: UUID) => result(() => documents.removeForGood(kind, id)),
    recoverGroup: (entryID: UUID, input: { title?: string; scriptIDs: readonly UUID[] }) =>
      result(() => documents.recoverGroup(entryID, { ...input, scriptIDs: [...input.scriptIDs] })),
    stageDraft: (scriptID: UUID, fields: NewTab) => result(() => tabEditor.stageDraft(scriptID, fields)),
    saveDraft: (scriptID: UUID) => result(() => tabEditor.saveDraft(scriptID)),
    discardDraft: (scriptID: UUID) => result(() => tabEditor.discardDraft(scriptID)),
    refresh: () => result(async () => {
      await documents.refresh();
      const snapshot = documents.getSnapshot();
      if (snapshot.status !== "ready") throw snapshot.error ?? new DocumentError("pendingData");
    }),
  };
}

export type DocumentActions = ReturnType<typeof createDocumentActions>;

export function useDocumentActions(): DocumentActions {
  const backend = useBackend();
  return useMemo(() => createDocumentActions(backend), [backend]);
}

/** Stable snapshot identity comes from the repository. StrictMode may subscribe twice;
 * neither subscribing nor rendering opens another database or performs a mutation. */
export function useDocumentSnapshot(): DocumentSnapshot {
  const documents = useBackend().documents;
  const subscribe = useCallback((listener: () => void) => documents.subscribe(listener), [documents]);
  const getSnapshot = useCallback(() => documents.getSnapshot(), [documents]);
  return useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
}

type ReadState = Pick<DocumentSnapshot, "status" | "error">;
const ready = (snapshot: DocumentSnapshot) => snapshot.status === "ready" && !snapshot.error;
const readState = ({ status, error }: DocumentSnapshot): ReadState => ({ status, error });

export function useDocumentList({ includeArchived = false }: { includeArchived?: boolean } = {}):
  ReadState & { documents: readonly DocumentView[] } {
  const snapshot = useDocumentSnapshot();
  return useMemo(() => ({
    ...readState(snapshot),
    documents: ready(snapshot) ? snapshot.documents.filter(d => includeArchived || !d.archived) : [],
  }), [snapshot, includeArchived]);
}

export function useDocument(documentID: UUID): ReadState & { document?: DocumentView; recoveryRequired: boolean } {
  const snapshot = useDocumentSnapshot();
  const id = parseUUID(documentID);
  const document = ready(snapshot) ? snapshot.documents.find(d => d.id === id) : undefined;
  return { ...readState(snapshot), document, recoveryRequired: document?.recoveryRequired ?? false };
}

export function useRecentlyDeleted(): ReadState & {
  documents: readonly DeletedDocumentView[]; tabs: readonly DeletedTabView[];
} {
  const snapshot = useDocumentSnapshot();
  return {
    ...readState(snapshot),
    documents: ready(snapshot) ? snapshot.deletedDocuments : [],
    tabs: ready(snapshot) ? snapshot.deletedTabs : [],
  };
}

export function useRecoveryEntries(): ReadState & { entries: readonly MigrationRecoveryEntry[] } {
  const snapshot = useDocumentSnapshot();
  return { ...readState(snapshot), entries: ready(snapshot) ? snapshot.recoveryEntries : [] };
}

type RouteIdentity = { documentID: UUID; scriptID: UUID; canonicalHash: string; draft?: Readonly<NewTab> };
export type DocumentRoute =
  | (RouteIdentity & { kind: "live"; document: DocumentView; tab: StoredScript })
  | (RouteIdentity & { kind: "deleted"; reason: "tab" | "document" | "legacy";
      deletedTab?: DeletedTabView; deletedDocument?: DeletedDocumentView })
  | { kind: "unavailable"; reason: "invalidRoute" | "loading" | "error" | "pendingData" | "notFound" | "recoveryRequired";
      documentID?: UUID; scriptID?: UUID; document?: DocumentView; draft?: Readonly<NewTab>; error?: DocumentActionError };

/** The route follows script identity, including after a move on another device.
 * A failed projection, missing payload or quarantined document is never proof of deletion. */
export function resolveTab(snapshot: DocumentSnapshot, scriptID: UUID, requestedDocumentID?: UUID): DocumentRoute {
  const id = parseUUID(scriptID);
  const requested = requestedDocumentID === undefined ? undefined : parseUUID(requestedDocumentID);
  if (!id || (requestedDocumentID !== undefined && !requested)) return { kind: "unavailable", reason: "invalidRoute" };
  if (snapshot.status === "error" || snapshot.error)
    return { kind: "unavailable", reason: "error", scriptID: id, documentID: requested, error: snapshot.error };
  if (!ready(snapshot)) return { kind: "unavailable", reason: "loading", scriptID: id, documentID: requested };

  const draft = snapshot.drafts.find(d => d.id === id)?.fields;
  const identity = (documentID: UUID): RouteIdentity => ({
    documentID, scriptID: id, canonicalHash: "#/doc/" + documentID + "/" + id, draft,
  });
  const live = snapshot.documents.find(d => d.tabs.some(t => t.script.id === id) || d.pendingTabIDs.includes(id));
  if (live?.recoveryRequired) return {
    kind: "unavailable", reason: "recoveryRequired", documentID: live.id, scriptID: id, document: live, draft,
  };
  if (live) {
    const tab = live.tabs.find(t => t.script.id === id);
    if (tab) return { kind: "live", ...identity(live.id), document: live, tab };
    return { kind: "unavailable", reason: "pendingData", scriptID: id, documentID: live.id, document: live, draft };
  }

  const deletedTab = snapshot.deletedTabs.find(t => t.scriptID === id);
  const deletedDocument = snapshot.deletedDocuments.find(({ document }) =>
    document.tabs.some(t => t.script.id === id) || document.pendingTabIDs.includes(id)
    || (deletedTab?.documentID === document.id));
  // An individually deleted tab can also have a deleted parent; the UI must expose both.
  if (deletedTab) return { kind: "deleted", ...identity(deletedTab.documentID),
    reason: deletedTab.deleteIDs.length ? "tab" : "legacy", deletedTab, deletedDocument };
  if (deletedDocument) return { kind: "deleted", ...identity(deletedDocument.document.id),
    reason: "document", deletedDocument };

  return { kind: "unavailable", reason: "notFound", documentID: requested, scriptID: id, draft };
}

/** Parse the exact workspace hash. Invalid IDs or extra route segments never select a tab. */
export function resolveDocumentRoute(snapshot: DocumentSnapshot, link: string): DocumentRoute {
  // A link mangled on its way (an encoded slash, a query added by an app that shared it) still names its speech.
  let hash = link.replace(/\?.*$/su, "").replace(/(?<=.)#.*$/su, "");
  try { hash = decodeURIComponent(hash); } catch { /* left as it came */ }
  // A link to a speech without a tab, or with a tab part that can't be one ("//x", "/a/b"), opens its first tab (the
  // route then moves to that tab's own link).
  const speech = /^#\/doc\/([^/]+)(?:\/?|\/(?![^/]+$).*)$/.exec(hash)?.[1];
  if (speech) {
    if (!ready(snapshot)) return resolveTab(snapshot, speech, speech);
    const document = snapshot.documents.find(d => d.id === speech) ?? snapshot.deletedDocuments.find(({ document }) => document.id === speech)?.document;
    const first = document?.tabs[0]?.script.id ?? document?.pendingTabIDs[0];
    return first ? resolveTab(snapshot, first, speech) : { kind: "unavailable", reason: "notFound", documentID: parseUUID(speech) };
  }
  const match = /^#\/doc\/([^/]+)\/([^/]+)$/.exec(hash);
  if (!match?.[1] || !match[2]) return { kind: "unavailable", reason: "invalidRoute" };
  const route = resolveTab(snapshot, match[2], match[1]);
  // The speech is here but the tab isn't (an old or mistyped link, or a tab removed on another device): the speech
  // opens at its first tab.
  if (route.kind === "unavailable" && (route.reason === "notFound" || route.reason === "invalidRoute")) {
    const first = snapshot.documents.find(d => d.id === match[1])?.tabs[0]?.script.id;
    if (first) return resolveTab(snapshot, first, match[1]);
  }
  return route;
}

export function useTab(scriptID: UUID): DocumentRoute {
  const snapshot = useDocumentSnapshot();
  return useMemo(() => resolveTab(snapshot, scriptID), [snapshot, scriptID]);
}

export function useDocumentRoute(hash: string): DocumentRoute {
  const snapshot = useDocumentSnapshot();
  return useMemo(() => resolveDocumentRoute(snapshot, hash), [snapshot, hash]);
}

/** Recovery drafts stay visible even when their original script no longer has a live route. */
export function useDrafts(): ReadState & { drafts: readonly DocumentDraft[]; recoveryDrafts: readonly DocumentDraft[] } {
  const snapshot = useDocumentSnapshot();
  return useMemo(() => ({
    ...readState(snapshot),
    drafts: ready(snapshot) ? snapshot.drafts : [],
    recoveryDrafts: ready(snapshot) ? snapshot.drafts.filter(d => resolveTab(snapshot, d.id).kind !== "live") : [],
  }), [snapshot]);
}
