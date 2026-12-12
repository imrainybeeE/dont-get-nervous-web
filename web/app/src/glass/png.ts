// A PNG data URL written directly, uncompressed: a canvas's first putImageData and toDataURL cost Chromium a one-time
// setup that held up Home's first frame. A map is small, so leaving it uncompressed costs little.

const crcTable = Array.from({ length: 256 }, (_, n) => {
  let c = n
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1
  return c >>> 0
})

function crc32(bytes: Uint8Array, start: number, end: number): number {
  let c = 0xffffffff
  for (let i = start; i < end; i++) c = crcTable[(c ^ bytes[i]!) & 0xff]! ^ (c >>> 8)
  return (c ^ 0xffffffff) >>> 0
}

/** An 8-bit RGBA PNG of the pixels as given, unpremultiplied. */
export function pngDataURL(width: number, height: number, rgba: Uint8Array | Uint8ClampedArray): string {
  const row = width * 4 + 1
  const raw = row * height
  const blocks = Math.max(1, Math.ceil(raw / 65535))
  const zlib = 2 + raw + blocks * 5 + 4
  const out = new Uint8Array(8 + 25 + 12 + zlib + 12)
  const view = new DataView(out.buffer)
  out.set([137, 80, 78, 71, 13, 10, 26, 10])
  let at = 8
  const chunk = (type: string, length: number, write: () => void) => {
    view.setUint32(at, length)
    const start = at + 4
    for (let i = 0; i < 4; i++) out[start + i] = type.charCodeAt(i)
    at = start + 4
    write()
    view.setUint32(at, crc32(out, start, at))
    at += 4
  }
  chunk('IHDR', 13, () => {
    view.setUint32(at, width)
    view.setUint32(at + 4, height)
    out.set([8, 6, 0, 0, 0], at + 8) // 8-bit RGBA, no interlace
    at += 13
  })
  chunk('IDAT', zlib, () => {
    out[at++] = 0x78
    out[at++] = 0x01
    // The rows, each led by filter type 0, in stored deflate blocks of at most 65535 bytes.
    const rows = new Uint8Array(raw)
    for (let y = 0; y < height; y++) rows.set(rgba.subarray(y * width * 4, (y + 1) * width * 4), y * row + 1)
    for (let block = 0, written = 0; block < blocks; block++) {
      const length = Math.min(65535, raw - written)
      out[at++] = block === blocks - 1 ? 1 : 0
      view.setUint16(at, length, true)
      view.setUint16(at + 2, ~length & 0xffff, true)
      out.set(rows.subarray(written, written + length), at + 4)
      at += 4 + length
      written += length
    }
    let a = 1, b = 0
    for (let i = 0; i < raw;) {
      for (const end = Math.min(raw, i + 5552); i < end; i++) b += a += rows[i]!
      a %= 65521
      b %= 65521
    }
    view.setUint32(at, ((b << 16) | a) >>> 0)
    at += 4
  })
  chunk('IEND', 0, () => {})
  let binary = ''
  for (let i = 0; i < out.length; i += 0x8000) binary += String.fromCharCode(...out.subarray(i, i + 0x8000))
  return 'data:image/png;base64,' + btoa(binary)
}
