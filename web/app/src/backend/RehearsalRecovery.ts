import type { RecoveredRehearsal } from "../../../src/Rehearsal/index.ts";
import { TakeAudio, type SpeechPlatform } from "../../../src/SpeechIO/index.ts";
import { AudioStore } from "../../../src/Storage/index.ts";

const localLocks = new WeakMap<IDBFactory, Set<string>>();

/** Hold a per-take Web Lock while a session or a recovery decision owns its journal.
 * The in-process fallback is for Node tests; without Web Locks a browser cannot safely recover across tabs. */
export class RehearsalLocks {
  readonly #local: Set<string>;
  readonly #locks: Pick<LockManager, "request"> | undefined;

  constructor(factory: IDBFactory, locks: Pick<LockManager, "request"> | undefined) {
    this.#locks = locks;
    this.#local = localLocks.get(factory) ?? new Set();
    localLocks.set(factory, this.#local);
  }

  get canRecover(): boolean { return this.#locks !== undefined || typeof document === "undefined"; }

  tryAcquire(takeID: string): Promise<(() => Promise<void>) | undefined> {
    if (this.#local.has(takeID)) return Promise.resolve(undefined);
    this.#local.add(takeID);
    let active = true;
    const clear = () => {
      if (active) { active = false; this.#local.delete(takeID); }
    };
    if (!this.#locks) return Promise.resolve(async () => clear());
    const locks = this.#locks;
    return new Promise((resolve, reject) => {
      const held = Promise.resolve().then(() =>
        locks.request("dontgetnervous-rehearsal:" + takeID, { ifAvailable: true }, async lock => {
          if (!lock) { clear(); resolve(undefined); return; }
          await new Promise<void>(done => {
            resolve(async () => { done(); await held.catch(() => undefined); clear(); });
          });
        }));

      void held.catch(error => { clear(); reject(error); });
    });
  }
}

/** Only a finished checkpoint certifies the entire audio timeline. Raw or missing parts,
 * and even a single finalized container that fails decoding, cannot be attached. */
export async function recoveredAudio(recovery: RecoveredRehearsal, platform?: SpeechPlatform): Promise<Blob | undefined> {
  const { checkpoint, recording } = recovery;
  const count = checkpoint.finishedRecordingParts;
  if (checkpoint.phase !== "finished" || !count || !recording || !checkpoint.recordingFileName ||
      recording.takeID !== checkpoint.takeID || recording.scriptID !== checkpoint.result.take.scriptID ||
      recording.startedAt.getTime() !== checkpoint.result.take.startedAt.getTime() ||
      recording.segments.length !== count) return undefined;
  let stretch = 0, part = 0;
  for (const segment of recording.segments) {
    if (segment.stretch === stretch + 1 && segment.part === 0 && part > 0) { stretch++; part = 0; }
    if (segment.stretch !== stretch || segment.part !== part++ || !segment.finalized || !segment.audio.size) return undefined;
  }
  if (stretch + 1 !== checkpoint.recordingStretches) return undefined;
  try {
    const segments = recording.segments.map(segment => segment.audio);
    // join decodes every part for a multi-part take, but returns a single part unchanged.
    if (segments.length === 1) {
      const duration = await TakeAudio.duration(segments[0]!, platform);
      if (!Number.isFinite(duration) || duration <= 0) return undefined;
    }
    const joined = await TakeAudio.join(segments, platform);
    // Decoding alone does not mean the container is supported by durable storage.
    if (joined) AudioStore.recordingName(joined, checkpoint.takeID);
    return joined;
  } catch { return undefined; }
}
