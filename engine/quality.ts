import { luma, mirror, type RGB } from './block.ts'

const kernel = Float64Array.from({ length: 11 }, (_, i) => Math.exp(-((i - 5) ** 2) / (2 * 1.5 ** 2)))
const sum = kernel.reduce((a, b) => a + b, 0)
for (let i = 0; i < 11; i++) kernel[i] /= sum

export function computeQuality(refRgb: RGB, outRgb: RGB, width: number, height: number) {
  if (refRgb.length !== width * height * 3 || outRgb.length !== refRgb.length || !refRgb.length)
    throw new Error('Invalid RGB dimensions')
  let squared = 0,
    maxChannelDelta = 0
  for (let i = 0; i < refRgb.length; i++) {
    const delta = Math.abs(refRgb[i] - outRgb[i])
    squared += delta * delta
    maxChannelDelta = Math.max(maxChannelDelta, delta)
  }
  if (!squared) return { psnrDb: null, ssim: 1, maxChannelDelta }
  // Separable 11×11 Gaussian. Keep only the last eleven horizontal rows
  // of E[X], E[Y], E[XY], E[X²+Y²] to avoid full-image double buffers.
  const row = new Float64Array(width * 4),
    ring = new Float64Array(row.length * 11)
  const pos = new Int32Array(11)
  let similarity = 0
  for (let y = -5; y < height + 5; y++) {
    const src = mirror(y, height) * width
    for (let x = 0; x < width; x++) {
      const a = luma(refRgb, 3 * (src + x)),
        b = luma(outRgb, 3 * (src + x))
      row[4 * x] = a
      row[4 * x + 1] = b
      row[4 * x + 2] = a * b
      row[4 * x + 3] = a * a + b * b
    }
    const start = ((y + 5) % 11) * row.length
    for (let x = 0; x < width; x++) {
      let a = 0,
        b = 0,
        ab = 0,
        sq = 0
      for (let k = 0; k < 11; k++) {
        const i = 4 * mirror(x + k - 5, width),
          f = kernel[k]
        a += f * row[i]
        b += f * row[i + 1]
        ab += f * row[i + 2]
        sq += f * row[i + 3]
      }
      const j = start + 4 * x
      ring[j] = a
      ring[j + 1] = b
      ring[j + 2] = ab
      ring[j + 3] = sq
    }
    if (y < 5) continue
    for (let k = 0; k < 11; k++) pos[k] = ((y - 5 + k) % 11) * row.length
    for (let x = 0; x < width; x++) {
      let a = 0,
        b = 0,
        ab = 0,
        sq = 0
      for (let k = 0; k < 11; k++) {
        const i = pos[k] + 4 * x,
          f = kernel[k]
        a += f * ring[i]
        b += f * ring[i + 1]
        ab += f * ring[i + 2]
        sq += f * ring[i + 3]
      }
      const light = (2 * a * b + 2.55 ** 2) / (a * a + b * b + 2.55 ** 2)
      similarity += (light * (2 * (ab - a * b) + 7.65 ** 2)) / (sq - a * a - b * b + 7.65 ** 2)
    }
  }
  return {
    psnrDb: 10 * Math.log10((255 ** 2 * refRgb.length) / squared),
    ssim: Math.min(1, similarity / (width * height)),
    maxChannelDelta,
  }
}
