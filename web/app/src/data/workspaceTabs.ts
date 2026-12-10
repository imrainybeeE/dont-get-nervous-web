// A document's tabs in the shape the workspace draws, and coach messages in the panel's shape.
import { Script, ScriptDocument } from "../../../src/ScriptModel/index.ts";
import type { CoachMessage } from "./coach.ts";
import type { DocumentView } from "./documents.ts";

export interface WorkspaceTab {
  id: string;
  name: string;
  script: Script;
  document?: ScriptDocument;
}

export interface WorkspaceMessage {
  id: string;
  role: "coach" | "me";
  text: string;
}

/** Parsing a script is the slow part, so a tab keeps its ScriptDocument until its text changes. */
const parsed = new WeakMap<object, Map<string, ScriptDocument>>();

export function workspaceTabs(view: DocumentView, cacheOwner: object = view): WorkspaceTab[] {
  let cache = parsed.get(cacheOwner);
  if (!cache) parsed.set(cacheOwner, cache = new Map());
  return view.tabs.map(({ script }) => {
    const key = `${script.id}:${Script.revision(script)}:${script.language}`;
    let document = cache.get(key);
    if (!document && script.body.trim() !== "") cache.set(key, document = new ScriptDocument(script));
    return { id: script.id, name: script.title, script, ...(document ? { document } : {}) };
  });
}

export function workspaceMessages(messages: readonly CoachMessage[]): WorkspaceMessage[] {
  return messages.flatMap((message): WorkspaceMessage[] => message.role === "user" ? [{ id: message.id, role: "me", text: message.text }]
    : message.role === "assistant" ? [{ id: message.id, role: "coach", text: message.text }] : []);
}
