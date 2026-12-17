// The live source, the recorder, joining and playback on the engine's real Web Audio and MediaRecorder. A tone stands in
// for the microphone and the fake recogniser from the SpeechIO tests stands in for Web Speech, which headless browsers
// lack.
import { afterEach, beforeAll, describe, expect, test } from "vitest";
import { userEvent } from "vitest/browser";
import { browserSpeechPlatform, LiveSpeechSource, TakeAudio, TakePlayer, TakeRecorder, type SpeechPlatform } from "../../src/SpeechIO/index.ts";
import type { MediaStreamLike } from "../../src/SpeechIO/SpeechPlatform.ts";
import type { TranscriptEvent } from "../../src/ScriptTracking/index.ts";
import { AudioStore } from "../../src/Storage/index.ts";
import { newUUID } from "../../src/Support/UUID.ts";
import { FakeBrowser } from "../SpeechIO/FakeBrowser.ts";

// Chrome and Safari on macOS encode AAC. Playwright's Chromium reports AAC as recordable, but its encoder fails to
// start; Linux builds of both engines don't offer AAC at all, and Linux WebKit has no MediaRecorder.
const offersAAC = typeof MediaRecorder !== "undefined" && TakeRecorder.mimeTypes.some(type => MediaRecorder.isTypeSupported(type));
const encodesAAC = offersAAC && !navigator.userAgent.includes("Chrome");

const tones: AudioContext[] = [];

async function toneMicrophone(): Promise<MediaStream> {
  const context = new AudioContext();
  tones.push(context);
  await context.resume();
  const oscillator = context.createOscillator();
  const destination = context.createMediaStreamDestination();
  oscillator.connect(destination);
  oscillator.start();
  return destination.stream;
}

// Web Audio starts only after a user gesture, as on a real page where the student taps to start.
beforeAll(async () => {
  const button = document.body.appendChild(document.createElement("button"));
  button.textContent = "Start";
  await userEvent.click(button);
  button.remove();
});

afterEach(async () => {
  for (const context of tones.splice(0)) await context.close();
});

function platform(fake: FakeBrowser): SpeechPlatform {
  return {
    ...browserSpeechPlatform(),
    recognition: fake.platform.recognition,
    makePhrase: fake.platform.makePhrase,
    supportsAudioTrack: true,
    getUserMedia: async () => (await toneMicrophone()) as unknown as MediaStreamLike,
  };
}

const wait = (seconds: number) => new Promise((resolve) => setTimeout(resolve, seconds * 1000));

async function recordWithRecorder(seconds: number): Promise<Blob> {
  const recorder = new TakeRecorder((await toneMicrophone()) as unknown as MediaStreamLike, browserSpeechPlatform());
  await wait(seconds);
  return recorder.finish();
}

describe("the microphone pipeline in this engine", () => {
  test("a live take is metered, transcribed and recorded, or says why it has no recording", async () => {
    const fake = new FakeBrowser();
    const source = new LiveSpeechSource({ platform: platform(fake) });
    const recordings: Blob[] = [];
    const stream = await source.start({
      language: "en",
      localeIdentifier: "en-GB",
      contextualStrings: [],
      recording: { write: async (audio) => { recordings.push(audio); } },
    });
    const events: TranscriptEvent[] = [];
    const done = (async () => { for await (const event of stream) events.push(event); })();

    await wait(0.4);
    fake.recognition.results([{ transcript: "good morning judges", isFinal: true, confidence: 0.9 }]);
    await wait(1.2);
    await source.stop();
    await done;

    const levels = events.flatMap((event) => (event.kind === "audioLevel" ? [event.level] : []));
    expect(levels.length).toBeGreaterThan(5);
    expect(Math.max(...levels)).toBeGreaterThan(0);
    const finals = events.flatMap((event) => (event.kind === "final" ? [event.words.map((word) => word.text).join(" ")] : []));
    expect(finals).toEqual(["good morning judges"]);
    expect(events.at(-1)?.kind).toBe("ended");

    if (encodesAAC) {
      expect(source.recordingError).toBeUndefined();
      expect(recordings).toHaveLength(1);
      const [recording] = recordings as [Blob];
      expect(recording.type).toMatch(/^audio\/mp4/);
      expect(AudioStore.recordingName(recording, newUUID())).toMatch(/\.m4a$/);
      const seconds = await TakeAudio.duration(recording);
      expect(seconds).toBeGreaterThan(1);
      expect(seconds).toBeLessThan(2.5);
    } else {
      expect(recordings).toEqual([]);
      expect(source.recordingError?.message).toMatch(offersAAC ? /^Recording (failed|unavailable)/ : /^This browser cannot record audio/);
    }
  });

  test.runIf(encodesAAC)("two stretches join into one take that the store accepts and the player plays", async () => {
    const first = await recordWithRecorder(0.8);
    const second = await recordWithRecorder(0.6);
    const [a, b] = [await TakeAudio.duration(first), await TakeAudio.duration(second)];

    const joined = await TakeAudio.join([first, second]);
    expect(joined?.type).toBe("audio/wav");
    expect(AudioStore.recordingName(joined!, newUUID())).toMatch(/\.wav$/);
    expect(await TakeAudio.duration(joined!)).toBeCloseTo(a + b, 1);

    const player = await TakePlayer.load(joined!);
    try {
      expect(player.duration).toBeCloseTo(a + b, 1);
    } finally {
      player.close();
    }
  });
});
