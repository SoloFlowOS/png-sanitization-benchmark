import { deflateSync } from 'node:zlib'
import { mkdirSync, writeFileSync } from 'node:fs'
import { chunk, encode, u32 } from './encode.mjs'

const bytes = Buffer.from
const join = Buffer.concat
const text = (k, v) => chunk('tEXt', bytes(k + '\0' + JSON.stringify(v)))
const international = (k, v) => chunk('iTXt', bytes(k + '\0'.repeat(5) + v))
const prompt = {
  1: { class_type: 'EmptyLatentImage', inputs: { width: 256, height: 256, batch_size: 1 } },
  2: { class_type: 'LatentUpscaleBy', inputs: { samples: ['1', 0], upscale_method: 'nearest-exact', scale_by: 2 } }
}
const workflow = {
  last_node_id: 2, last_link_id: 1, version: 0.4,
  nodes: Object.values(prompt).map(({ class_type }, i) => ({
    id: i + 1, type: class_type, pos: [320 * i, 0], size: [280, 150], flags: {}, order: i, mode: 0,
    inputs: i ? [{ name: 'samples', type: 'LATENT', link: 1 }] : [],
    outputs: [{ name: 'LATENT', type: 'LATENT', links: i ? [] : [1] }],
    properties: {}, widgets_values: i ? ['nearest-exact', 2] : [256, 256, 1]
  })),
  links: [[1, 1, 0, 2, 0, 'LATENT']], groups: [], config: {}, extra: {}
}

// Big-endian TIFF. IFD0 points to a synthetic camera model and a GPS IFD.
function exif() {
  const t = Buffer.alloc(152)
  t.write('MM'); t.writeUInt16BE(42, 2); t.writeUInt32BE(8, 4)
  const entry = (p, tag, type, n, value) => {
    t.writeUInt16BE(tag, p); t.writeUInt16BE(type, p + 2)
    t.writeUInt32BE(n, p + 4); t.writeUInt32BE(value, p + 8)
  }
  t.writeUInt16BE(2, 8)
  entry(10, 0x110, 2, 12, 38)
  entry(22, 0x8825, 4, 1, 50)
  t.write('Synthetic01', 38)
  t.writeUInt16BE(4, 50)
  entry(52, 1, 2, 2, 0x4e000000)
  entry(64, 2, 5, 3, 104)
  entry(76, 3, 2, 2, 0x45000000)
  entry(88, 4, 5, 3, 128)
  for (let i = 108; i < 152; i += 8) t.writeUInt32BE(1, i)
  return t
}

// Synthetic RGB matrix / gamma profile with a D50 connection space.
function profile() {
  const xyz = (...values) => join([bytes('XYZ '), u32(0), ...values.map(v => u32(Math.round(v * 65536)))])
  const curve = join([bytes('curv'), u32(0), u32(1), bytes([2, 51])])
  const tags = {
    desc: join([bytes('desc'), u32(0), u32(10), bytes('Synthetic\0'), Buffer.alloc(78)]),
    cprt: bytes('text\0\0\0\0MIT\0'), wtpt: xyz(.9642, 1, .8249),
    rXYZ: xyz(.4361,.2225,.0139), gXYZ: xyz(.3851,.7169,.0971), bXYZ: xyz(.143,.0606,.7139),
    rTRC: curve, gTRC: curve, bTRC: curve
  }
  const count = Object.keys(tags).length
  const h = Buffer.alloc(132 + 12 * count)
  h.writeUInt32BE(0x02100000, 8); h.write('mntrRGB XYZ ', 12)
  ;[2025,1,1,0,0,0].forEach((v,i) => h.writeUInt16BE(v,24+i*2))
  h.write('acsp', 36); tags.wtpt.copy(h,68,8); h.writeUInt32BE(count,128)
  let size = h.length
  const parts = [h]
  Object.entries(tags).forEach(([key, value], i) => {
    const p = 132 + i * 12
    h.write(key,p); h.writeUInt32BE(size,p+4); h.writeUInt32BE(value.length,p+8)
    const pad = Buffer.alloc((4 - value.length % 4) % 4)
    parts.push(value, pad); size += value.length + pad.length
  })
  h.writeUInt32BE(size)
  return join(parts)
}

export function fixtures() {
  const metadata = {
    '01-comfyui-workflow.png': [text('prompt', prompt), text('workflow', workflow),
      chunk('pHYs', join([u32(3780), u32(3780), bytes([1])])),
      chunk('tIME', bytes([7,233,1,1,0,0,0])), international('Description', 'Synthetic workflow')],
    '02-c2pa-exif-icc.png': [chunk('iCCP', join([bytes('Synthetic\0\0'), deflateSync(profile())])),
      chunk('caBX', join([u32(26), bytes('jumb'), u32(18), bytes('jumdc2pa\0\0')])),
      chunk('eXIf', exif()), international('XML:com.adobe.xmp',
        '<x:xmpmeta xmlns:x="adobe:ns:meta/"><rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#"><rdf:Description rdf:about=""/></rdf:RDF></x:xmpmeta>')],
    '03-lsb-chroma-classic.png': [text('Pattern', 'blue parity and 8x8 opposing chroma shifts')],
    '04-alpha-transparent.png': [text('prompt', 'Synthetic translucent gradient')]
  }
  return Object.entries(metadata).map(([name, extra], index) => {
    const data = Buffer.alloc(256 * 256 * 4)
    for (let y = 0; y < 256; y++) for (let x = 0; x < 256; x++) {
      const bias = index === 2 ? ((x ^ y) & 8 ? 3 : -3) : 0
      const blue = 32 + ((x + y) >> 2) - bias
      const parity = ((x >> 2) ^ y) & 1
      data.set([24 + (x * 3 >> 2) + bias, 32 + (y * 3 >> 2),
        index === 2 ? (blue & 254) | parity : blue, index === 3 ? x : 255], (256*y+x)*4)
    }
    return [name, encode({ width: 256, height: 256, data }, index === 3, extra)]
  })
}

if (import.meta.main) {
  mkdirSync('fixtures', { recursive: true })
  for (const [name, data] of fixtures()) writeFileSync('fixtures/' + name, data)
}
