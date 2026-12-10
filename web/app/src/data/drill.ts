import { useMemo, useSyncExternalStore } from "react";
import { ScriptDocument, type Script } from "../../../src/ScriptModel/index.ts";
import { TakeDetail, TakeMode } from "../../../src/RehearsalAnalysis/index.ts";
import type { Range } from "../../../src/Support/Range.ts";
import { StorageError } from "../../../src/Storage/index.ts";
import type { Backend } from "../backend/Backend.ts";
import { useBackend } from "../backend/BackendContext.tsx";
import { RehearsalController, type RehearsalOptions, type DrillProgress } from "./rehearsal.ts";
import { messageForError, type StudentMessage } from "./messages.ts";

/** How long a part is: in words, or in characters for Mandarin, as its reports count. */
export function drillSize(document: ScriptDocument, tokens: Range): string {
  const part = document.tokens.slice(tokens.lowerBound, tokens.upperBound);
  if (document.language !== "zh") return part.length === 1 ? "1 word" : `${part.length} words`;
  const characters = part.reduce((sum, token) => sum + (token.text.match(/\p{Script=Han}/gu)?.length ?? 0), 0);
  return characters === 1 ? "1 character" : `${characters} characters`;
}

export type DrillSelection = { kind: "section" | "sentence"; index: number } | { kind: "custom"; tokens: Range };
export type DrillError = { reason: "invalidRange" | "invalidPassCount" | "scriptChanged" | "unavailable"; message: StudentMessage };
export type DrillResult<T> = { ok: true; value: T } | { ok: false; error: DrillError };
export interface DrillRange {
  readonly selection: DrillSelection;
  readonly tokens: Readonly<Range>;
  readonly text: string;
  readonly revision: string;
}
export interface TroubleWord {
  readonly index: number;
  readonly text: string;
  readonly missed: number;
  readonly hinted: number;
}
const errorText: Record<DrillError["reason"], string> = {
  invalidRange: "Choose a part of your speech with at least one word.",
  invalidPassCount: "Choose a positive whole number of clean attempts.",
  scriptChanged: "The speech has changed. Choose the part again.",
  unavailable: "Could not open practice for this speech.",
};
function error(reason: DrillError["reason"], cause?: unknown): DrillResult<never> {
  return { ok: false, error: { reason, message: reason === "unavailable" && cause !== undefined
    ? messageForError(cause) : { text: errorText[reason], fix: "Review the practice selection and try again.", action: "retry" } } };
}
function valid(document: ScriptDocument, tokens: Range): boolean {
  return Number.isSafeInteger(tokens.lowerBound) && Number.isSafeInteger(tokens.upperBound)
    && tokens.lowerBound >= 0 && tokens.upperBound > tokens.lowerBound && tokens.upperBound <= document.tokens.length;
}
export function resolveDrillRange(document: ScriptDocument, selection: DrillSelection): DrillResult<DrillRange> {
  const tokens = selection.kind === "custom" ? selection.tokens : selection.kind === "section"
    ? document.sections[selection.index]?.tokenRange : document.sentences[selection.index]?.tokenRange;
  if (!tokens || !valid(document, tokens)) return error("invalidRange");
  const first = document.tokens[tokens.lowerBound]!, last = document.tokens[tokens.upperBound - 1]!;
  return { ok: true, value: { selection: structuredClone(selection), tokens: { ...tokens }, revision: document.revision,
    text: document.body.slice(first.utf16Range.lowerBound, last.utf16Range.upperBound) } };
}
export function drillRanges(document: ScriptDocument): readonly DrillRange[] {
  const choices: DrillSelection[] = [
    ...document.sections.map(({ index }): DrillSelection => ({ kind: "section", index })),
    ...document.sentences.map(({ index }): DrillSelection => ({ kind: "sentence", index })),
  ];
  return choices.flatMap(choice => { const result = resolveDrillRange(document, choice); return result.ok ? [result.value] : []; });
}

/** Use the backend's pass records verbatim. A clean streak is not the total clean attempts. */
export function drillCounts(progress: DrillProgress | undefined) {
  return { passes: progress?.passes.length ?? 0, cleanAttempts: progress?.passes.filter(pass => pass.clean).length ?? 0,
    cleanStreak: progress?.cleanStreak ?? 0, needed: progress?.needed, complete: progress?.isComplete ?? false };
}

export async function drillTroubleWords(backend: Backend, script: Script, range: DrillRange, demo = backend.demoMode): Promise<DrillResult<readonly TroubleWord[]>> {
  const document = new ScriptDocument(script);
  if (range.revision !== document.revision) return error("scriptChanged");
  if (!valid(document, range.tokens)) return error("invalidRange");
  try {
    if (backend.deviceRemoved) throw StorageError.notFound();
    const { takes } = backend.takeLibrary(demo);
    const rows = await takes.takes(script.id);
    const raw = await Promise.all(rows.filter(row => row.revision === document.revision).map(row => takes.detail(row.id)));
    const details = raw.flatMap(detail => detail?.scriptID === script.id && detail.revision === document.revision
      ? [TakeDetail.aligned(detail, document)] : []);
    if (backend.deviceRemoved) throw StorageError.notFound();
    const words: TroubleWord[] = [];
    for (let i = range.tokens.lowerBound; i < range.tokens.upperBound; i++) {
      let missed = 0, hinted = 0;
      for (const detail of details) {
        if (detail.mode.kind === "drill" && (i < detail.mode.tokens.lowerBound || i >= detail.mode.tokens.upperBound)) continue;
        const outcome = detail.outcomes[i];
        if (outcome === "missed") missed++;
        if (outcome === "hintedInitial" || outcome === "hintedFull") hinted++;
      }
      if (missed || hinted) words.push({ index: i, text: document.tokens[i]!.text, missed, hinted });
    }
    return { ok: true, value: words };
  } catch (cause) { return error("unavailable", cause); }
}

/** Construct only on an explicit user action; RehearsalController owns capture and saving. */
export async function createDrill(backend: Backend, scriptID: string, range: DrillRange, cleanPassesNeeded: number, options: RehearsalOptions = {}): Promise<DrillResult<RehearsalController>> {
  if (!Number.isSafeInteger(cleanPassesNeeded) || cleanPassesNeeded < 1) return error("invalidPassCount");
  try {
    if (backend.deviceRemoved) throw StorageError.notFound();
    const tab = await backend.documents.getTab(scriptID);
    if (!tab) throw StorageError.notFound();
    const document = new ScriptDocument(tab.tab.script);
    if (document.revision !== range.revision) return error("scriptChanged");
    if (!valid(document, range.tokens)) return error("invalidRange");
    return { ok: true, value: new RehearsalController(backend, tab.tab.script.id,
      TakeMode.drill(range.tokens, cleanPassesNeeded), { ...options, demo: options.demo ?? backend.demoMode }) };
  } catch (cause) { return error("unavailable", cause); }
}

export interface DrillHistorySnapshot {
  readonly words: readonly TroubleWord[];
  readonly loading: boolean;
  readonly error: DrillError | undefined;
}
export class DrillHistory {
  #state: DrillHistorySnapshot = { words: [], loading: true, error: undefined };
  #listeners = new Set<() => void>();
  #unsubscribe: (() => void) | undefined;
  #generation = 0;
  readonly backend: Backend;
  readonly script: Script;
  readonly range: DrillRange;
  readonly demo: boolean;
  constructor(backend: Backend, script: Script, range: DrillRange, demo: boolean) {
    this.backend = backend; this.script = script; this.range = range; this.demo = demo;
  }
  getSnapshot = (): DrillHistorySnapshot => this.#state;
  subscribe = (listener: () => void): (() => void) => {
    this.#listeners.add(listener);
    if (!this.#unsubscribe) {
      this.#unsubscribe = this.backend.subscribe(() => { void this.refresh(); });
      void this.refresh();
    }
    return () => {
      this.#listeners.delete(listener);
      if (!this.#listeners.size) { this.#unsubscribe?.(); this.#unsubscribe = undefined; }
    };
  };
  refresh = async (): Promise<void> => {
    const generation = ++this.#generation;
    const result = await drillTroubleWords(this.backend, this.script, this.range, this.demo);
    if (generation !== this.#generation) return;
    this.#state = result.ok ? { words: result.value, loading: false, error: undefined }
      : { words: [], loading: false, error: result.error };
    for (const listener of [...this.#listeners]) listener();
  };
}
export function useDrillHistory(script: Script, range: DrillRange, demo: boolean): { controller: DrillHistory; state: DrillHistorySnapshot } {
  const backend = useBackend();
  const controller = useMemo(() => new DrillHistory(backend, script, range, demo), [backend, script, range, demo]);
  const state = useSyncExternalStore(controller.subscribe, controller.getSnapshot, controller.getSnapshot);
  return { controller, state };
}
