import "../../src/theme/tokens.css";
import "./page.css";
import { LIQUID_STATES, createLiquid, type LiquidState } from "../../src/mascot/liquid.ts";
import { frame } from "../../src/motion/frame.ts";

const params = new URLSearchParams(location.search);
const forceFallback = params.get("fallback") === "1";
const forceStill = params.get("still") === "1";
const color = params.get("color") ?? undefined;
const coachEl = document.getElementById("coach")!;
const fabEl = document.getElementById("fab")!;
const main = createLiquid(coachEl, { forceFallback, forceStill, theme: { color } });
const fab = createLiquid(fabEl, { forceFallback, forceStill, theme: { color }, overflow: 3.4 });
const all = [main, fab];

const status = document.getElementById("status")!;
const stateButtons = [...document.querySelectorAll<HTMLButtonElement>("[data-state]")];
const level = document.getElementById("level") as HTMLInputElement;
status.textContent = { webgl: "", still: "Reduced motion: still frames", fallback: "No WebGL: drawn fallback" }[main.mode];

// The demo voice: a speech-like envelope unless the slider is being held.
let manualLevel = false;
let demoFrame = 0;
function demoVoice(now: number) {
  demoFrame = 0;
  const s = main.state;
  if (s !== "listening" && s !== "speaking") return;
  if (!manualLevel) {
    const t = now / 1000;
    const phrase = Math.max(0, Math.sin(t * 1.3) + 0.4);
    const syll = Math.max(0, Math.sin(t * 17 + Math.sin(t * 3.1) * 2)) ** 1.5;
    const v = Math.min(1, phrase * (0.25 + 0.75 * syll) * (0.75 + 0.25 * Math.sin(t * 5.3)));
    level.value = String(v);
    all.forEach((l) => l.setLevel(v));
  }
  demoFrame = requestAnimationFrame(demoVoice);
}
level.addEventListener("pointerdown", () => (manualLevel = true));
level.addEventListener("pointerup", () => (manualLevel = false));
level.addEventListener("input", () => all.forEach((l) => l.setLevel(Number(level.value))));

const api = {
  ready: new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))),
  setState(state: LiquidState) {
    all.forEach((l) => l.setState(state));
    for (const b of stateButtons) b.setAttribute("aria-pressed", String(b.dataset.state === state));
    if (!demoFrame && params.get("demo") !== "0") demoFrame = requestAnimationFrame(demoVoice);
  },
  setLevel(v: number) {
    manualLevel = true;
    all.forEach((l) => l.setLevel(v));
  },
  setColor(c: string) {
    all.forEach((l) => l.setTheme({ color: c }));
    document.documentElement.style.setProperty("--accent", c);
    for (const o of document.querySelectorAll<HTMLElement>("[data-color]")) o.setAttribute("aria-pressed", String(o.dataset.color === c));
  },
  setScheme(s: "light" | "dark") {
    document.documentElement.dataset.scheme = s;
  },
  react: (kind: "clean" | "stumble") => all.forEach((l) => l.react(kind)),
  greet: () => all.forEach((l) => l.greet()),
  main,
  fab,
  stats,
  resetStats,
};
(window as unknown as { liquid: typeof api }).liquid = api;

const initial = params.get("state") as LiquidState | null;
if (initial && LIQUID_STATES.includes(initial)) api.setState(initial);
if (color) api.setColor(color);
if (params.get("dock") === "1") document.documentElement.classList.add("show-dock");
for (const b of stateButtons) b.addEventListener("click", () => api.setState(b.dataset.state as LiquidState));
for (const b of document.querySelectorAll<HTMLButtonElement>("[data-react]")) b.addEventListener("click", () => api.react(b.dataset.react as "clean" | "stumble"));
document.querySelector("[data-greet]")!.addEventListener("click", () => api.greet());
for (const o of document.querySelectorAll<HTMLButtonElement>("[data-color]")) o.addEventListener("click", () => api.setColor(o.dataset.color!));
document.querySelector("[data-scheme-toggle]")!.addEventListener("click", () => {
  api.setScheme(document.documentElement.dataset.scheme === "dark" ? "light" : "dark");
});
for (const el of [coachEl, fabEl]) {
  el.addEventListener("click", () => {
    status.textContent = "The app opens the coach panel here";
    setTimeout(() => (status.textContent = ""), 1600);
  });
}

// Measurement for the evidence tools only: frame intervals from the shared loop, CPU time per frame, and GPU time of
// the home buddy's draw through a timer query on its own context.
const intervals: number[] = [];
const cpu: number[] = [];
let writeAt = 0;
frame.on("write", () => (writeAt = performance.now()));
frame.on("draw", ({ dt }) => {
  intervals.push(dt * 1000);
  cpu.push(performance.now() - writeAt);
  if (intervals.length > 240) { intervals.shift(); cpu.shift(); }
});
const canvas = coachEl.querySelector("canvas");
const gl = canvas?.getContext("webgl2") ?? null;
const timer = gl?.getExtension("EXT_disjoint_timer_query_webgl2") as { TIME_ELAPSED_EXT: number; GPU_DISJOINT_EXT: number } | null | undefined;
const debug = gl?.getExtension("WEBGL_debug_renderer_info");
const renderer = gl ? String(gl.getParameter(debug ? debug.UNMASKED_RENDERER_WEBGL : gl.RENDERER)) : "";
let gpuMs: number | null = null;
if (gl && timer) {
  const queries: WebGLQuery[] = [];
  const draw = gl.drawArrays.bind(gl);
  gl.drawArrays = (mode, first, count) => {
    const q = queries.length < 4 ? gl.createQuery() : null;
    if (q) gl.beginQuery(timer.TIME_ELAPSED_EXT, q);
    draw(mode, first, count);
    if (q) { gl.endQuery(timer.TIME_ELAPSED_EXT); queries.push(q); }
    const head = queries[0];
    if (head && gl.getQueryParameter(head, gl.QUERY_RESULT_AVAILABLE)) {
      if (!gl.getParameter(timer.GPU_DISJOINT_EXT)) {
        const ms = Number(gl.getQueryParameter(head, gl.QUERY_RESULT)) / 1e6;
        gpuMs = gpuMs === null ? ms : gpuMs * 0.9 + ms * 0.1;
      }
      gl.deleteQuery(head);
      queries.shift();
    }
  };
}
function stats() {
  const sorted = [...intervals].sort((a, b) => a - b);
  const mean = (xs: number[]) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : 0);
  return {
    frames: intervals.length, avgFrameMs: mean(intervals), p95FrameMs: sorted[Math.floor(sorted.length * 0.95)] ?? 0,
    avgCpuMs: mean(cpu), gpuMs, renderer, width: canvas?.width ?? 0, height: canvas?.height ?? 0, dpr: devicePixelRatio,
  };
}
function resetStats() {
  intervals.length = 0;
  cpu.length = 0;
}
