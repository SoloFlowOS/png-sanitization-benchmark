import { crc32, deflateSync } from 'node:zlib'

export function u32(n) {
  const b = Buffer.alloc(4)
  b.writeUInt32BE(n)
  return b
}

export function chunk(type, payload = Buffer.alloc(0)) {
  const body = Buffer.concat([Buffer.from(type), payload])
  return Buffer.concat([u32(payload.length), body, u32(crc32(body))])
}

export function encode({ width, height, data }, alpha, extra = []) {
  const header = Buffer.concat([u32(width), u32(height), Buffer.from([8, alpha ? 6 : 2, 0, 0, 0])])
  const channels = alpha ? 4 : 3
  const rows = Buffer.alloc((width * channels + 1) * height)
  let offset = 0
  for (let y = 0; y < height; y++) {
    offset++ // filter None
    for (let x = 0; x < width; x++)
      for (let k = 0; k < channels; k++) rows[offset++] = data[(y * width + x) * 4 + k]
  }
  return Buffer.concat([Buffer.from('89504e470d0a1a0a', 'hex'), chunk('IHDR', header),
    ...extra, chunk('IDAT', deflateSync(rows)), chunk('IEND')])
}
