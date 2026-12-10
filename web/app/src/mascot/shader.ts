import { MAX_DROPS, MAX_RIPPLES } from "./sim.ts";

export const vertexShader = /* glsl */ `#version 300 es
void main() {
  vec2 p = vec2(float((gl_VertexID << 1) & 2), float(gl_VertexID & 2));
  gl_Position = vec4(p * 2.0 - 1.0, 0.0, 1.0);
}`;

export const fragmentShader = /* glsl */ `#version 300 es
precision highp float;
out vec4 outColor;

#define MAX_DROPS ${MAX_DROPS}
#define MAX_RIPPLES ${MAX_RIPPLES}

uniform vec2 uRes;
uniform float uExtent;
uniform float uTime;
uniform vec4 uBody;          // centre, radius
uniform mat3 uInv;           // local-from-world deformation
uniform mat3 uDeform;
uniform float uLip;
uniform float uStep;        // sphere-tracing step factor, shrunk when waves steepen the field
uniform float uSag;
uniform vec4 uModeC;
uniform vec4 uModeS;
uniform float uWobble;
uniform vec4 uAnchor;
uniform vec4 uReach;
uniform vec4 uDrops[MAX_DROPS];
uniform int uDropN;
uniform vec4 uRipP[MAX_RIPPLES]; // world origin, age
uniform vec4 uRipW[MAX_RIPPLES]; // amp, k, speed, damping
uniform int uRipN;
uniform vec4 uDent;          // world point, depth
uniform float uCym;
uniform float uCymPhase;
uniform vec3 uEyeL;
uniform vec3 uEyeR;
uniform vec4 uMouth;         // centre, openness (0 hides it)
uniform vec4 uEye;           // openness, size
uniform vec4 uMood;          // happy, worried, squint left, squint right
uniform float uCurrents;
uniform float uGlow;
uniform vec3 uAbsorb;
uniform vec3 uTint;
uniform vec3 uTintLight;
uniform vec3 uShell;
uniform float uDark;
uniform float uSmall;       // 1 below about 36 px on screen, 0 from about 56 px
uniform vec4 uBound;

const float PLANE = -1.25;
const float CAM = 14.0;
const vec3 LIGHT = vec3(-0.32, 0.62, 0.72);
const float IOR = 1.36;

float smin(float a, float b, float k) {
  float h = max(k - abs(a - b), 0.0) / k;
  return min(a, b) - h * h * k * 0.25;
}

// Body in its own deformed frame: a sphere, plus Rayleigh modes on the silhouette, plus a slow living wobble.
float bodyLocal(vec3 q) {
  float l = length(q);
  float d = l - uBody.w;
  float rxy = length(q.xy);
  float c1 = q.x / max(rxy, 1e-4), s1 = q.y / max(rxy, 1e-4);
  float c2 = c1 * c1 - s1 * s1, s2 = 2.0 * c1 * s1;
  float c3 = c2 * c1 - s2 * s1, s3 = s2 * c1 + c2 * s1;
  float c4 = c2 * c2 - s2 * s2, s4 = 2.0 * c2 * s2;
  float c5 = c4 * c1 - s4 * s1, s5 = s4 * c1 + c4 * s1;
  float sp = (rxy * rxy) / max(l * l, 1e-4);
  // Gravity: a drop is fuller low down and narrower up top.
  d -= uSag * (q.x * q.x / max(l * l, 1e-4)) * (-q.y / max(l, 1e-4)) * 2.6;
  d -= (dot(uModeC, vec4(c2, c3, c4, c5)) + dot(uModeS, vec4(s2, s3, s4, s5))) * sp;
  float t = uTime;
  d -= uWobble * (sin(q.x * 2.3 + t * 1.1) * sin(q.y * 2.0 - t * 0.9 + 0.7) + 0.6 * sin(q.z * 2.6 + q.y * 1.4 + t * 1.3));
  // Listening: a standing hexagonal wave on the face, like sand on a speaker.
  vec2 cu = q.xy * 10.0;
  float hex = cos(cu.x) + cos(-0.5 * cu.x + 0.866 * cu.y) + cos(-0.5 * cu.x - 0.866 * cu.y);
  d -= uCym * (hex / 3.0) * cos(uCymPhase) * smoothstep(0.25, 0.95, q.z / uBody.w);
  return d;
}

float ripples(vec3 p) {
  float r = 0.0;
  for (int i = 0; i < MAX_RIPPLES; i++) {
    if (i >= uRipN) break;
    vec4 P = uRipP[i];
    vec4 W = uRipW[i];
    float dist = length(p - P.xyz);
    float x = dist - W.z * P.w;
    float env = exp(-x * x * W.y * W.y * 0.09);
    r += W.x * env * exp(-W.w * P.w) * cos(W.y * x) / (1.0 + dist * 1.5);
  }
  return r;
}

float scene(vec3 p) {
  vec3 q = uInv * (p - uBody.xyz);
  float d = bodyLocal(q) * uLip;
  if (abs(d) < 0.3) {
    float gate = 1.0 - smoothstep(0.12, 0.3, abs(d));
    vec3 dp = p - uDent.xyz;
    d += gate * (uDent.w * exp(-dot(dp, dp) * 9.0) - ripples(p));
  }
  if (uAnchor.w > 0.01) d = smin(d, length(p - uAnchor.xyz) - uAnchor.w, 0.75);
  if (uReach.w > 0.01) d = smin(d, length(p - uReach.xyz) - uReach.w, 0.6);
  for (int i = 0; i < MAX_DROPS; i++) {
    if (i >= uDropN) break;
    vec4 D = uDrops[i];
    d = smin(d, length(p - D.xyz) - D.w, 0.12 + D.w * 1.1);
  }
  return d;
}

float sdEllipsoid(vec3 p, vec3 r) {
  float k0 = length(p / r);
  float k1 = length(p / (r * r));
  return k0 * (k0 - 1.0) / k1;
}

// A ray against one eye: an ellipsoid riding the body's deformation. Returns t along the ray (or -1) and its normal.
float eyeRay(vec3 o, vec3 d, vec3 c, float side, out vec3 nrm) {
  vec3 r = vec3(0.095, 0.135 * uEye.x, 0.07) * uEye.y;
  vec3 oo = (uInv * (o - c)) / r;
  vec3 dd = (uInv * d) / r;
  float a = dot(dd, dd), b = dot(oo, dd), cc = dot(oo, oo) - 1.0;
  float h = b * b - a * cc;
  nrm = vec3(0.0, 0.0, 1.0);
  if (h < 0.0) return -1.0;
  float t = (-b - sqrt(h)) / a;
  if (t < 0.0) return -1.0;
  vec3 q = oo + dd * t;
  // Liquid eyelids: happy pushes the lower lid up into an arc, worry drops the outer upper lid, a squint closes both.
  float squint = side < 0.0 ? uMood.z : uMood.w;
  float lower = -1.0 + uMood.x * (1.45 - 0.9 * q.x * q.x) + squint * 0.6;
  float upper = 1.0 - uMood.y * (0.75 + 0.55 * side * q.x) - squint * 0.6;
  if (q.y < lower || q.y > upper) return -1.0;
  nrm = normalize(transpose(uInv) * (q / r));
  return t;
}

// The speaking mouth: a flattened ellipsoid like the eyes, its top lip curving up at the corners into a smile.
float mouthRay(vec3 o, vec3 d, out vec3 nrm) {
  nrm = vec3(0.0, 0.0, 1.0);
  if (uMouth.w < 0.02) return -1.0;
  vec3 r = vec3(0.12, 0.02 + 0.08 * uMouth.w, 0.06) * uEye.y;
  vec3 oo = (uInv * (o - uMouth.xyz)) / r;
  vec3 dd = (uInv * d) / r;
  float a = dot(dd, dd), b = dot(oo, dd), cc = dot(oo, oo) - 1.0;
  float h = b * b - a * cc;
  if (h < 0.0) return -1.0;
  float t = (-b - sqrt(h)) / a;
  if (t < 0.0) return -1.0;
  vec3 q = oo + dd * t;
  if (q.y > 0.3 + 0.55 * q.x * q.x) return -1.0;
  nrm = normalize(transpose(uInv) * (q / r));
  return t;
}

vec3 normalAt(vec3 p) {
  const vec2 e = vec2(1.0, -1.0) * 0.0015;
  return normalize(e.xyy * scene(p + e.xyy) + e.yyx * scene(p + e.yyx) + e.yxy * scene(p + e.yxy) + e.xxx * scene(p + e.xxx));
}

float roundedBox(vec2 p, vec2 b, float r) {
  vec2 q = abs(p) - b + r;
  return length(max(q, 0.0)) + min(max(q.x, q.y), 0.0) - r;
}

float softbox(vec3 d, vec3 dir, vec2 size, float radius, float mullion) {
  float c = dot(d, dir);
  if (c <= 0.0) return 0.0;
  vec3 right = normalize(cross(vec3(0.0, 1.0, 0.0), dir));
  vec3 up = cross(dir, right);
  vec2 p = vec2(dot(d, right), dot(d, up)) / c;
  float box = smoothstep(0.025, -0.025, roundedBox(p, size, radius));
  if (mullion > 0.0) box *= mix(1.0, smoothstep(0.0, 0.02, abs(p.x)), mullion);
  return box;
}

// A photographer's studio: a big two-pane softbox up left, a tall strip behind right, a dot overhead, the page behind.
vec3 env(vec3 d) {
  vec3 top = uDark > 0.5 ? uShell * 2.2 + 0.035 : mix(uShell, vec3(1.0), 0.55) * 1.08;
  vec3 floorC = uShell * (uDark > 0.5 ? 0.45 : 0.62);
  vec3 c = mix(floorC, top, smoothstep(-0.55, 0.75, d.y));
  c = mix(c, uShell * 0.95, smoothstep(0.05, -0.7, d.z));
  c += vec3(1.0, 0.99, 0.96) * 26.0 * softbox(d, normalize(vec3(-0.5, 0.88, 0.42)), vec2(0.36, 0.22), 0.1, 0.0);
  c += vec3(0.96, 0.98, 1.0) * 7.0 * softbox(d, normalize(vec3(0.92, 0.22, -0.3)), vec2(0.07, 0.75), 0.05, 0.0);
  c += vec3(1.0) * 5.0 * softbox(d, normalize(vec3(0.25, 1.0, 0.15)), vec2(0.12, 0.12), 0.12, 0.0);
  c += uTintLight * 0.6 * smoothstep(0.2, -0.9, d.y) * (1.0 - uDark * 0.4);
  return c;
}

// 2D silhouette of everything, for the shadow on the page.
float field2D(vec2 p) {
  vec2 q = (uInv * vec3(p - uBody.xy, 0.0)).xy;
  float d = (length(q) - uBody.w) * uLip;
  if (uAnchor.w > 0.01) d = smin(d, length(p - uAnchor.xy) - uAnchor.w, 0.75);
  if (uReach.w > 0.01) d = smin(d, length(p - uReach.xy) - uReach.w, 0.6);
  for (int i = 0; i < MAX_DROPS; i++) {
    if (i >= uDropN) break;
    vec4 D = uDrops[i];
    // Small beads cast faint, tight shadows: their full-blur shadow reads as dirt on the page.
    float r = max(D.w * 1.15 - 0.06, 0.0);
    if (r > 0.0) d = smin(d, length(p - D.xy) - r, 0.12 + r);
  }
  return d;
}

// The page behind the liquid, with its tinted shadow and the caustic the liquid focuses into it.
vec3 page(vec2 pp, out float amount) {
  vec2 q = pp + LIGHT.xy * ((0.0 - PLANE) / LIGHT.z) * 0.55;
  float f = field2D(q);
  float blur = 0.32;
  float shadow = 1.0 - smoothstep(-blur, blur * 1.6, f);
  float ambient = 1.0 - smoothstep(-0.2, 0.9, field2D(pp + vec2(0.0, 0.18)));
  vec3 through = mix(vec3(1.0), uTint, 0.75) * (uDark > 0.5 ? 0.35 : 0.6);
  vec3 c = uShell * mix(vec3(1.0), through, shadow * 0.85);
  c *= 1.0 - ambient * (uDark > 0.5 ? 0.35 : 0.16);
  vec2 cc = q - uBody.xy - vec2(0.12, -0.32);
  float core = exp(-dot(cc, cc) * 4.5);
  float t = uTime;
  vec2 w = q * 4.5;
  float lines = pow(abs(sin(w.x + sin(w.y * 1.3 + t * 1.4) * 1.2) + sin(w.y * 0.9 + sin(w.x * 1.1 - t * 1.1) * 1.3)) * 0.5, 3.0);
  float caustic = core * (0.55 + 0.9 * lines) * shadow;
  c += uTintLight * caustic * (uDark > 0.5 ? 0.5 : 0.85);
  // Dark scheme: a soft rim of light around the drop, kept tight when large so it doesn't flood the page.
  if (uDark > 0.5) c += uTint * mix(0.035, 0.05, uSmall) * exp(-max(field2D(pp), 0.0) * mix(6.0, 2.4, uSmall)) * (1.0 + uGlow);
  amount = clamp(max(max(abs(c.r - uShell.r), abs(c.g - uShell.g)), abs(c.b - uShell.b)) * 40.0, 0.0, 1.0);
  return c;
}

vec3 pageAlong(vec3 o, vec3 d) {
  float a;
  if (d.z < -0.02) {
    float t = (PLANE - o.z) / d.z;
    return page(o.xy + d.xy * t, a);
  }
  return env(d) * 0.6;
}

float flow(vec3 q) {
  float t = uTime;
  q *= 2.1;
  q += 0.65 * vec3(sin(q.y * 1.3 + t * 0.7), sin(q.z * 1.7 - t * 0.6), sin(q.x * 1.5 + t * 0.8));
  q += 0.35 * vec3(sin(q.z * 2.3 - t * 1.1), sin(q.x * 2.1 + t * 0.9), sin(q.y * 2.7 + t));
  float f = sin(q.x + q.y * 0.7 + t * 1.4) * sin(q.y - q.z * 0.6 - t * 0.95);
  return smoothstep(0.3, 0.95, f);
}

vec3 softClip(vec3 c) {
  vec3 k = vec3(0.86);
  return mix(c, k + (1.0 - k) * (1.0 - exp(-(c - k) / (1.0 - k))), step(k, c));
}

vec3 toSRGB(vec3 c) {
  c = max(c, 0.0);
  return mix(c * 12.92, 1.055 * pow(c, vec3(1.0 / 2.4)) - 0.055, step(0.0031308, c));
}

vec3 shade(vec3 p, vec3 rd) {
  vec3 n = normalAt(p);
  float cosi = clamp(dot(-rd, n), 0.0, 1.0);
  float F = 0.025 + 0.975 * pow(1.0 - cosi, 5.0);

  // Through the liquid: refract in, march to the far side (or an eye), refract out onto the page.
  vec3 r1 = refract(rd, n, 1.0 / IOR);
  vec3 q = p - n * 0.004;
  vec3 enL, enR;
  float tL = eyeRay(q, r1, uEyeL, -1.0, enL);
  float tR = eyeRay(q, r1, uEyeR, 1.0, enR);
  float tEye = 1e9;
  vec3 en = vec3(0.0, 0.0, 1.0);
  if (tL > 0.0) { tEye = tL; en = enL; }
  if (tR > 0.0 && tR < tEye) { tEye = tR; en = enR; }
  vec3 enM;
  float tM = mouthRay(q, r1, enM);
  bool mouth = tM > 0.0 && tM < tEye;
  if (mouth) { tEye = tM; en = enM; }
  float travel = 0.0;
  float cur = 0.0;
  bool hitEye = false;
  for (int i = 0; i < 64; i++) {
    float d = -scene(q);
    if (d < 0.001 && travel > 0.01) break;
    float st = clamp(d * 0.9, 0.012, 0.3);
    if (travel + st >= tEye) {
      q += r1 * (tEye - travel);
      travel = tEye;
      hitEye = true;
      break;
    }
    if (uCurrents > 0.02) cur += flow(uInv * (q - uBody.xyz)) * st;
    q += r1 * st;
    travel += st;
  }
  vec3 T = exp(-uAbsorb * travel);
  vec3 behind;
  vec3 keyDir = normalize(LIGHT);
  if (hitEye) {
    vec3 er = reflect(r1, en);
    float ef = 0.04 + 0.96 * pow(1.0 - clamp(dot(-r1, en), 0.0, 1.0), 5.0);
    float catchLight = mouth ? 0.0 : pow(max(dot(er, keyDir), 0.0), mix(80.0, 9.0, uSmall)) * mix(2.5, 6.0, uSmall);
    behind = vec3(0.003, 0.006, 0.005) + env(er) * 0.12 * ef + vec3(catchLight);
  } else {
    vec3 n2 = normalAt(q);
    vec3 r2 = refract(r1, -n2, IOR);
    behind = dot(r2, r2) < 0.01 ? env(reflect(r1, -n2)) * 0.35 : pageAlong(q, r2);
  }
  float lit = 0.5 + 0.5 * dot(n, keyDir);
  float rim = 1.0 - cosi;
  // Light from the key focuses on the far side of a drop: a bright crescent inside the edge, opposite the light.
  vec2 nxy = n.xy / max(length(n.xy), 1e-4);
  float side = dot(nxy, -normalize(LIGHT.xy));
  float crescent = smoothstep(0.1, 0.95, side) * smoothstep(0.2, 0.7, rim) * (1.0 - smoothstep(0.82, 0.98, rim));
  // Less milky scatter when large, so the page shows through like water; small keeps it for a solid, readable body.
  vec3 scatter = uTint * (1.0 - exp(-travel * 0.9)) * (0.1 + 0.28 * lit) * mix(0.5, 1.0, uSmall) * (1.0 + uDark * 0.35);
  scatter += uTintLight * crescent * (1.0 - uDark * 0.3);
  scatter += uTintLight * uGlow * (1.0 - exp(-travel * 1.6)) * 0.7;
  scatter += uTintLight * cur * uCurrents * 1.5;
  vec3 trans = behind * T * (1.0 - 0.5 * smoothstep(0.6, 0.97, rim)) + scatter;
  vec3 refl = env(reflect(rd, n)) * (1.0 - 0.4 * smoothstep(0.88, 1.0, rim));
  vec3 col = mix(trans, refl, F);
  col += vec3(1.0) * pow(max(dot(reflect(rd, n), normalize(vec3(-0.4, 0.75, 0.55))), 0.0), 700.0) * 6.0;
  return col;
}

void main() {
  vec2 uv = gl_FragCoord.xy / uRes * 2.0 - 1.0;
  vec2 w = uv * uExtent;
  vec3 ro = vec3(0.0, 0.0, CAM);
  vec3 rd = normalize(vec3(w, 0.0) - ro);
  float pix = 2.0 * uExtent / uRes.y;

  float bgAmount;
  vec3 bgPoint = ro + rd * ((PLANE - ro.z) / rd.z);
  vec3 bg = page(bgPoint.xy, bgAmount);

  vec3 oc = ro - uBound.xyz;
  float b = dot(oc, rd);
  float h = b * b - (dot(oc, oc) - uBound.w * uBound.w);
  vec3 col = bg;
  float cover = 0.0;
  if (h > 0.0) {
    float sh = sqrt(h);
    float t = max(-b - sh, 0.0);
    float tf = -b + sh;
    float dmin = 1e9, tmin = t;
    bool hit = false;
    for (int i = 0; i < 160; i++) {
      vec3 p = ro + rd * t;
      float d = scene(p);
      if (d < dmin) { dmin = d; tmin = t; }
      if (d < 0.0008) { hit = true; break; }
      t += d * uStep;
      if (t > tf) break;
    }
    if (hit) cover = 1.0;
    else cover = clamp(1.0 - dmin / (pix * 1.2), 0.0, 1.0);
    if (cover > 0.0) {
      vec3 c = shade(ro + rd * (hit ? t : tmin), rd);
      col = mix(bg, softClip(c), cover);
    }
  }
  float alpha = max(bgAmount, cover);
  // The page itself is drawn by the DOM: where nothing differs from it, stay transparent.
  vec3 srgb = toSRGB(col);
  vec3 shell = toSRGB(uShell);
  vec3 fg = alpha > 0.001 ? (srgb - shell * (1.0 - alpha)) / alpha : vec3(0.0);
  outColor = vec4(clamp(fg, 0.0, 1.0) * alpha, alpha);
}`;
