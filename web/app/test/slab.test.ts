import { describe, expect, it } from "vitest";
import { fitGeometry, mouldedGeometry } from "../src/slab/geometry.ts";
import { slabPixelRatio } from "../src/slab/slabRenderer.ts";

describe("moulded slab", () => {
  const make = () => mouldedGeometry({
    width: 800, height: 600, radii: [26, 26, 26, 26],
    thickness: 28, bevel: 20, bevelHeight: 20, segments: 18,
  });
  it("has the exact outer bounds, a planar cap and unit bevel normals", () => {
    const g = make();
    const p = g.getAttribute("position"), n = g.getAttribute("normal");
    expect(g.boundingBox?.min.toArray()).toEqual([-400, -300, 0]);
    expect(g.boundingBox?.max.toArray()).toEqual([400, 300, 28]);
    let cap = 0, bevel = 0;
    for (let i = 0; i < p.count; i++) {
      const z = p.getZ(i);
      expect(Math.hypot(n.getX(i), n.getY(i), n.getZ(i))).toBeCloseTo(1, 6);
      if (z === 28) {
        cap++;
        expect(Math.hypot(n.getX(i), n.getY(i))).toBe(0);
        expect(n.getZ(i)).toBe(1);
      } else if (z > 8) {
        bevel++;
        expect(n.getZ(i)).toBeGreaterThan(0);
        expect(n.getZ(i)).toBeLessThan(1);
      }
    }
    expect(cap).toBeGreaterThan(4);
    expect(bevel).toBeGreaterThan(cap);
    g.dispose();
  });
  it("moves corners without changing normals, indexes or accumulating resize error", () => {
    const g = make();
    const p = g.getAttribute("position"), base = Float32Array.from(p.array);
    const normals = Float32Array.from(g.getAttribute("normal").array);
    const index = g.index;
    fitGeometry(g, base, 200, -100);
    expect(g.boundingBox?.min.toArray()).toEqual([-500, -250, 0]);
    expect(g.boundingBox?.max.toArray()).toEqual([500, 250, 28]);
    for (let i = 0; i < p.count; i++) {
      expect(p.getX(i)).toBeCloseTo(base[i * 3]! + Math.sign(base[i * 3]!) * 100, 4);
      expect(p.getY(i)).toBeCloseTo(base[i * 3 + 1]! - Math.sign(base[i * 3 + 1]!) * 50, 4);
      expect(p.getZ(i)).toBe(base[i * 3 + 2]);
    }
    expect(g.getAttribute("normal").array).toEqual(normals);
    expect(g.index).toBe(index);
    fitGeometry(g, base, 0, 0);
    expect(p.array).toEqual(base);
    g.dispose();
  });
  it("allocates geometry per owner", () => {
    const a = make(), b = make();
    expect(a).not.toBe(b);
    expect(a.getAttribute("position").array).not.toBe(b.getAttribute("position").array);
    a.dispose(); b.dispose();
  });
  it("clamps a small slab's bevel and radius without non-finite geometry", () => {
    const g = mouldedGeometry({ width: 20, height: 12, radii: [26, 26, 26, 26], thickness: 28, bevel: 20 });
    expect(Array.from(g.getAttribute("position").array).every(Number.isFinite)).toBe(true);
    expect(Array.from(g.getAttribute("normal").array).every(Number.isFinite)).toBe(true);
    expect(g.boundingBox?.max.x).toBeCloseTo(10);
    expect(g.boundingBox?.max.y).toBeCloseTo(6);
    g.dispose();
  });
});

describe("slab pixel ratio", () => {
  it("caps ordinary device ratios, preserves capture overrides and rejects invalid overrides", () => {
    expect(slabPixelRatio(new URLSearchParams(), 3)).toBe(2);
    expect(slabPixelRatio(new URLSearchParams("dpr=3"), 1)).toBe(3);
    for (const invalid of ["0", "-1", "Infinity", "NaN"]) {
      expect(slabPixelRatio(new URLSearchParams("dpr=" + invalid), 1.5)).toBe(1.5);
    }
  });
});
