import type { Script, ScriptDocument } from "../../../src/ScriptModel/index.ts";

/** One tab of a speech, as the workspace shows it. */
export interface Tab { id: string; name: string; script?: Script; document?: ScriptDocument }
/** One message in the coach panel. */
export interface Message { role: "coach" | "me"; text: string; bold?: boolean }
