// Open-bottom moulded rounded rectangles, in CSS pixels.
// Concentric rings carry analytic ellipse normals; the flat cap shares the first ring.
import * as THREE from "three";

const HALF_PI = Math.PI / 2;

type Radii = readonly [number, number, number, number];

export interface MouldedGeometryOptions {
  width: number;
  height: number;
  radii?: Radii;
  thickness: number;
  bevel: number;
  bevelHeight?: number;
  segments?: number;
  curveSegments?: number;
}

function mapRadii(r: Radii, fn: (v: number) => number): Radii {
  return [fn(r[0]), fn(r[1]), fn(r[2]), fn(r[3])];
}

function fitRadii(r: Radii, w: number, h: number): Radii {
  const [tl, tr, br, bl] = r;
  const scale = Math.min(1, w / (tl + tr || 1), w / (bl + br || 1),
    h / (tl + bl || 1), h / (tr + br || 1));
  return [tl * scale, tr * scale, br * scale, bl * scale];
}

export function mouldedGeometry({ width, height, radii = [0,0,0,0], thickness, bevel, bevelHeight = bevel, segments = 10, curveSegments }: MouldedGeometryOptions): THREE.BufferGeometry {
  bevel = Math.max(0, Math.min(bevel, Math.min(width, height) / 2 - 0.5));
  bevelHeight = Math.max(0, Math.min(bevelHeight, thickness));
  if (!bevel || !bevelHeight) bevel = bevelHeight = 0;
  segments = Math.max(1, Math.round(segments));
  const r = fitRadii(mapRadii(radii, v => Math.max(0, v)), width, height);

  const w = width / 2 - bevel, h = height / 2 - bevel;
  const [tl, tr, br, bl] = fitRadii(mapRadii(r, v => Math.max(v - bevel, 0.75)), 2 * w, 2 * h);
  const outline: THREE.Vector2[] = [], outward: [number, number][] = [];
  // Counterclockwise in +z view, starting at the right edge.
  const corners: [number, number, number, number][] = [
    [w - tr, h - tr, tr, 0],
    [-w + tl, h - tl, tl, HALF_PI],
    [-w + bl, -h + bl, bl, Math.PI],
    [w - br, -h + br, br, 3 * HALF_PI],
  ];
  for (const [cx, cy, radius, start] of corners) {
    const count = Math.max(1, Math.round(curveSegments ??
      Math.min(48, Math.max(6, Math.ceil((radius + bevel) * HALF_PI / 2.5)))));
    for (let j = 0; j <= count; j++) {
      const a = start + HALF_PI * j / count;
      const nx = Math.cos(a), ny = Math.sin(a);
      const x = cx + radius * nx, y = cy + radius * ny;
      const prev = outline.at(-1);
      if (prev && Math.hypot(x - prev.x, y - prev.y) < 1e-9) continue;
      outline.push(new THREE.Vector2(x, y));
      outward.push([nx, ny]);
    }
  }
  if (outline[0]!.distanceTo(outline.at(-1)!) < 1e-9) {
    outline.pop();
    outward.pop();
  }

  const positions: number[] = [], normals: number[] = [], uvs: number[] = [], indices: number[] = [];
  const n = outline.length;
  function ring(offset: number, z: number, radial: number, vertical: number) {
    const base = positions.length / 3;
    const length = Math.hypot(radial, vertical);
    for (let i = 0; i < n; i++) {
      const [nx, ny] = outward[i]!;
      const x = outline[i]!.x + nx * offset, y = outline[i]!.y + ny * offset;
      positions.push(x, y, z);
      normals.push(nx * radial / length, ny * radial / length, vertical / length);
      uvs.push(x, y);
    }
    return base;
  }
  function join(a: number, b: number) {
    for (let i = 0; i < n; i++) {
      const j = (i + 1) % n;
      indices.push(a + i, b + i, b + j, a + i, b + j, a + j);
    }
  }

  ring(0, thickness, 0, 1);
  for (const face of THREE.ShapeUtils.triangulateShape(outline, [])) {
    const a = face[0]!, b = face[1]!, c = face[2]!;
    const cross = (outline[b]!.x - outline[a]!.x) * (outline[c]!.y - outline[a]!.y)
      - (outline[b]!.y - outline[a]!.y) * (outline[c]!.x - outline[a]!.x);
    indices.push(a, cross >= 0 ? b : c, cross >= 0 ? c : b);
  }
  let last = 0;
  if (bevel) {
    for (let k = 1; k <= segments; k++) {
      const phi = k / segments * HALF_PI;
      const s = Math.sin(phi), c = k === segments ? 0 : Math.cos(phi);
      const next = ring(bevel * s, thickness - bevelHeight + bevelHeight * c,
        s / bevel, c / bevelHeight);
      join(last, next);
      last = next;
    }
  } else {
    last = ring(0, thickness, 1, 0);
  }
  if (thickness > bevelHeight) join(last, ring(bevel, 0, 1, 0));

  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute("position", new THREE.Float32BufferAttribute(positions, 3));
  geometry.setAttribute("normal", new THREE.Float32BufferAttribute(normals, 3));
  geometry.setAttribute("uv", new THREE.Float32BufferAttribute(uvs, 2));
  geometry.setIndex(indices);
  geometry.computeBoundingBox();
  geometry.computeBoundingSphere();
  return geometry;
}

// Keep each corner and its normals intact when the DOM rectangle changes size.
// Always read the original positions so a series of resizes never accumulates error.
export function fitGeometry(geometry: THREE.BufferGeometry, base: Float32Array,
  deltaWidth: number, deltaHeight: number): void {
  const p = geometry.getAttribute("position");
  const dw = deltaWidth / 2, dh = deltaHeight / 2;
  for (let i = 0; i < p.count; i++) {
    const x = base[i * 3]!, y = base[i * 3 + 1]!;
    p.setXY(i, x + Math.sign(x) * dw, y + Math.sign(y) * dh);
  }
  p.needsUpdate = true;
  geometry.computeBoundingSphere();
  geometry.computeBoundingBox();
}
