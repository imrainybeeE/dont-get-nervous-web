// The app is written against React's API and runs on Preact's compatible layer, a fraction of React's size.
// Preact runs effects after the next paint; React runs them before it, so the first frame already shows what
// effects set up (the buddy, the glass maps). Run them before the paint too.
// JavaScript, not TypeScript: compat's types declare a global React namespace that would replace React's own types,
// which the app is written against.
import { options } from "preact";

options.requestAnimationFrame = callback => queueMicrotask(callback);

export * from "preact/compat";
export { default } from "preact/compat";
