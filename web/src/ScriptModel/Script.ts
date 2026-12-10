import { sha256 } from "@noble/hashes/sha2.js";
import {
  asObject,
  decodeRawValue,
  type JSONObject,
  type JSONValue,
  requiredField,
  asString,
} from "../Support/JSONCoding.ts";
import { newUUID, parseUUID, type UUID } from "../Support/UUID.ts";

export type ScriptLanguage = "en" | "zh" | "ms";

export const ScriptLanguage = {
  english: "en",
  mandarin: "zh",
  malay: "ms",
  allCases: ["en", "zh", "ms"],
  /** Recognition locale used until the user picks an accent. en-SG is the closest supported accent to Malaysian
   *  English. */
  defaultLocaleIdentifier(language: ScriptLanguage): string {
    switch (language) {
      case "en":
        return "en-SG";
      case "zh":
        return "zh-CN";
      case "ms":
        return "ms-MY";
    }
  },
} as const satisfies Record<string, unknown>;

export type Strictness = "verbatim" | "meaning";

export const Strictness = {
  /** Every word counts (speech contests, recitation). */
  verbatim: "verbatim",
  /** Hitting each sentence's key words in any wording counts (pitches, presentations). */
  meaning: "meaning",
  allCases: ["verbatim", "meaning"],
} as const satisfies Record<string, unknown>;

export interface Script {
  id: UUID;
  title: string;
  /** Plain text. Paragraphs are separated by blank lines; a paragraph whose first line starts with `#` is a section
   *  heading. */
  body: string;
  language: ScriptLanguage;
  localeIdentifier: string;
  strictness: Strictness;
}

export const Script = {
  make(fields: {
    id?: UUID;
    title: string;
    body: string;
    language: ScriptLanguage;
    localeIdentifier?: string | undefined;
    strictness?: Strictness;
  }): Script {
    return {
      id: fields.id ?? newUUID(),
      title: fields.title,
      body: fields.body,
      language: fields.language,
      localeIdentifier: fields.localeIdentifier ?? ScriptLanguage.defaultLocaleIdentifier(fields.language),
      strictness: fields.strictness ?? "verbatim",
    };
  },

  revision(script: Script): ScriptRevision {
    return ScriptRevision.make(script.body, script.language);
  },

  encode(script: Script): JSONObject {
    return {
      id: script.id,
      title: script.title,
      body: script.body,
      language: script.language,
      localeIdentifier: script.localeIdentifier,
      strictness: script.strictness,
    };
  },

  decode(value: JSONValue, path = ""): Script {
    const object = asObject(value, path);
    const id = parseUUID(requiredField(object, "id", asString, path));
    if (id === undefined) throw new Error(`${path}: id is not a UUID`);
    return {
      id,
      title: requiredField(object, "title", asString, path),
      body: requiredField(object, "body", asString, path),
      language: requiredField(object, "language", (v, p) => decodeRawValue(v, ScriptLanguage.allCases, p), path),
      localeIdentifier: requiredField(object, "localeIdentifier", asString, path),
      strictness: requiredField(object, "strictness", (v, p) => decodeRawValue(v, Strictness.allCases, p), path),
    };
  },
};

/** Identifies one version of a script's text. Mastery and takes are tied to a revision. */
export type ScriptRevision = string;

export const ScriptRevision = {
  make(body: string, language: ScriptLanguage): ScriptRevision {
    const normalized = body.replaceAll("\r\n", "\n");
    const digest = sha256(new TextEncoder().encode(language + "\u{1F}" + normalized));
    return [...digest.subarray(0, 12)].map((byte) => byte.toString(16).padStart(2, "0")).join("");
  },
};
