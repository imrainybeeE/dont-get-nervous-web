import { useSyncExternalStore } from "react";
import { prewarmLiquidSurface } from "./mascot/surface.ts";

/** Code the first Home doesn't need, loaded on first need or ahead of time while Home is idle. Once loaded it renders at
 * once, so a route change still swaps screens synchronously inside its view transition. */
export interface LazyModule<T> {
  readonly state: () => { module?: T; error?: unknown };
  readonly load: () => Promise<T>;
}

const listeners = new Set<() => void>();
const changed = () => { for (const listener of listeners) listener(); };
const subscribe = (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener); }; };

function lazyModule<T>(importer: () => Promise<T>): LazyModule<T> {
  let state: { module?: T; error?: unknown } = {}, loading: Promise<T> | undefined;
  return {
    state: () => state,
    load: () => loading ??= importer().then(
      module => { state = { module }; changed(); return module; },
      (error: unknown) => { loading = undefined; state = { error }; changed(); throw error; }),
  };
}

export const workspaceScreen = lazyModule(() => import("./workspace/Workspace.tsx"));
export const settingsScreen = lazyModule(() => import("./settings/Settings.tsx"));
export const newDocumentSheet = lazyModule(() => import("./newdoc/NewDocument.tsx"));
export const homeCoachPanel = lazyModule(() => import("./home/HomeCoach.tsx"));
/** The workspace slab's 3D renderer (three.js). */
export const slabRenderer = lazyModule(() => import("./slab/slabRenderer.ts"));
/** The parts drawn with Motion (motion/react): notices and confirmations, which no screen shows on arrival. */
export const motionParts = lazyModule(() => import("./components/motionParts.tsx"));

/** The module once it has arrived, or the error that stopped it. Asks for it the first time unless `wanted` is false. */
export function useLazyModule<T>(lazy: LazyModule<T>, wanted = true) {
  const state = useSyncExternalStore(subscribe, lazy.state);
  if (wanted && !state.module && !state.error) void lazy.load().catch(() => undefined);
  return { ...state, retry: () => void lazy.load().catch(() => undefined) };
}

/** Loads what Home leads to once the main thread is idle, one module at a time, so opening it never waits. */
export function preloadWhenIdle() {
  const idle = (run: () => void) => typeof requestIdleCallback === "function" ? requestIdleCallback(run, { timeout: 2000 }) : setTimeout(run, 300);
  // A speech opens with a slab and a coach buddy, so their GPU contexts and shaders are made ready too.
  const queue: (() => Promise<unknown>)[] = [workspaceScreen.load, () => slabRenderer.load().then(slab => slab.prewarmSlab()),
    async () => prewarmLiquidSurface(), motionParts.load, newDocumentSheet.load, homeCoachPanel.load, settingsScreen.load];
  const next = () => { const task = queue.shift(); if (task) idle(() => void task().catch(() => undefined).then(next)); };
  // Not before Home's first frame is on screen: an idle moment while it is still being drawn would compete with it.
  requestAnimationFrame(() => setTimeout(next));
}
