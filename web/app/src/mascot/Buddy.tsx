import { useEffect, useImperativeHandle, useRef, type Ref } from "react";
import { createLiquid, type LiquidHandle, type LiquidRole, type LiquidState } from "./liquid.ts";
import type { TakeReaction } from "./reactions.ts";

/** One-off moments, called from event handlers: `buddy.current?.react("clean")` after a take. */
export interface BuddyHandle {
  react(kind: TakeReaction): void;
  greet(): void;
  poke(): void;
  setLevel(level: number): void;
}
export interface BuddyProps {
  state?: LiquidState;
  role?: LiquidRole;
  /** With a label the buddy is a button (press, drag, flick, Enter and Space); without one it is decoration. */
  label?: string;
  onActivate?: () => void;
  /** False when it only plays (a poke): the pointer can press it, but it is no stop for the keyboard. */
  tabbable?: boolean;
  /** Sizes and places it; the buddy fills the box. */
  className?: string;
  ref?: Ref<BuddyHandle>;
}

export function Buddy({ state = "idle", role = "coach", label, onActivate, tabbable = true, className = "", ref }: BuddyProps) {
  const host = useRef<HTMLButtonElement & HTMLSpanElement>(null);
  const status = useRef<HTMLSpanElement>(null);
  const liquid = useRef<LiquidHandle | null>(null);
  const latest = useRef({ state, role });

  // The WebGL liquid is an external system: create it once per host and dispose with it.
  useEffect(() => {
    const handle = createLiquid(host.current!, { ...latest.current, statusRegion: status.current! });
    liquid.current = handle;
    return () => {
      handle.destroy();
      liquid.current = null;
    };
  }, [label === undefined]);
  useEffect(() => {
    latest.current.state = state;
    liquid.current?.setState(state);
  }, [state]);
  useEffect(() => {
    latest.current.role = role;
    liquid.current?.setRole(role);
  }, [role]);

  useImperativeHandle(ref, () => ({
    react: kind => liquid.current?.react(kind),
    greet: () => liquid.current?.greet(),
    poke: () => liquid.current?.poke(),
    setLevel: level => liquid.current?.setLevel(level),
  }), []);

  return <>
    {label === undefined
      ? <span ref={host} className={className} />
      : <button ref={host} type="button" aria-label={label} className={className} onClick={onActivate} tabIndex={tabbable ? undefined : -1} />}
    <span ref={status} className="liquid__sr" role="status" aria-live="polite" aria-atomic="true" />
  </>;
}
