import { undecodableRecording, SpeechIOError } from "./SpeechIOError.ts";
import { type AudioBufferLike, type AudioDecoderLike, browserSpeechPlatform, type SpeechPlatform } from "./SpeechPlatform.ts";

/** The take sample rate: speech needs no more, and it keeps joined takes small. */
const sampleRate = 16_000;

export const TakeAudio = {
  /** Joins the recordings of one take (one per stretch between pauses), in order. Joining in place would delete
   *  the parts; here the recordings are Blobs, so the caller stores the result and drops the parts. A failure throws and
   *  touches nothing. One recording comes back unchanged; several are decoded and joined as 16 kHz mono WAV, because a
   *  browser can only encode compressed audio in real time. */
  async join(segments: Blob[], platform: SpeechPlatform = browserSpeechPlatform()): Promise<Blob | undefined> {
    const [first] = segments;
    if (!first) return undefined;
    if (segments.length === 1) return first;
    const decoder = makeDecoder(platform);
    const buffers: AudioBufferLike[] = [];
    for (const segment of segments) buffers.push(await decodeSegment(decoder, segment));
    const frames = buffers.reduce((total, buffer) => total + buffer.length, 0);
    const samples = new Float32Array(frames);
    let offset = 0;
    for (const buffer of buffers) {
      samples.set(mono(buffer), offset);
      offset += buffer.length;
    }
    return wav(samples, sampleRate);
  },

  /** The recording's length in seconds, read by decoding it (MediaRecorder's WebM files carry no duration). */
  async duration(audio: Blob, platform: SpeechPlatform = browserSpeechPlatform()): Promise<number> {
    return (await decodeSegment(makeDecoder(platform), audio)).duration;
  },
};

function makeDecoder(platform: SpeechPlatform): AudioDecoderLike {
  if (!platform.makeAudioDecoder) throw new SpeechIOError({ kind: "unsupported", message: "This browser cannot decode audio." });
  return platform.makeAudioDecoder(sampleRate);
}

async function decodeSegment(decoder: AudioDecoderLike, segment: Blob): Promise<AudioBufferLike> {
  try {
    return await decoder.decodeAudioData(await segment.arrayBuffer());
  } catch (error) {
    throw undecodableRecording(error);
  }
}

/** The channels averaged into one. */
function mono(buffer: AudioBufferLike): Float32Array {
  if (buffer.numberOfChannels <= 1) return buffer.getChannelData(0);
  const mixed = new Float32Array(buffer.length);
  for (let channel = 0; channel < buffer.numberOfChannels; channel += 1) {
    const data = buffer.getChannelData(channel);
    for (let index = 0; index < mixed.length; index += 1) mixed[index]! += (data[index] ?? 0) / buffer.numberOfChannels;
  }
  return mixed;
}

/** 16-bit PCM WAV. */
function wav(samples: Float32Array, rate: number): Blob {
  const bytes = new ArrayBuffer(44 + samples.length * 2);
  const view = new DataView(bytes);
  const text = (offset: number, value: string): void => {
    for (let index = 0; index < value.length; index += 1) view.setUint8(offset + index, value.charCodeAt(index));
  };
  text(0, "RIFF");
  view.setUint32(4, 36 + samples.length * 2, true);
  text(8, "WAVE");
  text(12, "fmt ");
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, 1, true);
  view.setUint32(24, rate, true);
  view.setUint32(28, rate * 2, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  text(36, "data");
  view.setUint32(40, samples.length * 2, true);
  for (let index = 0; index < samples.length; index += 1) {
    const sample = Math.max(-1, Math.min(1, samples[index] ?? 0));
    view.setInt16(44 + index * 2, sample < 0 ? sample * 0x8000 : sample * 0x7fff, true);
  }
  return new Blob([bytes], { type: "audio/wav" });
}
