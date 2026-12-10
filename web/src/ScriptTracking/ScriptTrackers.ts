import type { ScriptDocument, Strictness } from "../ScriptModel/index.ts";
import { MeaningTracker } from "./MeaningTracker.ts";
import type { ScriptTracker } from "./Types.ts";
import { VerbatimTracker } from "./VerbatimTracker.ts";

export const ScriptTrackers = {
  /** The tracker for a script's strictness setting. */
  make(document: ScriptDocument, strictness: Strictness): ScriptTracker {
    switch (strictness) {
      case "verbatim": return new VerbatimTracker(document);
      case "meaning": return new MeaningTracker(document);
    }
  },
};
