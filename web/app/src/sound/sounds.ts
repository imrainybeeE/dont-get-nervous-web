// Take sounds, made with Web Audio (no files): a soft tick when a word lands, a low thud on a miss, a two-note chime for
// a clean run. Off by default (the microphone also hears the speakers); the Sounds setting says to wear headphones.
import type { TokenStatus } from "../../../src/ScriptTracking/index.ts";
import { appearanceData } from "../data/appearance.ts";

export type SoundKind = "word" | "miss" | "done";

let context: AudioContext | undefined;
const enabled = () => appearanceData().getSnapshot().sounds;

/** Browsers start audio only from a gesture: call from the click or key that starts a take. */
export function unlockSounds(): void {
  if (!enabled()) return;
  const Context = globalThis.AudioContext ?? (globalThis as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
  if (!Context) return;
  context ??= new Context();
  if (context.state === "suspended") void context.resume().catch(() => undefined);
}

function tone(ctx: AudioContext, { type, from, to, start, length, level }: { type: OscillatorType; from: number; to: number; start: number; length: number; level: number }) {
  const osc = ctx.createOscillator(), gain = ctx.createGain();
  osc.type = type;
  osc.frequency.setValueAtTime(from, start);
  osc.frequency.exponentialRampToValueAtTime(to, start + length);
  gain.gain.setValueAtTime(0.0001, start);
  gain.gain.exponentialRampToValueAtTime(level, start + 0.008);
  gain.gain.exponentialRampToValueAtTime(0.0001, start + length);
  osc.connect(gain).connect(ctx.destination);
  osc.start(start);
  osc.stop(start + length + 0.02);
}

export function playSound(kind: SoundKind): void {
  if (!enabled() || !context || context.state !== "running") return;
  const now = context.currentTime;
  switch (kind) {
    case "word": {
      // A slightly different pitch each time, so a run of words patters instead of buzzing.
      const pitch = 880 * (1 + (Math.random() - 0.5) * 0.08);
      tone(context, { type: "sine", from: pitch, to: pitch * 1.25, start: now, length: 0.05, level: 0.035 });
      break;
    }
    case "miss":
      tone(context, { type: "triangle", from: 200, to: 110, start: now, length: 0.18, level: 0.07 });
      break;
    case "done":
      tone(context, { type: "sine", from: 660, to: 660, start: now, length: 0.22, level: 0.05 });
      tone(context, { type: "sine", from: 990, to: 990, start: now + 0.12, length: 0.34, level: 0.05 });
      break;
  }
}

/** Plays a word or miss sound as each word of a take settles. Works for any session that publishes its tokens. */
export function watchTakeSounds(session: { readonly tokens: readonly { readonly index: number; readonly status: TokenStatus }[]; subscribe(listener: () => void): () => void }): () => void {
  let known = new Map<number, TokenStatus["kind"]>(session.tokens.map(token => [token.index, token.status.kind]));
  return session.subscribe(() => {
    const next = new Map<number, TokenStatus["kind"]>();
    let word = false, miss = false;
    for (const token of session.tokens) {
      const kind = token.status.kind;
      next.set(token.index, kind);
      if (known.get(token.index) === kind) continue;
      if (kind === "correct" || kind === "approximate") word = true;
      else if (kind === "substituted" || kind === "skipped") miss = true;
    }
    known = next;
    // One sound per update: a miss outranks the words that arrived with it.
    if (miss) playSound("miss"); else if (word) playSound("word");
  });
}
