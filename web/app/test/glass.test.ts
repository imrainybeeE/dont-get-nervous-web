import { describe, expect, it } from 'vitest'
import { buildMapPixels, liquidSupported, MapCache, mapKey, parseLiquidOptions, type MapShape } from '../src/glass/liquidGlass.ts'

const shape: MapShape = { width: 40, height: 30, radius: 10, bezel: 8, dpr: 2, dark: false }
const at = (pixels: Uint8ClampedArray, width: number, x: number, y: number) =>
  [...pixels.slice((y * width + x) * 4, (y * width + x) * 4 + 4)]

describe('liquid glass maps', () => {
  it('samples inward at opposing edges, leaves the flat centre neutral and the corner unlit', () => {
    const m = buildMapPixels(shape)
    expect(m.disp.length).toBe(40 * 30 * 4)
    expect([m.specWidth, m.specHeight]).toEqual([80, 60])
    expect(at(m.disp, 40, 20, 15)).toEqual([128, 128, 128, 255])
    expect(at(m.disp, 40, 0, 15)[0]).toBeGreaterThan(128)
    expect(at(m.disp, 40, 39, 15)[0]).toBeLessThan(128)
    expect(at(m.disp, 40, 20, 0)[1]).toBeGreaterThan(128)
    expect(at(m.disp, 40, 20, 29)[1]).toBeLessThan(128)
    expect(at(m.spec, 80, 0, 0)).toEqual([0, 0, 0, 0])
    expect(at(m.spec, 80, 40, 0)[3]).toBeGreaterThan(at(m.spec, 80, 40, 59)[3]!)
  })
  it('halves dark rim intensity without changing displacement; preserves fractional DPR geometry', () => {
    const light = buildMapPixels({ ...shape, dpr: 1.5 })
    const dark = buildMapPixels({ ...shape, dpr: 1.5, dark: true })
    expect([light.specWidth, light.specHeight]).toEqual([60, 45])
    expect(dark.disp).toEqual(light.disp)
    for (let i = 3; i < light.spec.length; i += 4) {
      expect(Math.abs(dark.spec[i]! * 2 - light.spec[i]!)).toBeLessThanOrEqual(1)
    }
    expect(Math.max(...light.spec.filter((_, i) => i % 4 === 3))).toBeGreaterThan(0)
  })
  it('keys every map input independently', () => {
    const keys = [shape, { ...shape, width: 41 }, { ...shape, height: 31 }, { ...shape, radius: 11 },
      { ...shape, bezel: 7 }, { ...shape, dpr: 1.5 }, { ...shape, dark: true }].map(mapKey)
    expect(new Set(keys).size).toBe(keys.length)
    expect(mapKey({ ...shape })).toBe(keys[0])
  })
  it('evicts the least recently used map and stays bounded across resizes', () => {
    const cache = new MapCache<object>(2)
    const first = cache.getOrBuild('a', () => ({}))
    const second = cache.getOrBuild('b', () => ({}))
    expect(cache.getOrBuild('a', () => { throw new Error('cache miss') })).toBe(first)
    cache.getOrBuild('c', () => ({}))
    expect(cache.getOrBuild('b', () => ({}))).not.toBe(second)
    for (let i = 0; i < 100; i++) cache.getOrBuild(String(i), () => ({}))
    expect(cache.size).toBe(2)
    cache.clear()
    expect(cache.size).toBe(0)
  })
})

describe('liquid glass options', () => {
  it('uses the approved toolbar defaults and accepts surface overrides including zero frost', () => {
    expect(parseLiquidOptions({})).toEqual({ bezel: 14, strength: 14, frost: 3, saturation: 1.6 })
    expect(parseLiquidOptions({ liquidBezel: '10', liquidStrength: '8', liquidFrost: '0', liquidSat: '1.8' }))
      .toEqual({ bezel: 10, strength: 8, frost: 0, saturation: 1.8 })
    expect(parseLiquidOptions({ liquidBezel: 'NaN', liquidStrength: '-1', liquidFrost: 'Infinity', liquidSat: '' }))
      .toEqual(parseLiquidOptions({}))
    expect(liquidSupported()).toBe(false)
  })
})
