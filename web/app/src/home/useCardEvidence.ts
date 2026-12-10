import { useEffect, useMemo, useState } from "react";
import { Script } from "../../../src/ScriptModel/index.ts";
import { useBackend } from "../backend/BackendContext.tsx";
import type { Backend } from "../backend/Backend.ts";
import type { StoredScript } from "../data/documents.ts";
import { TakesController } from "../data/takes.ts";
import { lastTime } from "./homeLogic.ts";

/** A card's evidence line, or null when there is none to show (the takes couldn't be read). */
export type EvidenceLine = string | null;

export function evidenceKey(script: StoredScript["script"]): string {
  return script.id + " " + Script.revision(script);
}

// The last lines read, so Home comes back with its cards on its first frame (and a speech's page can close back into its
// card); each visit reads them again and replaces any that changed.
const remembered = new WeakMap<Backend, Map<string, EvidenceLine>>();
const memoryOf = (backend: Backend) => {
  let memory = remembered.get(backend);
  if (!memory) remembered.set(backend, memory = new Map());
  return memory;
};

/** In demo, takes are kept in the demo library, as the workspace does. */
async function evidenceLine(backend: Backend, scriptID: string, demo: boolean): Promise<EvidenceLine> {
  try {
    const rows = await backend.takeLibrary(demo).takes.takes(scriptID);
    const newest = rows.reduce<(typeof rows)[number] | undefined>(
      (latest, row) => !latest || row.startedAt.getTime() > latest.startedAt.getTime() ? row : latest, undefined);
    if (!newest) return "Not rehearsed yet";
    const opened = await new TakesController(backend, scriptID, demo).open(newest.id);
    return opened ? lastTime(opened.evidence) : null;
  } catch {
    return null;
  }
}

/** Every card's evidence, read together, so a card is shown only once its line is known. A card whose script
 * changed keeps its last line while the new one loads, rather than leaving the grid. */
export function useCardEvidence(scripts: readonly StoredScript["script"][]): (script: StoredScript["script"]) => EvidenceLine | undefined {
  const backend = useBackend();
  const demo = backend.demoMode;
  const keys = useMemo(() => scripts.map(script => [(demo ? "demo " : "") + evidenceKey(script), script.id] as const), [scripts, demo]);
  const [lines, setLines] = useState<{ byKey: ReadonlyMap<string, EvidenceLine>; byScript: ReadonlyMap<string, EvidenceLine> }>(() => {
    const memory = memoryOf(backend), known = keys.flatMap(([key, id]) => memory.has(key) ? [[key, id, memory.get(key)!] as const] : []);
    return { byKey: new Map(known.map(([key, , line]) => [key, line])), byScript: new Map(known.map(([, id, line]) => [id, line])) };
  });
  const [changes, setChanges] = useState(0);
  const signature = keys.map(([key]) => key).join("\n");
  useEffect(() => backend.subscribe(() => setChanges(count => count + 1)), [backend]);
  useEffect(() => {
    let active = true;
    void Promise.all(keys.map(async ([key, id]) => [key, id, await evidenceLine(backend, id, demo)] as const)).then(loaded => {
      const memory = memoryOf(backend);
      for (const [key, , line] of loaded) memory.set(key, line);
      if (active) setLines({ byKey: new Map(loaded.map(([key, , line]) => [key, line])), byScript: new Map(loaded.map(([, id, line]) => [id, line])) });
    });
    return () => { active = false; };
    // The signature stands for the keys: the same scripts at the same revisions need no new read.
  }, [backend, signature, changes, demo]);
  return script => lines.byKey.get((demo ? "demo " : "") + evidenceKey(script)) ?? lines.byScript.get(script.id);
}
