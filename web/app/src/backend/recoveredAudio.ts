import type { RecoveredRehearsal } from "../../../src/Rehearsal/index.ts";
import { TakeAudio, type SpeechPlatform } from "../../../src/SpeechIO/index.ts";
import { AudioStore } from "../../../src/Storage/index.ts";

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
