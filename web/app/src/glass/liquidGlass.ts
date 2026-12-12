// Liquid glass optical engine, built from prototypes/look-v2/js/liquid-glass.js.
// Chromium runs SVG backdrop refraction; other engines retain the CSS frosted surface.
import { pngDataURL } from './png.ts'

const NS = 'http://www.w3.org/2000/svg'
const SELECTOR = '[data-liquid]'
const REDUCED = '(prefers-reduced-transparency: reduce)'
const OPTIONS = ['data-liquid', 'data-liquid-bezel', 'data-liquid-strength', 'data-liquid-frost', 'data-liquid-sat']

export interface MapShape {
  width: number
  height: number
  radius: number
  bezel: number
  dpr: number
  dark: boolean
}
export interface MapPixels {
  disp: Uint8ClampedArray
  spec: Uint8ClampedArray
  specWidth: number
  specHeight: number
}
export interface LiquidOptions {
  bezel: number
  strength: number
  frost: number
  saturation: number
}

/** Defaults match the approved toolbar; individual surfaces use the prototype's data attributes. */
export function parseLiquidOptions(data: {
  liquidBezel?: string; liquidStrength?: string; liquidFrost?: string; liquidSat?: string
}): LiquidOptions {
  const value = (raw: string | undefined, fallback: number, zeroAllowed: boolean) => {
    if (raw === undefined || raw.trim() === '') return fallback
    const n = Number(raw)
    return Number.isFinite(n) && (zeroAllowed ? n >= 0 : n > 0) ? n : fallback
  }
  return {
    bezel: value(data.liquidBezel, 14, false),
    strength: value(data.liquidStrength, 14, false),
    frost: value(data.liquidFrost, 3, true),
    saturation: value(data.liquidSat, 1.6, true),
  }
}

/** Strength, frost and saturation change filter primitives, not the two maps. */
export function mapKey(s: MapShape): string {
  return `${s.width}x${s.height}r${s.radius}b${s.bezel}dpr${s.dpr}${s.dark ? 'd' : ''}`
}

/** The most recently used map moves to the end, including cache hits. */
export class MapCache<T> {
  private readonly entries = new Map<string, T>()
  constructor(privateCapacity = 24) {
    this.capacity = Math.max(1, Math.floor(privateCapacity))
  }
  private readonly capacity: number
  get size(): number { return this.entries.size }
  getOrBuild(key: string, build: () => T): T {
    if (this.entries.has(key)) {
      const value = this.entries.get(key)!
      this.entries.delete(key)
      this.entries.set(key, value)
      return value
    }
    const value = build()
    this.entries.set(key, value)
    if (this.entries.size > this.capacity) {
      const oldest = this.entries.keys().next()
      if (!oldest.done) this.entries.delete(oldest.value)
    }
    return value
  }
  clear(): void { this.entries.clear() }
}

/* Signed distance from a point to a rounded rectangle centred in w x h (negative inside) */
function sdf(px: number, py: number, w: number, h: number, r: number) {
  const qx = Math.abs(px - w / 2) - (w / 2 - r)
  const qy = Math.abs(py - h / 2) - (h / 2 - r)
  return Math.hypot(Math.max(qx, 0), Math.max(qy, 0)) + Math.min(Math.max(qx, qy), 0) - r
}

/* Convex squircle surface: flat in the middle, curving down to the edge */
const surface = (t: number) => Math.pow(1 - Math.pow(1 - Math.min(1, Math.max(0, t)), 4), 0.25)

/* How far a vertical ray bends through the surface at depth t of the bezel (0 = edge, 1 = flat) */
function bend(t: number) {
  const d = 0.001
  const slope = ((surface(t + d) - surface(t - d)) / (2 * d)) * 0.9 // rise per px: the glass is 0.9 bezels thick
  const a1 = Math.atan(slope)
  const a2 = Math.asin(Math.sin(a1) / 1.5)
  return (0.35 + surface(t)) * Math.tan(a1 - a2)
}

/** Rasterise the displacement at CSS resolution and the rim at device resolution.
 * The math and channel quantisation are the approved prototype's. No DOM is needed. */
export function buildMapPixels({ width: w, height: h, radius: r, bezel, dpr, dark }: MapShape): MapPixels {
  const specWidth = Math.round(w * dpr), specHeight = Math.round(h * dpr)
  const disp = new Uint8ClampedArray(w * h * 4)
  const spec = new Uint8ClampedArray(specWidth * specHeight * 4)

  // The bend profile across the bezel, normalised to its peak
  const steps = 128
  const profile = Array.from({ length: steps + 1 }, (_, i) => bend(i / steps))
  const peak = Math.max(...profile.map(Math.abs)) || 1
  const lx = -0.42, ly = -0.91 // light from the top left

  // Distance to the edge, and the outward normal from the distance field's gradient (scale: pixels per CSS px). The
  // normal is only worked out where it changes a pixel: within the bezel, and where the rim has light.
  const distance = (px: number, py: number, scale = 1) => -sdf(px / scale, py / scale, w, h, r)
  const normal = (px: number, py: number, scale = 1) => {
    const x = px / scale, y = py / scale
    const gx = sdf(x + 0.5, y, w, h, r) - sdf(x - 0.5, y, w, h, r)
    const gy = sdf(x, y + 0.5, w, h, r) - sdf(x, y - 0.5, w, h, r)
    const gl = Math.hypot(gx, gy) || 1
    return [gx / gl, gy / gl] as const
  }

  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const i = (y * w + x) * 4
      const dist = distance(x + 0.5, y + 0.5)
      let dx = 0, dy = 0
      if (dist > 0 && dist < bezel) {
        const [nx, ny] = normal(x + 0.5, y + 0.5)
        const m = profile[Math.round((dist / bezel) * steps)]! / peak
        dx = -nx * m // sample inward: a convex edge magnifies toward the rim
        dy = -ny * m
      }
      disp[i] = 128 + dx * 127
      disp[i + 1] = 128 + dy * 127
      disp[i + 2] = 128
      disp[i + 3] = 255
    }
  }
  // On a dark page a white rim reads twice as bright: half the light there
  const rimK = dark ? 0.5 : 1
  for (let y = 0; y < specHeight; y++) {
    for (let x = 0; x < specWidth; x++) {
      const i = (y * specWidth + x) * 4
      const dist = distance(x + 0.5, y + 0.5, dpr)
      if (dist <= 0) continue
      // A thin bright line on the lit edge, a fainter one opposite (light caught inside the glass), a soft inner sheen
      const line = Math.max(0, 1 - dist / 1.6)
      const sheen = Math.max(0, 1 - dist / (bezel * 0.9)) * 0.08
      const light = line * 0.35 + sheen
      let a = 0
      if (light > 0) {
        const [nx, ny] = normal(x + 0.5, y + 0.5, dpr)
        const facing = nx * lx + ny * ly
        // Quiet: a hairline of light, not a bevel (about 12% peak once the tint is over it)
        a = light * (Math.pow(Math.max(0, facing), 1.4) + 0.25 * Math.pow(Math.max(0, -facing), 1.6))
      }
      spec[i] = 255; spec[i + 1] = 255; spec[i + 2] = 255
      spec[i + 3] = Math.min(255, a * rimK * 255)
    }
  }
  return { disp, spec, specWidth, specHeight }
}

type Root = Document | HTMLElement
type Update = () => void
export interface EncodedMaps { disp: string; spec: string }
interface Watcher { users: number; refresh: Update; stop: Update }

const watchers = new Map<Root, Watcher>()
let seq = 0
/** Maps depend only on their shape, so every screen shares them: a screen opened again finds its maps built. */
const maps = new MapCache<EncodedMaps>(48)

function chromium(win: Window): boolean {
  const nav = win.navigator as Navigator & { userAgentData?: { brands?: readonly { brand: string }[] } }
  return Boolean(nav.userAgentData?.brands?.some(b => /Chromium|Google Chrome|HeadlessChrome/.test(b.brand)))
}

export function liquidSupported(): boolean {
  return typeof window !== 'undefined' && chromium(window) && !window.matchMedia(REDUCED).matches
}

function effectiveDpr(win: Window): number {
  const p = new URLSearchParams(win.location.search), override = Number(p.get('dpr'))
  return override > 0 ? Math.max(.5, Math.min(4, override)) : Math.min(p.get('quality') === 'low' ? 1.5 : 2, win.devicePixelRatio || 1)
}

export function encodeMaps(shape: MapShape): EncodedMaps {
  const pixels = buildMapPixels(shape)
  // These maps were drawn through a canvas, which keeps colour premultiplied: a fully clear pixel came back black.
  const spec = pixels.spec
  for (let i = 3; i < spec.length; i += 4) if (spec[i] === 0) spec[i - 3] = spec[i - 2] = spec[i - 1] = 0
  return {
    disp: pngDataURL(shape.width, shape.height, pixels.disp),
    spec: pngDataURL(pixels.specWidth, pixels.specHeight, spec),
  }
}

function el<K extends keyof SVGElementTagNameMap>(
  doc: Document, name: K, attrs: Record<string, string | number>, parent?: SVGElement,
): SVGElementTagNameMap[K] {
  const n = doc.createElementNS(NS, name)
  for (const [k, v] of Object.entries(attrs)) n.setAttribute(k, String(v))
  parent?.append(n)
  return n
}

interface Measured { w: number; h: number; radius: number }
interface Attachment { measure(): Measured | undefined; apply(measured: Measured | undefined): void; update: Update; schedule: Update; stop: Update }
function attach(node: HTMLElement, defs: SVGDefsElement): Attachment {
  const doc = node.ownerDocument
  const win = doc.defaultView!
  const id = `lg-${++seq}`
  const filter = el(doc, 'filter', { id, x: 0, y: 0, filterUnits: 'userSpaceOnUse', primitiveUnits: 'userSpaceOnUse', 'color-interpolation-filters': 'sRGB' }, defs)
  const blur = el(doc, 'feGaussianBlur', { in: 'SourceGraphic', result: 'frost' }, filter)
  const dimg = el(doc, 'feImage', { x: 0, y: 0, preserveAspectRatio: 'none', result: 'map' }, filter)
  const dmap = el(doc, 'feDisplacementMap', { in: 'frost', in2: 'map', xChannelSelector: 'R', yChannelSelector: 'G', result: 'bent' }, filter)
  const sat = el(doc, 'feColorMatrix', { in: 'bent', type: 'saturate', result: 'lifted' }, filter)
  const simg = el(doc, 'feImage', { x: 0, y: 0, preserveAspectRatio: 'none', result: 'rim' }, filter)
  el(doc, 'feComposite', { in: 'rim', in2: 'lifted', operator: 'over' }, filter)

  let raf = 0
  let last = ''
  const originalFilter = node.style.backdropFilter
  // Reading and writing are separate, so a scan can read every new surface before writing any: one layout, not one each.
  const measure = (): Measured | undefined => {
    const w = node.offsetWidth, h = node.offsetHeight
    if (!w || !h) return undefined
    const cs = win.getComputedStyle(node)
    return { w, h, radius: Math.min(parseFloat(cs.borderTopLeftRadius) || 0, w / 2, h / 2) }
  }
  const apply = (measured: Measured | undefined) => {
    if (!measured) return
    const { w, h, radius: r } = measured
    const options = parseLiquidOptions(node.dataset)
    const bezel = Math.min(options.bezel, r || options.bezel, Math.min(w, h) / 2)
    const shape: MapShape = { width: w, height: h, radius: Math.round(r), bezel: Math.round(bezel), dpr: effectiveDpr(win), dark: doc.documentElement.dataset.scheme === 'dark' }
    const key = mapKey(shape)
    if (key !== last) {
      const encoded = maps.getOrBuild(key, () => encodeMaps(shape))
      for (const f of [filter, dimg, simg]) {
        f.setAttribute('width', String(w))
        f.setAttribute('height', String(h))
      }
      dimg.setAttribute('href', encoded.disp)
      simg.setAttribute('href', encoded.spec)
      last = key
    }
    dmap.setAttribute('scale', (options.strength * 2).toFixed(1))
    blur.setAttribute('stdDeviation', String(options.frost))
    sat.setAttribute('values', String(options.saturation))
    node.style.backdropFilter = `url(#${id})`
    node.dataset.lg = ''
  }
  const update = () => {
    if (raf) win.cancelAnimationFrame(raf)
    raf = 0
    apply(measure())
  }
  const schedule = () => { if (!raf) raf = win.requestAnimationFrame(update) }
  const ro = new ResizeObserver(schedule)
  ro.observe(node)
  return {
    measure, apply, update, schedule,
    stop: () => {
      ro.disconnect()
      if (raf) win.cancelAnimationFrame(raf)
      filter.remove()
      node.style.backdropFilter = originalFilter
      delete node.dataset.lg
    },
  }
}

function createWatcher(root: Root, doc: Document, win: Window): Watcher {
  const solid = win.matchMedia(REDUCED)
  const live = new Map<HTMLElement, Attachment>()
  let svg: SVGSVGElement | undefined
  let defs: SVGDefsElement | undefined
  let scanFrame = 0
  let resolution: MediaQueryList | undefined
  let rawDpr: number | undefined
  let mapDpr: number | undefined
  let stopped = false
  const clear = () => {
    for (const a of live.values()) a.stop()
    live.clear()
    svg?.remove()
    svg = undefined
    defs = undefined
  }
  const scan = () => {
    if (scanFrame) win.cancelAnimationFrame(scanFrame)
    scanFrame = 0
    if (stopped) return
    doc.documentElement.toggleAttribute('data-liquid-on', !solid.matches)
    if (solid.matches) { clear(); return }
    const nodes = new Set(root.querySelectorAll<HTMLElement>(SELECTOR))
    if (root instanceof HTMLElement && root.matches(SELECTOR)) nodes.add(root)
    for (const [node, a] of live) if (!nodes.has(node)) { a.stop(); live.delete(node) }
    const added: Attachment[] = []
    for (const node of nodes) {
      if (!(node instanceof HTMLElement) || live.has(node)) continue
      if (!defs) {
        svg = el(doc, 'svg', { width: 0, height: 0, 'aria-hidden': 'true', style: 'position:absolute;width:0;height:0;overflow:hidden', 'color-interpolation-filters': 'sRGB' })
        defs = el(doc, 'defs', {}, svg)
        doc.body.append(svg)
      }
      const attachment = attach(node, defs)
      live.set(node, attachment)
      added.push(attachment)
    }
    const measured = added.map(a => a.measure())
    added.forEach((a, i) => a.apply(measured[i]))
  }
  const refresh = () => { for (const a of live.values()) a.update() }
  const holdsGlass = (n: Node) => n instanceof Element && (n.matches(SELECTOR) || n.querySelector(SELECTOR) !== null)
  const observer = new MutationObserver(records => {
    if (solid.matches || stopped) return
    let rescan = false
    for (const record of records) {
      if (record.type === 'attributes') {
        if (record.attributeName === 'data-liquid') rescan = true
        else if (record.target instanceof HTMLElement) live.get(record.target)?.schedule()
      } else if ([...record.addedNodes, ...record.removedNodes].some(holdsGlass)) rescan = true
    }
    if (rescan && !scanFrame) scanFrame = win.requestAnimationFrame(scan)
  })
  observer.observe(root, { childList: true, subtree: true, attributes: true, attributeFilter: OPTIONS })
  solid.addEventListener('change', scan)
  // Display and zoom changes normally fire these events. The visible-page check also
  // catches silent Chromium DPR emulation without a continuous animation frame loop.
  function checkDpr() {
    const raw = win.devicePixelRatio, next = effectiveDpr(win)
    if (raw !== rawDpr) {
      resolution?.removeEventListener('change', checkDpr)
      resolution = win.matchMedia(`(resolution: ${raw}dppx)`)
      resolution.addEventListener('change', checkDpr)
      rawDpr = raw
    }
    if (next !== mapDpr) { mapDpr = next; refresh() }
  }
  scan()
  checkDpr()
  win.addEventListener('resize', checkDpr)
  win.visualViewport?.addEventListener('resize', checkDpr)
  doc.addEventListener('visibilitychange', checkDpr)
  const timer = win.setInterval(() => { if (!doc.hidden) checkDpr() }, 400)
  return {
    users: 0, refresh,
    stop: () => {
      stopped = true
      observer.disconnect()
      solid.removeEventListener('change', scan)
      resolution?.removeEventListener('change', checkDpr)
      win.removeEventListener('resize', checkDpr)
      win.visualViewport?.removeEventListener('resize', checkDpr)
      doc.removeEventListener('visibilitychange', checkDpr)
      win.clearInterval(timer)
      if (scanFrame) win.cancelAnimationFrame(scanFrame)
      clear()
      doc.documentElement.removeAttribute('data-liquid-on')
    },
  }
}

/** Start one shared watcher per root. Each caller releases its own reference on cleanup. */
export function startLiquidGlass(root: Root = document): () => void {
  const doc = root instanceof Document ? root : root.ownerDocument
  const win = doc.defaultView
  if (!win || !chromium(win)) return () => {}
  let watcher = watchers.get(root)
  if (!watcher) {
    watcher = createWatcher(root, doc, win)
    watchers.set(root, watcher)
  }
  watcher.users++
  let released = false
  return () => {
    if (released) return
    released = true
    if (--watcher.users === 0) {
      watcher.stop()
      watchers.delete(root)
    }
  }
}

/** Call after a scheme change to rebuild the specular maps of all live glass. */
export function refreshLiquidGlass(): void {
  for (const watcher of watchers.values()) watcher.refresh()
}
