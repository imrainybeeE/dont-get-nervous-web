import { describe, expect, test } from "vitest";
import { SpeechIOError } from "../../src/SpeechIO/SpeechIOError.ts";
import { TakeAudio } from "../../src/SpeechIO/TakeAudio.ts";
import { FakeBrowser } from "./FakeBrowser.ts";

// Joining works on Blobs; the fake decoder turns a Blob reading
// "tone:<seconds>" into that much audio.
const tone = (seconds: number): Blob => new Blob([`tone:${seconds}`], { type: "audio/mp4" });

async function wavSeconds(blob: Blob): Promise<number> {
  const view = new DataView(await blob.arrayBuffer());
  const rate = view.getUint32(24, true);
  const dataBytes = view.getUint32(40, true);
  return dataBytes / 2 / rate;
}

describe("TakeAudio", () => {
  test("joining paused stretches keeps all the audio", async () => {
    const { platform } = new FakeBrowser();
    const joined = await TakeAudio.join([tone(1), tone(2)], platform);
    expect(joined?.type).toBe("audio/wav");
    expect(Math.abs((await wavSeconds(joined as Blob)) - 3)).toBeLessThan(0.1);
  });

  test("a failed join throws and returns nothing", async () => {
    const { platform } = new FakeBrowser();
    const missing = new Blob(["not audio"]);
    await expect(TakeAudio.join([tone(1), missing], platform)).rejects.toBeInstanceOf(SpeechIOError);
  });

  test("one recording comes back unchanged, and none gives nothing", async () => {
    const { platform } = new FakeBrowser();
    const only = tone(1);
    expect(await TakeAudio.join([only], platform)).toBe(only);
    expect(await TakeAudio.join([], platform)).toBeUndefined();
  });

  test("duration is read from the audio", async () => {
    const { platform } = new FakeBrowser();
    expect(await TakeAudio.duration(tone(2.5), platform)).toBeCloseTo(2.5);
  });
});
