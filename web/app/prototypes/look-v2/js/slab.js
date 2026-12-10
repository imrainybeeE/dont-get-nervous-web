// The slab, drawn for real: one moulded mesh under the DOM, pixel-aligned with .slab, and its soft shadow on the desk.
// Lighting is normalised to the flat top, so the top renders exactly its token colour; only the rounded edges shade.
import * as THREE from "three";
import { mouldedGeometry } from "./engine-geometry.js";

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

const px = (style, name, fallback) => parseFloat(style.getPropertyValue(name)) || fallback;

export async function startSlab({ frame, el }) {
  const html = document.documentElement;
  const params = new URLSearchParams(location.search);
  const canvas = document.createElement("canvas");
  canvas.setAttribute("aria-hidden", "true");
  Object.assign(canvas.style, { position: "fixed", inset: "0", zIndex: "0", pointerEvents: "none", display: "block", visibility: "hidden" });
  document.body.prepend(canvas);
  const gl = canvas.getContext("webgl2", { antialias: true, alpha: false });
  if (!gl) { canvas.remove(); throw Error("WebGL2 unavailable"); }
  const renderer = new THREE.WebGLRenderer({ canvas, context: gl, antialias: true, alpha: false });
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  renderer.toneMapping = THREE.NoToneMapping;
  const dpr = () => Number(params.get("dpr")) || Math.min(window.devicePixelRatio || 1, 2);

  const scene = new THREE.Scene();
  const camera = new THREE.OrthographicCamera(0, 1, 0, -1, -200, 1000);
  camera.position.z = 500;

  const slabMat = new THREE.ShaderMaterial({ vertexShader: VERT, fragmentShader: SLAB_FRAG, uniforms: { albedo: { value: new THREE.Color() }, dark: { value: 0 } } });
  const shadowMat = new THREE.ShaderMaterial({
    vertexShader: VERT, fragmentShader: SHADOW_FRAG, transparent: true, depthWrite: false,
    uniforms: { center: { value: new THREE.Vector2() }, halfSize: { value: new THREE.Vector2() }, radius: { value: 26 }, shade: { value: new THREE.Color() },
      core: { value: 0.2 }, ambient: { value: 0.15 }, blur: { value: 14 }, offset: { value: new THREE.Vector2(5, -8) } },
  });
  const shadow = new THREE.Mesh(new THREE.PlaneGeometry(1, 1), shadowMat);
    scene.add(shadow);

  let slab = null, base = null, built = { w: 0, h: 0, r: 0, b: 0 };
  function build(w, h, r, bevel) {
    const g = mouldedGeometry({ width: w, height: h, radii: [r, r, r, r], thickness: bevel + 8, bevel, bevelHeight: bevel, segments: 18 }).clone();
    base = Float32Array.from(g.attributes.position.array);
    if (slab) { slab.geometry.dispose(); slab.geometry = g; } else { slab = new THREE.Mesh(g, slabMat); scene.add(slab); }
    built = { w, h, r, b: bevel };
  }
  // Grow or shrink by moving each half: corners and the bevel keep their exact shape.
  function fit(w, h) {
    const p = slab.geometry.attributes.position, dw = (w - built.w) / 2, dh = (h - built.h) / 2;
    for (let i = 0; i < p.count; i++) {
      const x = base[i * 3], y = base[i * 3 + 1];
      p.setXY(i, x + Math.sign(x) * dw, y + Math.sign(y) * dh);
    }
    p.needsUpdate = true;
    slab.geometry.computeBoundingSphere();
  }

  function colours() {
    const s = getComputedStyle(html), dark = html.dataset.scheme === "dark";
    renderer.setClearColor(new THREE.Color().setStyle(s.getPropertyValue("--desk").trim()), 1);
    slabMat.uniforms.albedo.value.setStyle(s.getPropertyValue("--slab").trim());
    slabMat.uniforms.dark.value = dark ? 1 : 0;
    const u = shadowMat.uniforms;
    u.shade.value.setStyle(dark ? "#000000" : "#18221b");
    u.core.value = dark ? 0.35 : 0.14;
    u.ambient.value = dark ? 0.27 : 0.12;
    u.blur.value = dark ? 18 : 14;
  }
  let lost = false;
  colours();
  new MutationObserver(() => { if (!lost && !gl.isContextLost()) colours(); frame.invalidate(); }).observe(html, { attributes: true, attributeFilter: ["data-scheme"] });

  let size = { w: 0, h: 0, dpr: 0 };
  frame.on("read", () => {
    if (lost || gl.isContextLost()) return;
    const w = innerWidth, h = innerHeight, ratio = dpr();
    if (w !== size.w || h !== size.h || ratio !== size.dpr) {
      size = { w, h, dpr: ratio };
      renderer.setPixelRatio(ratio);
      renderer.setSize(w, h, false);
      canvas.style.width = w + "px"; canvas.style.height = h + "px";
      Object.assign(camera, { left: 0, right: w, top: 0, bottom: -h });
      camera.updateProjectionMatrix();
      shadow.scale.set(w * 3, h * 3, 1);
      shadow.position.set(w / 2, -h / 2, -1);   // under the slab: the slab occludes it
    }
    const r = el.getBoundingClientRect(), style = getComputedStyle(el);
    const radius = px(style, "border-top-left-radius", 26), bevel = px(getComputedStyle(html), "--bevel", 22);
    if (!slab || built.r !== radius || built.b !== bevel) build(r.width, r.height, radius, bevel);
    fit(r.width, r.height);
    slab.position.set(r.left + r.width / 2, -(r.top + r.height / 2), 0);
    const u = shadowMat.uniforms;
    u.center.value.set(r.left + r.width / 2, -(r.top + r.height / 2));
    u.halfSize.value.set(r.width / 2, r.height / 2);
    u.radius.value = radius;
  });
  let first = true;
  frame.on("draw", () => {
    if (lost || gl.isContextLost()) return;
    renderer.render(scene, camera);
    if (first && !gl.isContextLost()) {
      first = false;
      canvas.style.visibility = "";
      html.dataset.engine = "3d";
      html.dataset.ready = "1";
    }
  });
  canvas.addEventListener("webglcontextlost", (e) => {
    e.preventDefault();
    lost = true;
    canvas.style.visibility = "hidden";
    html.dataset.engine = "css";
    html.dataset.ready = "1";
  });
  canvas.addEventListener("webglcontextrestored", () => {
    // Three.js registered its own restore handler first; it rebuilds GPU
    // state and uploads the existing geometry and materials on the next draw.
    lost = false;
    size = { w: 0, h: 0, dpr: 0 };
    colours();
    first = true;
    // Keep the fallback visible until the first restored frame is ready.
    frame.invalidate();
  });
  window.lookSlab = { get slab() { return slab; }, shadow, scene };
  frame.invalidate();
}
