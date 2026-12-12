// The slab, drawn for real: one moulded mesh under the DOM, pixel-aligned with .slab, and its soft shadow on the desk.
// Lighting is normalised to the flat top, so the top renders exactly its token colour; only the rounded edges shade.
import * as THREE from "three";
import { fitGeometry, mouldedGeometry } from "./geometry.ts";

const VERT = `
varying vec3 vN; varying vec2 vP; varying vec2 vW;
void main() { vN = normal; vP = position.xy; vW = (modelMatrix * vec4(position, 1.0)).xy; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }`;

const SLAB_FRAG = `
uniform vec3 albedo; uniform float dark;
varying vec3 vN; varying vec2 vP;
float hash(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
void main() {
  vec3 n = normalize(vN);
  // For the circular bevel, the horizontal normal length is the projected
  // distance across the shoulder. Shade in that space, not in steepness,
  // which compresses the highlight into the last few screen pixels.
  float t = length(n.xy);
  vec2 dir = t > 1e-4 ? n.xy / t : vec2(0.0);
  float lit = dot(dir, normalize(vec2(-0.6, 0.8)));
  float litSide = max(lit, 0.0), farSide = max(-lit, 0.0);
  float band = sin(3.14159265 * t);
  band = band * band * litSide;
  float roll = smoothstep(0.12, 1.0, t);
  float shade = mix(0.10 + 0.31 * farSide, 0.07 + 0.46 * farSide, dark);
  vec3 c = albedo * (1.0 - roll * shade)
    + vec3(1.0, 0.99, 0.97) * band * mix(0.10, 0.016, dark);
  c *= 1.0 + (hash(floor(vP * 0.9)) - 0.5) * 0.004 * roll;
  gl_FragColor = vec4(c, 1.0);
  #include <colorspace_fragment>
}`;

const SHADOW_FRAG = `
uniform vec2 center; uniform vec2 halfSize; uniform float radius; uniform vec3 shade;
uniform float core; uniform float ambient; uniform float blur; uniform vec2 offset;
varying vec2 vW;
float box(vec2 p, vec2 b, float r) { vec2 q = abs(p) - b + r; return min(max(q.x, q.y), 0.0) + length(max(q, 0.0)) - r; }
void main() {
  float d0 = box(vW - center, halfSize, radius);
  float d1 = box(vW - center - offset, halfSize, radius);
  float contact = (1.0 - smoothstep(0.0, 3.0, d0)) * core;
  float falloff = exp(-max(d1, 0.0) / blur) * ambient;
  float a = d0 < -1.0 ? 0.0 : max(contact, falloff);
  gl_FragColor = vec4(shade, a);
  #include <colorspace_fragment>
}`;


// The coordinator owns the only animation clock. No dependency on its implementation.
export interface SlabFrame {
  on(phase: "read" | "draw", fn: () => void): () => void;
  invalidate(): void;
}

export interface SlabOptions {
  el: HTMLElement;
  frame: SlabFrame;
  params?: URLSearchParams;
}

function px(style: CSSStyleDeclaration, name: string, fallback: number): number {
  const value = parseFloat(style.getPropertyValue(name));
  return Number.isFinite(value) ? value : fallback;
}

export function slabPixelRatio(params: URLSearchParams, deviceRatio: number): number {
  const override = Number(params.get("dpr"));
  return Number.isFinite(override) && override > 0 ? override : Math.min(deviceRatio || 1, 2);
}

/** The slab's canvas, context, renderer and materials: everything that doesn't depend on the slab element. */
interface SlabGL {
  canvas: HTMLCanvasElement;
  gl: WebGL2RenderingContext;
  renderer: THREE.WebGLRenderer;
  slabMat: THREE.ShaderMaterial;
  slabUniforms: { albedo: { value: THREE.Color }; dark: { value: number } };
  shadowMat: THREE.ShaderMaterial;
  shadowUniforms: {
    center: { value: THREE.Vector2 }; halfSize: { value: THREE.Vector2 }; radius: { value: number }; shade: { value: THREE.Color };
    core: { value: number }; ambient: { value: number }; blur: { value: number }; offset: { value: THREE.Vector2 };
  };
  shadow: THREE.Mesh<THREE.PlaneGeometry, THREE.ShaderMaterial>;
  /** Releases everything above. */
  release: () => void;
}

function createSlabGL(): SlabGL {
  const canvas = document.createElement("canvas");
  const release: (() => void)[] = [];
  const releaseAll = () => { for (const fn of release.reverse()) fn(); };
  try {
    const gl = canvas.getContext("webgl2", { antialias: true, alpha: false });
    if (!gl) throw Error("WebGL2 unavailable");
    // Even if the Three constructor throws, release the context we obtained.
    release.push(() => gl.getExtension("WEBGL_lose_context")?.loseContext());
    const renderer = new THREE.WebGLRenderer({ canvas, context: gl, antialias: true, alpha: false });
    release.push(() => renderer.dispose());
    renderer.outputColorSpace = THREE.SRGBColorSpace;
    renderer.toneMapping = THREE.NoToneMapping;
    renderer.debug.onShaderError = () => { throw Error("Slab shader compilation failed"); };
    const slabUniforms = { albedo: { value: new THREE.Color() }, dark: { value: 0 } };
    const slabMat = new THREE.ShaderMaterial({ vertexShader: VERT, fragmentShader: SLAB_FRAG, uniforms: slabUniforms });
    release.push(() => slabMat.dispose());
    const shadowUniforms = {
      center: { value: new THREE.Vector2() }, halfSize: { value: new THREE.Vector2() },
      radius: { value: 26 }, shade: { value: new THREE.Color() },
      core: { value: 0.2 }, ambient: { value: 0.15 }, blur: { value: 14 },
      offset: { value: new THREE.Vector2(5, -8) },
    };
    const shadowMat = new THREE.ShaderMaterial({
      vertexShader: VERT, fragmentShader: SHADOW_FRAG, transparent: true, depthWrite: false,
      uniforms: shadowUniforms,
    });
    release.push(() => shadowMat.dispose());
    const shadow = new THREE.Mesh(new THREE.PlaneGeometry(1, 1), shadowMat);
    release.push(() => shadow.geometry.dispose());
    return { canvas, gl, renderer, slabMat, slabUniforms, shadowMat, shadowUniforms, shadow, release: releaseAll };
  } catch (error) {
    releaseAll();
    throw error;
  }
}

let spare: SlabGL | undefined;

/** Called while Home is idle: builds the renderer and compiles both materials, so opening a speech doesn't. */
export function prewarmSlab() {
  if (spare) return;
  try {
    const ready = createSlabGL();
    const probe = new THREE.Mesh(new THREE.PlaneGeometry(1, 1), ready.slabMat);
    ready.renderer.compile(new THREE.Scene().add(ready.shadow, probe), new THREE.OrthographicCamera());
    probe.geometry.dispose();
    ready.shadow.removeFromParent();
    spare = ready;
  } catch { /* startSlab tries again and reports. */ }
}

function takeSlabGL(): SlabGL {
  const ready = spare;
  spare = undefined;
  if (ready && !ready.gl.isContextLost()) return ready;
  ready?.release();
  return createSlabGL();
}

export function startSlab({ el, frame, params = new URLSearchParams(location.search) }: SlabOptions): () => void {
  const html = document.documentElement;
  let mounted: HTMLCanvasElement | undefined;
  const cleanup: (() => void)[] = [() => mounted?.remove()];
  let disposed = false;
  function dispose() {
    if (disposed) return;
    disposed = true;
    for (const fn of cleanup.reverse()) fn();
    html.dataset.engine = "css";
    html.dataset.ready = "1";
  }
  function guard(fn: () => void) {
    return () => {
      if (disposed) return;
      try { fn(); } catch (error) {
        dispose();
        console.warn("Slab renderer off:", error);
      }
    };
  }

  try {
    const parts = takeSlabGL();
    const { canvas, gl, renderer, slabMat, slabUniforms, shadowMat, shadowUniforms, shadow } = parts;
    mounted = canvas;
    cleanup.push(parts.release);
    canvas.className = "slab-renderer";
    canvas.setAttribute("aria-hidden", "true");
    canvas.style.visibility = "hidden";
    document.body.prepend(canvas);

    const scene = new THREE.Scene();
    const camera = new THREE.OrthographicCamera(0, 1, 0, -1, -200, 1000);
    camera.position.z = 500;
    scene.add(shadow);

    let slab: THREE.Mesh<THREE.BufferGeometry, THREE.ShaderMaterial> | undefined;
    let base: Float32Array | undefined;
    let built = { w: 0, h: 0, r: 0, b: 0 };
    cleanup.push(() => slab?.geometry.dispose());
    function build(w: number, h: number, r: number, bevel: number) {
      const g = mouldedGeometry({ width: w, height: h, radii: [r, r, r, r],
        thickness: bevel + 8, bevel, bevelHeight: bevel, segments: 18 });
      base = Float32Array.from(g.getAttribute("position").array);
      if (slab) { slab.geometry.dispose(); slab.geometry = g; }
      else { slab = new THREE.Mesh(g, slabMat); scene.add(slab); }
      built = { w, h, r, b: bevel };
    }
    function colours() {
      const s = getComputedStyle(html), dark = html.dataset.scheme === "dark";
      renderer.setClearColor(new THREE.Color().setStyle(s.getPropertyValue("--desk").trim()), 1);
      slabUniforms.albedo.value.setStyle(s.getPropertyValue("--slab").trim());
      slabUniforms.dark.value = dark ? 1 : 0;
      const shade = (s.getPropertyValue("--slab-shadow-rgb").trim() || s.getPropertyValue("--shade-rgb").trim())
        .split(/\s+/).map(Number);
      shadowUniforms.shade.value.setRGB((shade[0] ?? 0) / 255, (shade[1] ?? 0) / 255,
        (shade[2] ?? 0) / 255, THREE.SRGBColorSpace);
      shadowUniforms.core.value = dark ? 0.35 : 0.14;
      shadowUniforms.ambient.value = dark ? 0.27 : 0.12;
      shadowUniforms.blur.value = dark ? 18 : 14;
    }
    let lost = false, first = true;
    let size = { w: 0, h: 0, dpr: 0 };
    colours();
    const observer = new MutationObserver(guard(() => {
      if (!lost && !gl.isContextLost()) colours();
      frame.invalidate();
    }));
    observer.observe(html, { attributes: true, attributeFilter: ["data-scheme", "style"] });
    cleanup.push(() => observer.disconnect());

    // Observe our own rect as well; the coordinator handles animated position changes.
    const resize = new ResizeObserver(guard(() => frame.invalidate()));
    resize.observe(el);
    cleanup.push(() => resize.disconnect());
    const invalidate = guard(() => frame.invalidate());
    window.addEventListener("resize", invalidate);
    cleanup.push(() => window.removeEventListener("resize", invalidate));

    cleanup.push(frame.on("read", guard(() => {
      if (lost || gl.isContextLost()) return;
      const w = innerWidth, h = innerHeight, ratio = slabPixelRatio(params, window.devicePixelRatio);
      if (w !== size.w || h !== size.h || ratio !== size.dpr) {
        size = { w, h, dpr: ratio };
        renderer.setPixelRatio(ratio);
        renderer.setSize(w, h, false);
        canvas.style.width = w + "px"; canvas.style.height = h + "px";
        Object.assign(camera, { left: 0, right: w, top: 0, bottom: -h });
        camera.updateProjectionMatrix();
        shadow.scale.set(w * 3, h * 3, 1);
        shadow.position.set(w / 2, -h / 2, -1);
      }
      const rect = el.getBoundingClientRect(), style = getComputedStyle(el);
      const radius = px(style, "border-top-left-radius", 26), bevel = px(getComputedStyle(html), "--bevel", 20);
      // A hidden or collapsed slab has no valid geometry. Leave the desk alone.
      shadow.visible = rect.width > 1 && rect.height > 1;
      if (slab) slab.visible = shadow.visible;
      if (!shadow.visible) return;
      // A tiny slab can require CSS-style radius/bevel clamping, so its geometry
      // cannot be shifted from an unconstrained mesh without crossing corners.
      const small = Math.min(rect.width, rect.height, built.w, built.h) <= 2 * Math.max(radius, bevel);
      if (!slab || built.r !== radius || built.b !== bevel ||
          (small && (built.w !== rect.width || built.h !== rect.height))) {
        build(rect.width, rect.height, radius, bevel);
      }
      if (!slab || !base) return;
      fitGeometry(slab.geometry, base, rect.width - built.w, rect.height - built.h);
      slab.visible = true;
      slab.position.set(rect.left + rect.width / 2, -(rect.top + rect.height / 2), 0);
      shadowUniforms.center.value.set(rect.left + rect.width / 2, -(rect.top + rect.height / 2));
      shadowUniforms.halfSize.value.set(rect.width / 2, rect.height / 2);
      shadowUniforms.radius.value = Math.min(radius, rect.width / 2, rect.height / 2);
    })));
    cleanup.push(frame.on("draw", guard(() => {
      if (lost || gl.isContextLost()) return;
      renderer.render(scene, camera);
      if (first && !gl.isContextLost()) {
        first = false;
        canvas.style.visibility = "";
        html.dataset.engine = "3d";
        html.dataset.ready = "1";
      }
    })));

    function onLost(e: Event) {
      e.preventDefault();
      lost = true;
      // Three registers per-geometry disposal listeners in each GPU cache.
      // Detach the lost generation while GL ignores deletion calls. Otherwise
      // WebKit rejects the old buffers when the restored mesh is later disposed.
      slab?.geometry.dispose();
      shadow.geometry.dispose();
      slabMat.dispose();
      shadowMat.dispose();
      canvas.style.visibility = "hidden";
      html.dataset.engine = "css";
      html.dataset.ready = "1";
    }
    const onRestored = guard(() => {
      // Three restores GPU state before this listener; its next draw uploads
      // the existing geometry and materials to the new context.
      lost = false;
      size = { w: 0, h: 0, dpr: 0 };
      colours();
      first = true;
      frame.invalidate();
    });
    canvas.addEventListener("webglcontextlost", onLost);
    canvas.addEventListener("webglcontextrestored", onRestored);
    cleanup.push(() => {
      canvas.removeEventListener("webglcontextlost", onLost);
      canvas.removeEventListener("webglcontextrestored", onRestored);
    });
    frame.invalidate();
    return dispose;
  } catch (error) {
    dispose();
    throw error;
  }
}
