// A round glass button that opens into its menu as one piece of liquid glass, as iOS 26 does: the button's glass
// leaves as a droplet, swells into the panel and settles; closing, the panel shrinks back into a drop that merges
// into the button with a short neck and a wobble.
//
// The outline is the smooth union of two signed distance fields (a circle for the button, a rounded rectangle for
// the droplet/panel), traced with marching squares into a path that clips one frosted glass layer. The panel's own
// glass is hidden while the morph runs; its rows ride along, blurred and scaled, and take over once settled.
import { frame, type SpringHandle } from "../motion/frame.ts";
import { S } from "../motion/spring.ts";

const GRID = 3;         // px per field sample
const GOO = 16;         // smooth-union radius: how far apart the drop and the button still join
const PAD = 28;         // room around the union box for the overshoot and the goo
// Fitted to iOS 26's Home Screen menu (120 fps capture): the panel settles in about 0.45 s with ~1% overshoot; the
// button's glass returns without a wobble (the bump on close is the bead merging, not a bounce).
const OPEN = S(0.45, 0.82), CLOSE = S(0.34, 1), BUTTON = S(0.26, 0.92), BUTTON_OUT = S(0.07, 1);

interface Rect { x: number; y: number; w: number; h: number }
/** Layout boxes, unaffected by the transforms the morph itself applies. */
function layoutRect(el: HTMLElement): Rect {
  const r = el.getBoundingClientRect(), w = el.offsetWidth, h = el.offsetHeight;
  return { x: r.left + r.width / 2 - w / 2, y: r.top + r.height / 2 - h / 2, w, h };
}
const clamp = (x: number, a = 0, b = 1) => Math.min(b, Math.max(a, x));
const lerp = (a: number, b: number, t: number) => a + (b - a) * t;
const smooth = (a: number, b: number, x: number) => { const t = clamp((x - a) / (b - a)); return t * t * (3 - 2 * t); };
function smin(a: number, b: number, k: number) { const h = Math.max(k - Math.abs(a - b), 0) / k; return Math.min(a, b) - h * h * k * 0.25; }
function roundRect(px: number, py: number, hw: number, hh: number, r: number) {
  const qx = Math.abs(px) - hw + r, qy = Math.abs(py) - hh + r;
  return Math.min(Math.max(qx, qy), 0) + Math.hypot(Math.max(qx, 0), Math.max(qy, 0)) - r;
}

/** Marching squares over a sampled field: closed loops (field < 0 inside), as a smoothed SVG path. */
export function contourPath(field: (x: number, y: number) => number, width: number, height: number, step = GRID): string {
  const cols = Math.ceil(width / step) + 1, rows = Math.ceil(height / step) + 1;
  const v = new Float32Array(cols * rows);
  for (let j = 0; j < rows; j++) for (let i = 0; i < cols; i++) v[j * cols + i] = field(i * step, j * step);
  const at = (i: number, j: number) => v[j * cols + i]!;
  const points = new Map<number, [number, number]>();
  const edgePoint = (id: number): [number, number] => {
    let p = points.get(id);
    if (p) return p;
    const cell = id >> 1, i = cell % cols, j = (cell / cols) | 0;
    const [i2, j2] = id & 1 ? [i, j + 1] : [i + 1, j];
    const a = at(i, j), b = at(i2, j2), t = a === b ? 0.5 : a / (a - b);
    p = [(i + (i2 - i) * t) * step, (j + (j2 - j) * t) * step];
    points.set(id, p);
    return p;
  };
  const top = (i: number, j: number) => (j * cols + i) * 2, left = (i: number, j: number) => (j * cols + i) * 2 + 1;
  const links = new Map<number, number[]>();
  const link = (a: number, b: number) => { (links.get(a) ?? links.set(a, []).get(a)!).push(b); (links.get(b) ?? links.set(b, []).get(b)!).push(a); };
  for (let j = 0; j < rows - 1; j++) for (let i = 0; i < cols - 1; i++) {
    const c = (at(i, j) < 0 ? 8 : 0) | (at(i + 1, j) < 0 ? 4 : 0) | (at(i + 1, j + 1) < 0 ? 2 : 0) | (at(i, j + 1) < 0 ? 1 : 0);
    if (c === 0 || c === 15) continue;
    const T = top(i, j), R = left(i + 1, j), B = top(i, j + 1), L = left(i, j);
    const centre = (at(i, j) + at(i + 1, j) + at(i + 1, j + 1) + at(i, j + 1)) / 4 < 0;
    switch (c) {
      case 1: case 14: link(L, B); break;
      case 2: case 13: link(B, R); break;
      case 3: case 12: link(L, R); break;
      case 4: case 11: link(T, R); break;
      case 6: case 9: link(T, B); break;
      case 7: case 8: link(L, T); break;
      case 5: if (centre) { link(L, T); link(B, R); } else { link(L, B); link(T, R); } break;
      case 10: if (centre) { link(L, B); link(T, R); } else { link(L, T); link(B, R); } break;
    }
  }
  let d = "";
  const seen = new Set<number>();
  for (const start of links.keys()) {
    if (seen.has(start)) continue;
    const loop: [number, number][] = [];
    let prev = -1, cur = start;
    while (!seen.has(cur)) {
      seen.add(cur); loop.push(edgePoint(cur));
      const next = (links.get(cur) ?? []).find((n) => n !== prev && !seen.has(n));
      if (next === undefined) break;
      prev = cur; cur = next;
    }
    if (loop.length < 3) continue;
    const mid = (a: [number, number], b: [number, number]) => `${((a[0] + b[0]) / 2).toFixed(1)} ${((a[1] + b[1]) / 2).toFixed(1)}`;
    d += `M${mid(loop[loop.length - 1]!, loop[0]!)}`;
    for (let k = 0; k < loop.length; k++) { const p = loop[k]!, q = loop[(k + 1) % loop.length]!; d += `Q${p[0].toFixed(1)} ${p[1].toFixed(1)} ${mid(p, q)}`; }
    d += "Z";
  }
  return d;
}

export interface GlassMorph {
  readonly active: boolean;
  open(): void;
  close(onDone?: () => void): void;
  dispose(): void;
}

export function createGlassMorph({ button, panel, host }: { button: HTMLElement; panel: HTMLElement; host: HTMLElement }): GlassMorph {
  const layer = document.createElement("div");
  layer.className = "glass-morph";
  layer.setAttribute("aria-hidden", "true");
  layer.hidden = true;
  layer.innerHTML = '<svg class="glass-morph-shadow"><path/></svg><div class="glass-morph-glass"></div><svg class="glass-morph-rim"><path/></svg>';
  host.insertBefore(layer, panel);
  const [shadowSvg, glass, rimSvg] = [...layer.children] as [SVGSVGElement, HTMLElement, SVGSVGElement];
  const shadow = shadowSvg.firstElementChild as SVGPathElement, rim = rimSvg.firstElementChild as SVGPathElement;
  const t: SpringHandle = frame.spring(`morph-${panel.id}`, { ...OPEN, value: 0 });
  const a: SpringHandle = frame.spring(`morph-${panel.id}-button`, { ...BUTTON, value: 1 });
  let active = false, closing = false, done: (() => void) | undefined;

  function begin() {
    button.classList.remove("morph-held");
    if (active) return;
    active = true; layer.hidden = false;
    panel.classList.add("morphing"); button.classList.add("morphing");
  }
  // While the menu is open it is the button: the button stays hidden until the menu closes back into it.
  function finish() {
    active = false; layer.hidden = true;
    panel.classList.remove("morphing"); button.classList.remove("morphing");
    button.classList.toggle("morph-held", !closing);
    button.style.removeProperty("--morph-label"); button.style.removeProperty("scale");
    panel.style.opacity = ""; panel.style.filter = ""; panel.style.translate = ""; panel.style.scale = "";
    const callback = done; done = undefined;
    callback?.();
  }
  function draw() {
    if (!active) return;
    const A = layoutRect(button), M = layoutRect(panel), s = Math.max(0, t.value), presence = clamp(a.value, 0, 1.4);
    const ax = A.x + A.w / 2, ay = A.y + A.h / 2, ra = Math.min(A.w, A.h) / 2;
    // The droplet's path, as on iOS: it leaves the button as a round bead to a point just below it, then swells
    // into the panel and squares off. Closing runs the same path back; the bead is pulled up into the button.
    const S1 = 0.35, below = ay + ra * 2.4, bead = ra * 2.8;
    const radius = parseFloat(getComputedStyle(panel).borderTopLeftRadius) || 20;
    let bx: number, by: number, bw: number, bh: number, br: number;
    if (s < S1) {
      const e = smooth(0, 1, s / S1), dia = lerp(closing ? 0 : ra * 2, bead, s / S1);
      bx = ax; by = lerp(ay, below, e); bw = bh = dia; br = dia / 2;
    } else {
      const u = (s - S1) / (1 - S1), q = smooth(0.25, 0.9, u), grow = u > 1 ? 1 + (u - 1) * 0.5 : 1;
      const round = lerp(bead, Math.min(M.w, M.h), Math.min(u, 1));
      bx = lerp(ax, M.x + M.w / 2, u); by = lerp(below, M.y + M.h / 2, u);
      bw = lerp(round, M.w, q) * grow; bh = lerp(round, M.h, q) * grow;
      br = lerp(Math.min(bw, bh) / 2, Math.min(radius, Math.min(bw, bh) / 2), q);
    }
    const left = Math.min(A.x, M.x, bx - bw / 2) - PAD, topY = Math.min(A.y, M.y, by - bh / 2) - PAD;
    const right = Math.max(A.x + A.w, M.x + M.w, bx + bw / 2) + PAD, bottom = Math.max(A.y + A.h, M.y + M.h, by + bh / 2) + PAD;
    const W = right - left, H = bottom - topY, host_ = host.getBoundingClientRect();
    Object.assign(layer.style, { left: `${left - host_.left}px`, top: `${topY - host_.top}px`, width: `${W}px`, height: `${H}px` });
    const rA = ra * presence;
    const path = contourPath((x, y) => {
      const px = x + left, py = y + topY;
      const dA = rA > 0.5 ? Math.hypot(px - ax, py - ay) - rA : 1e4;
      const dB = bw > 1 && bh > 1 ? roundRect(px - bx, py - by, bw / 2, bh / 2, Math.min(br, bw / 2, bh / 2)) : 1e4;
      return smin(dA, dB, GOO);
    }, W, H);
    glass.style.clipPath = path ? `path("${path}")` : "inset(50%)";
    for (const svg of [shadowSvg, rimSvg]) svg.setAttribute("viewBox", `0 0 ${W} ${H}`);
    rim.setAttribute("d", path); shadow.setAttribute("d", path);
    // The rows ride inside the glass: they arrive blurred and a little large, and leave the same way.
    const show = smooth(0.55, 0.9, s), sharp = smooth(0.5, 1, Math.min(s, 1));
    panel.style.opacity = show.toFixed(3);
    panel.style.filter = sharp < 0.99 ? `blur(${((1 - sharp) * 10).toFixed(1)}px)` : "";
    panel.style.translate = `${(bx - (M.x + M.w / 2)).toFixed(1)}px ${(by - (M.y + M.h / 2)).toFixed(1)}px`;
    panel.style.scale = (0.5 + 0.5 * s).toFixed(3);
    button.style.setProperty("--morph-label", clamp(presence).toFixed(3));
    button.style.scale = presence > 1 ? presence.toFixed(3) : "";
    const settledOpen = !closing && t.settled && t.target === 1;
    const settledClosed = closing && t.settled && t.target === 0 && a.settled && a.target === 1;
    if (settledOpen || settledClosed) finish();
  }
  const off = frame.on("draw", draw);
  // The button comes back as the drop arrives, overshooting a little (the wobble).
  const offButton = frame.on("write", () => { if (closing && active && a.target !== 1 && t.value < 0.4) { Object.assign(a, BUTTON); a.set(1); } });

  return {
    get active() { return active; },
    open() {
      closing = false; done = undefined; begin();
      Object.assign(t, OPEN); t.set(1);
      Object.assign(a, BUTTON_OUT); a.set(0);
      frame.invalidate();
    },
    close(onDone) {
      if (!active && panel.hidden) { onDone?.(); return; }
      closing = true; done = onDone; begin();
      Object.assign(t, CLOSE); t.set(0);
      frame.invalidate();
    },
    dispose() { off(); offButton(); t.dispose(); a.dispose(); layer.remove(); button.classList.remove("morph-held", "morphing"); },
  };
}
