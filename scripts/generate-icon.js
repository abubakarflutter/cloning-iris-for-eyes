/**
 * Generates assets/icon.ico with embedded PNG images at 16, 32, 48, and 256 px.
 * Uses only Node.js built-ins — no external dependencies.
 * The icon is an orange circle (brand color: #ff6b35) with a white eye symbol.
 */

'use strict'

const fs   = require('fs')
const path = require('path')
const zlib = require('zlib')

// ── CRC32 + PNG builder ───────────────────────────────────────────────────────

function buildPNG (size) {
  const table = new Uint32Array(256)
  for (let n = 0; n < 256; n++) {
    let c = n
    for (let k = 0; k < 8; k++) c = (c & 1) ? 0xEDB88320 ^ (c >>> 1) : c >>> 1
    table[n] = c
  }
  function crc32 (buf) {
    let crc = 0xFFFFFFFF
    for (const b of buf) crc = table[(crc ^ b) & 0xFF] ^ (crc >>> 8)
    return (crc ^ 0xFFFFFFFF) >>> 0
  }
  function chunk (type, data) {
    const t = Buffer.from(type, 'ascii')
    const l = Buffer.alloc(4); l.writeUInt32BE(data.length, 0)
    const c = Buffer.alloc(4); c.writeUInt32BE(crc32(Buffer.concat([t, data])), 0)
    return Buffer.concat([l, t, data, c])
  }

  const ihdr = Buffer.alloc(13)
  ihdr.writeUInt32BE(size, 0)
  ihdr.writeUInt32BE(size, 4)
  ihdr[8] = 8; ihdr[9] = 6  // 8-bit RGBA

  // Draw: orange circle bg + small white eye oval in the centre
  const cx = size / 2, cy = size / 2
  const outerR = size / 2 - 1
  const eyeRx  = size * 0.30, eyeRy = size * 0.18  // outer eye oval
  const pupilR = size * 0.10                         // pupil

  const raw = Buffer.alloc(size * (1 + size * 4))
  for (let y = 0; y < size; y++) {
    raw[y * (1 + size * 4)] = 0  // PNG filter = None
    for (let x = 0; x < size; x++) {
      const p   = y * (1 + size * 4) + 1 + x * 4
      const dx  = x - cx, dy = y - cy

      const inCircle = (dx * dx + dy * dy) <= outerR * outerR
      const inEye    = ((dx * dx) / (eyeRx * eyeRx) + (dy * dy) / (eyeRy * eyeRy)) <= 1
      const inPupil  = (dx * dx + dy * dy) <= pupilR * pupilR

      if (!inCircle) {
        raw[p] = 0; raw[p+1] = 0; raw[p+2] = 0; raw[p+3] = 0  // transparent
      } else if (inPupil) {
        raw[p] = 60; raw[p+1] = 30; raw[p+2] = 10; raw[p+3] = 255  // dark pupil
      } else if (inEye) {
        raw[p] = 255; raw[p+1] = 255; raw[p+2] = 255; raw[p+3] = 255  // white sclera
      } else {
        raw[p] = 255; raw[p+1] = 107; raw[p+2] = 53; raw[p+3] = 255  // orange #ff6b35
      }
    }
  }

  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk('IHDR', ihdr),
    chunk('IDAT', zlib.deflateSync(raw)),
    chunk('IEND', Buffer.alloc(0))
  ])
}

// ── ICO builder ───────────────────────────────────────────────────────────────
// Uses PNG-compressed ICO (supported on Windows Vista+)

function buildICO (sizes) {
  const pngs    = sizes.map(s => ({ size: s, data: buildPNG(s) }))
  const count   = pngs.length
  const dirSize = 6 + count * 16

  let offset = dirSize
  const entries = pngs.map(({ size, data }) => {
    const e = { size, data, offset }
    offset += data.length
    return e
  })

  const header = Buffer.alloc(6)
  header.writeUInt16LE(0, 0)     // reserved
  header.writeUInt16LE(1, 2)     // ICO type
  header.writeUInt16LE(count, 4)

  const dirEntries = entries.map(({ size, data, offset }) => {
    const e = Buffer.alloc(16)
    e[0] = size >= 256 ? 0 : size  // width  (0 encodes 256)
    e[1] = size >= 256 ? 0 : size  // height (0 encodes 256)
    e[2] = 0                       // color count (0 = no palette)
    e[3] = 0                       // reserved
    e.writeUInt16LE(1, 4)          // color planes
    e.writeUInt16LE(32, 6)         // bits per pixel
    e.writeUInt32LE(data.length, 8)
    e.writeUInt32LE(offset, 12)
    return e
  })

  return Buffer.concat([header, ...dirEntries, ...entries.map(e => e.data)])
}

// ── Main ──────────────────────────────────────────────────────────────────────

const assetsDir = path.join(__dirname, '..', 'assets')
fs.mkdirSync(assetsDir, { recursive: true })

const icoPath = path.join(assetsDir, 'icon.ico')
const ico     = buildICO([16, 32, 48, 256])
fs.writeFileSync(icoPath, ico)

console.log(`✓ Icon generated: ${icoPath} (${ico.length} bytes, sizes: 16/32/48/256 px)`)
