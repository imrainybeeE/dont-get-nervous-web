import { frame } from "./frame.ts";
import { motionPreferences, type MotionPreferences } from "./preferences.ts";
import { MOTION, sampleSpring } from "./spring.ts";

export const FADE = { duration: 100, easing: "linear" };
export const EXIT = { duration: 180, easing: "cubic-bezier(.4, 0, 1, 1)" };
const LENS = sampleSpring(MOTION.lens);

export interface PresenceOptions {
  enter: Keyframe[];
  exit: Keyframe[];
  timing?: KeyframeAnimationOptions;
  exitTiming?: KeyframeAnimationOptions;
}
interface PresenceAnimation {
  readonly playState: AnimationPlayState;
  readonly finished: Promise<unknown>;
  cancel(): void;
  finish(): void;
}
interface PresenceElement {
  hidden: boolean | string;
  animate(frames: Keyframe[], timing: KeyframeAnimationOptions): PresenceAnimation;
}
interface Owner {
  generation: number;
  show: boolean;
  animation: PresenceAnimation;
}
interface PresenceDependencies<E> {
  preferences: MotionPreferences;
  readStyle(el: E): Pick<CSSStyleDeclaration, "opacity" | "transform">;
  invalidate?: () => void;
}

export function createPresence<E extends PresenceElement>({ preferences, readStyle, invalidate = () => {} }: PresenceDependencies<E>) {
  const owners = new Map<E, Owner>();
  let generation = 0;
  function complete(el: E, owner: Owner) {
    if (owners.get(el)?.generation !== owner.generation) return;
    owners.delete(el);
    if (!owner.show) el.hidden = true;
    invalidate();
  }
  const unsubscribe = preferences.subscribe(reduced => {
    if (!reduced) return;
    for (const [el, owner] of [...owners]) {
      owner.animation.finish();
      complete(el, owner);
    }
  });
  function present(el: E, show: boolean, { enter, exit, timing = LENS, exitTiming = EXIT }: PresenceOptions) {
    const prev = owners.get(el);
    const moving = prev?.animation.playState === "running";
    if (show && !el.hidden && !moving && (!prev || prev.show)) return;
    const from = moving ? readStyle(el) : undefined;
    const snapshot = from ? { opacity: from.opacity, transform: from.transform } : undefined;
    owners.delete(el);
    prev?.animation.cancel();
    if (show) el.hidden = false;
    else if (el.hidden) return;
    const set = show ? enter : exit;
    const last = set.at(-1);
    const frames = preferences.reduced
      ? [{ opacity: snapshot?.opacity ?? (show ? 0 : 1) }, { opacity: show ? 1 : 0 }]
      : snapshot && last ? [snapshot, last] : set;
    const animation = el.animate(frames, preferences.reduced ? FADE : show ? timing : exitTiming);
    const owner = { generation: ++generation, show, animation };
    owners.set(el, owner);
    animation.finished.then(() => complete(el, owner), () => {
      if (owners.get(el)?.generation === owner.generation) owners.delete(el);
    });
    invalidate();
  }
  return {
    present,
    dispose() {
      unsubscribe();
      for (const owner of owners.values()) owner.animation.cancel();
      owners.clear();
    },
  };
}

const presence = createPresence<HTMLElement>({
  preferences: motionPreferences,
  readStyle: el => getComputedStyle(el),
  invalidate: frame.invalidate,
});
export const present = presence.present;
