import { readFileSync } from 'node:fs'
import { crc32 } from 'node:zlib'
import { PNG } from 'pngjs'

const allowed = new Set(['IHDR', 'IDAT', 'IEND'])
export function inspect(buf) {
  if (buf.readBigUInt64BE() !== 0x89504e470d0a1a0an) throw Error('Invalid PNG signature')
  const chunks = []
  let ancillaryBytes = 0
  for (let p = 8; p < buf.length;) {
    const n = buf.readUInt32BE(p)
    const end = p + 8 + n
    if (end + 4 > buf.length) throw Error('Truncated chunk')
    const type = buf.toString('latin1', p + 4, p + 8)
    if (!/^[A-Za-z]{2}[A-Z][A-Za-z]$/.test(type)) throw Error('Invalid chunk type')
    if (type === 'acTL') throw Error('Animated PNG unsupported')
    if (type === 'IHDR' && (p !== 8 || n !== 13)) throw Error('Invalid IHDR')
    if (type === 'IEND' && (n || end + 4 !== buf.length)) throw Error('Invalid IEND or trailing bytes')
    if (type === 'IDAT' && chunks.at(-1)?.type !== 'IDAT' && chunks.some(c => c.type === type))
      throw Error('Noncontiguous IDAT')
    const crcPassed = crc32(buf.subarray(p + 4, end)) === buf.readUInt32BE(end)
    chunks.push({ type, bytes: n + 12, crcPassed })
    if (/^[a-z]/.test(type)) ancillaryBytes += n + 12
    p = end + 4
  }
  const types = chunks.map(c => c.type)
  if (types[0] !== 'IHDR' || !types.includes('IDAT') || types.at(-1) !== 'IEND')
    throw Error('Missing required PNG chunks')
  return { types, chunks, ancillaryBytes, bytes: buf.length, crcPassed: chunks.every(c => c.crcPassed) }
}

// Independent window calculation, using double precision and reflected edges.
function ssim(a, b, w, h) {
  const weights = Array.from({ length: 11 }, (_, i) => Math.exp(-((i - 5) ** 2) / 4.5))
  const norm = weights.reduce((x,y) => x+y) ** 2
  function reflect(i, n) {
    if (n === 1) return 0
    const m = Math.abs(i) % (2*n-2)
    return m < n ? m : 2*n-2-m
  }
  let sum = 0
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    let u = 0, v = 0, product = 0, squares = 0
    for (let j = 0; j < 11; j++) {
      const row = reflect(y+j-5,h)*w
      for (let i = 0; i < 11; i++) {
        const p = row + reflect(x+i-5,w)
        const f = weights[i]*weights[j]/norm
        u += a[p]*f; v += b[p]*f
        product += a[p]*b[p]*f
        squares += (a[p]**2 + b[p]**2)*f
      }
    }
    sum += (2*u*v + 2.55**2) * (2*(product-u*v) + 7.65**2) /
      ((u*u + v*v + 2.55**2) * (squares-u*u-v*v + 7.65**2))
  }
  return Math.min(1, sum/(w*h))
}

function quality(a, b) {
  const { width, height } = a
  if (width !== b.width || height !== b.height) throw Error('Dimension mismatch')
  const luma = (d,i) => .299*d[i] + .587*d[i+1] + .114*d[i+2]
  const x = new Float64Array(width*height), y = new Float64Array(x.length)
  let error = 0, maxChannelDelta = 0, alphaChangedPixels = 0
  for (let i = 0; i < a.data.length; i += 4) {
    x[i/4] = luma(a.data,i); y[i/4] = luma(b.data,i)
    if (a.data[i+3] !== b.data[i+3]) alphaChangedPixels++
    for (let k = i; k < i+3; k++) {
      const delta = Math.abs(a.data[k]-b.data[k])
      error += delta**2
      maxChannelDelta = Math.max(maxChannelDelta, delta)
    }
  }
  const psnrDb = error ? 10*Math.log10(255**2 * 3*x.length/error) : null
  const lumaSsim = error ? ssim(x,y,width,height) : 1
  const guardPassed = (psnrDb ?? Infinity) >= 42.5 && lumaSsim >= .995 && maxChannelDelta <= 5
  return { width, height, psnrDb, lumaSsim, maxChannelDelta, alphaChangedPixels, guardPassed }
}

export function verify(before, after) {
  const input = inspect(before), output = inspect(after)
  const strictAllowListPassed = output.types.every(t => allowed.has(t))
  const result = { input, output, strictAllowListPassed, guardPassed: false, passed: false }
  if (!input.crcPassed || !output.crcPassed) return result
  const metrics = quality(PNG.sync.read(before), PNG.sync.read(after))
  return { ...result, ...metrics, passed: strictAllowListPassed && metrics.guardPassed }
}

if (import.meta.main) {
  try {
    if (process.argv.length !== 4) throw Error('Usage: node scripts/verify-png.mjs INPUT OUTPUT')
    const result = verify(readFileSync(process.argv[2]), readFileSync(process.argv[3]))
    console.log(JSON.stringify(result, null, 2))
    if (!result.passed) process.exitCode = 1
  } catch (e) {
    console.error(JSON.stringify({ passed: false, strictAllowListPassed: false, error: e.message }))
    process.exitCode = 1
  }
}
