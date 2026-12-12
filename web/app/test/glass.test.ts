import { createHash } from 'node:crypto'
import { inflateSync } from 'node:zlib'
import { chromium } from 'playwright'
import { describe, expect, it } from 'vitest'
import { buildMapPixels, encodeMaps, liquidSupported, MapCache, mapKey, parseLiquidOptions, type MapShape } from '../src/glass/liquidGlass.ts'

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
  it('draws exactly the approved maps', () => {
    const digest = (s: MapShape) => {
      const m = buildMapPixels(s)
      return createHash('sha256').update(m.disp).update(m.spec).digest('hex').slice(0, 16)
    }
    expect([
      digest({ width: 40, height: 30, radius: 10, bezel: 8, dpr: 2, dark: false }),
      digest({ width: 44, height: 44, radius: 22, bezel: 14, dpr: 1.5, dark: true }),
      digest({ width: 120, height: 36, radius: 10, bezel: 14, dpr: 2, dark: false }),
      digest({ width: 360, height: 48, radius: 22, bezel: 14, dpr: 1, dark: false }),
      digest({ width: 300, height: 560, radius: 22, bezel: 14, dpr: 2, dark: true }),
      digest({ width: 2, height: 2, radius: 0, bezel: 0, dpr: 1, dark: false }),
    ]).toEqual(['0fd29d9300da3b72', '28a664db7dcd1912', '061336b2ef1f0002', '1c1543e943534030', 'cdd957fd64c36e06', '61a5b5ac3697b936'])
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

/** The pixels of an 8-bit RGBA PNG data URL, filters undone. */
function decodePNG(url: string): { width: number; height: number; pixels: Uint8Array } {
  const png = Buffer.from(url.slice('data:image/png;base64,'.length), 'base64')
  let width = 0, height = 0
  const data: Buffer[] = []
  for (let at = 8; at < png.length;) {
    const length = png.readUInt32BE(at), type = png.toString('latin1', at + 4, at + 8), body = png.subarray(at + 8, at + 8 + length)
    if (type === 'IHDR') {
      width = body.readUInt32BE(0); height = body.readUInt32BE(4)
      expect([...body.subarray(8, 13)]).toEqual([8, 6, 0, 0, 0])
    }
    if (type === 'IDAT') data.push(body)
    at += 12 + length
  }
  const raw = inflateSync(Buffer.concat(data)), row = width * 4, pixels = new Uint8Array(row * height)
  for (let y = 0; y < height; y++) {
    const filter = raw[y * (row + 1)]!
    for (let x = 0; x < row; x++) {
      const left = x >= 4 ? pixels[y * row + x - 4]! : 0, up = y > 0 ? pixels[(y - 1) * row + x]! : 0
      const corner = x >= 4 && y > 0 ? pixels[(y - 1) * row + x - 4]! : 0
      const p = left + up - corner, pa = Math.abs(p - left), pb = Math.abs(p - up), pc = Math.abs(p - corner)
      const predict = [0, left, up, (left + up) >> 1, pa <= pb && pa <= pc ? left : pb <= pc ? up : corner][filter]!
      pixels[y * row + x] = (raw[y * (row + 1) + 1 + x]! + predict) & 255
    }
  }
  return { width, height, pixels }
}

describe('liquid glass map images', () => {
  const shapes: MapShape[] = [
    { width: 34, height: 34, radius: 17, bezel: 14, dpr: 2, dark: false },
    { width: 120, height: 36, radius: 10, bezel: 14, dpr: 2, dark: true },
    { width: 300, height: 560, radius: 22, bezel: 14, dpr: 2, dark: false },
    { width: 2, height: 2, radius: 0, bezel: 0, dpr: 1, dark: false },
  ]
  it('holds exactly the pixels Chromium wrote through a canvas', async () => {
    const browser = await chromium.launch()
    try {
      const page = await browser.newPage()
      for (const shape of shapes) {
        const m = buildMapPixels(shape)
        const canvas = await page.evaluate(maps => maps.map(([w, h, data]) => {
          const canvas = document.createElement('canvas')
          canvas.width = w; canvas.height = h
          const ctx = canvas.getContext('2d', { willReadFrequently: true })!
          const image = ctx.createImageData(w, h)
          image.data.set(data)
          ctx.putImageData(image, 0, 0)
          return canvas.toDataURL()
        }), [[shape.width, shape.height, [...m.disp]], [m.specWidth, m.specHeight, [...m.spec]]] as [number, number, number[]][])
        const ours = encodeMaps(shape)
        expect(decodePNG(ours.disp)).toEqual(decodePNG(canvas[0]!))
        expect(decodePNG(ours.spec)).toEqual(decodePNG(canvas[1]!))
      }
    } finally {
      await browser.close()
    }
  }, 60_000)
})
