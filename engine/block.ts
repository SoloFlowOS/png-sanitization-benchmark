export type RGB = Uint8Array | Uint8ClampedArray
export const clamp = (n: number, low: number, high: number) => Math.min(high, Math.max(low, n))
const r = Math.fround(0.299),
  g = Math.fround(0.587),
  b = Math.fround(0.114)
export const luma = (p: RGB, i: number) =>
  Math.fround(Math.fround(r * p[i] + Math.fround(g * p[i + 1])) + b * p[i + 2])

// BORDER_REFLECT_101, including one-pixel and very narrow images.
export function mirror(i: number, n: number) {
  if (n < 2) return 0
  while (i < 0 || i >= n) i = i < 0 ? -i : 2 * n - i - 2
  return i
}

export function median(a: Float32Array) {
  a.sort()
  const mid = a.length >> 1
  return (a[mid - 1] + a[mid]) * 0.5
}

// Power iteration on AᵀA. A contains non-negative Haar sums, so an all-ones
// initial vector cannot be orthogonal to the leading eigenspace.
function peak(a: Float32Array, x: Float64Array, y: Float64Array) {
  x.fill(0.5)
  let prev = 0
  for (let iter = 0; iter < 40; iter++) {
    let norm = 0
    for (let i = 0; i < 4; i++) {
      const j = i * 4
      y[i] = a[j] * x[0] + a[j + 1] * x[1] + a[j + 2] * x[2] + a[j + 3] * x[3]
      norm += y[i] ** 2
    }
    if (Math.abs(norm - prev) <= 1e-12 * norm) return 0.5 * Math.sqrt(norm)
    prev = norm
    let scale = 0
    for (let i = 0; i < 4; i++) {
      x[i] = a[i] * y[0] + a[4 + i] * y[1] + a[8 + i] * y[2] + a[12 + i] * y[3]
      scale += x[i] ** 2
    }
    scale = 1 / Math.sqrt(scale)
    for (let i = 0; i < 4; i++) x[i] *= scale
  }
  return 0.5 * Math.sqrt(prev)
}

export function hasCellBias(rgb: RGB, w: number, h: number) {
  const top = Math.max(0, Math.floor((h - 512) / 16) * 8)
  const left = Math.max(0, Math.floor((w - 512) / 16) * 8)
  const rows = Math.min(64, h >> 3),
    cols = Math.min(64, w >> 3)
  const n = rows * cols
  if (n < 128) return false
  const a = new Float32Array(16),
    x = new Float64Array(4),
    y = new Float64Array(4)
  let sin = 0,
    cos = 0,
    twice = 0
  for (let by = 0; by < rows; by++)
    for (let bx = 0; bx < cols; bx++) {
      a.fill(0)
      for (let j = 0; j < 8; j++)
        for (let k = 0; k < 8; k++) {
          const i = ((top + by * 8 + j) * w + left + bx * 8 + k) * 3
          // OpenCV's 8-bit RGB → YUV path uses fixed-point coefficients.
          const lum = (4899 * rgb[i] + 9617 * rgb[i + 1] + 1868 * rgb[i + 2] + 8192) >> 14
          a[(j >> 1) * 4 + (k >> 1)] += 128 + (((rgb[i + 2] - lum) * 8061 + 8192) >> 14)
        }
      const angle = (peak(a, x, y) * Math.PI) / 18
      sin += Math.sin(angle)
      cos += Math.cos(angle)
      twice += Math.sin(2 * angle)
    }
  return twice / n > 0.35 && Math.hypot(sin, cos) / n < 0.6
}

function joint(inv: Float32Array, w: number, h: number) {
  const cols = w / 8,
    rows = h / 8,
    n = cols * rows
  const weight = new Float32Array(n).fill(0.35),
    g = new Float32Array(8)
  const offset = new Float32Array(2 * n),
    confidence = new Float32Array(2 * n)
  for (let i = 0; i < n; i++) {
    const start = Math.floor(i / cols) * 8 * w + (i % cols) * 8
    for (let axis = 0; axis < 2; axis++) {
      const next = i + (axis ? 1 : cols),
        k = 2 * i + axis
      if (next >= n || (axis && next % cols === 0)) continue
      const step = axis ? 1 : w
      for (let j = 0; j < 8; j++) {
        const at = start + 8 * step + j * (axis ? w : 1)
        g[j] = inv[at] - inv[at - step]
      }
      const shift = median(g)
      for (let j = 0; j < 8; j++) g[j] = Math.abs(g[j] - shift)
      const mad = median(g)
      offset[k] = clamp(shift, -9, 9)
      confidence[k] = 1 / (1 + (shift / 9) ** 4 + (mad / 4) ** 2)
      weight[i] += confidence[k]
      weight[next] += confidence[k]
    }
  }
  let bias = new Float32Array(n),
    total = new Float32Array(n)
  for (let round = 0; round < 6; round++) {
    total.fill(0)
    for (let k = 0; k < 2 * n; k++) {
      if (!confidence[k]) continue
      const i = k >> 1,
        next = i + (k & 1 ? 1 : cols)
      total[i] += confidence[k] * (bias[next] + offset[k])
      total[next] += confidence[k] * (bias[i] - offset[k])
    }
    for (let i = 0; i < n; i++) total[i] /= weight[i]
    const old = bias
    bias = total
    total = old
  }
  return { bias, weight }
}

export function cellDelta(rgb: RGB, width: number, height: number) {
  const w = width & ~7,
    h = height & ~7,
    result = new Float32Array(rgb.length)
  if (!w || !h) return result
  const cols = w / 8,
    rows = h / 8,
    n = cols * rows
  const u = new Float32Array(w * h),
    inv = new Float32Array(w * h)
  const center = new Float64Array(64),
    sumSq = new Float64Array(64),
    chroma = new Float32Array(n)
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      const i = (y * width + x) * 3
      u[y * w + x] = rgb[i + 2] - luma(rgb, i)
    }
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      const i = y * w + x,
        phase = (y & 7) * 8 + (x & 7)
      const value = (inv[i] = (x ^ y) & 1 ? u[(y ^ 1) * w + (x ^ 1)] : u[i])
      center[phase] += value / n
      sumSq[phase] += (value * value) / n
      chroma[(y >> 3) * cols + (x >> 3)] += value / 64
    }
  let std = 0,
    peakMean = 0
  for (let i = 0; i < 64; i++) {
    std += Math.sqrt(Math.max(0, sumSq[i] - center[i] ** 2)) / 64
    peakMean = Math.max(peakMean, Math.abs(center[i]))
  }
  const flat = std < 3.1
  if (peakMean < 0.8) center.fill(0)
  const shift = new Float32Array(n)
  if (!flat) {
    const { bias, weight } = joint(inv, w, h)
    const mean = bias.reduce((s, b) => s + b, 0) / n
    const deviation = Math.sqrt(bias.reduce((s, b) => s + (b - mean) ** 2, 0) / n)
    const gain = clamp(3.04 / Math.max(0.5, deviation), 1.08, 1.36)
    for (let i = 0; i < n; i++) {
      let avg = 0,
        sq = 0
      for (let dy = -2; dy <= 2; dy++)
        for (let dx = -2; dx <= 2; dx++) {
          const val = chroma[mirror(Math.floor(i / cols) + dy, rows) * cols + mirror((i % cols) + dx, cols)]
          avg += val / 25
          sq += (val * val) / 25
        }
      const variance = Math.max(0, sq - avg ** 2)
      const gate = clamp(1.45 - weight[i] / 1.5, 0, 1) / (1 + (variance / 50) ** 2)
      shift[i] = (1 - gate) * clamp(bias[i] * gain + 0.5, -5, 5) + gate * clamp(avg - chroma[i] + 0.5, -5, 5)
    }
  }
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      const j = y * w + x,
        i = (y * width + x) * 3
      const db = flat
        ? clamp(center[(y & 7) * 8 + (x & 7)] - inv[j], -5, 5)
        : shift[(y >> 3) * cols + (x >> 3)] + 0.32 * clamp(inv[j] - u[j], -4, 4)
      result[i + 2] = clamp(db, -6, 6)
      result[i + 1] = result[i + 2] * (-0.114 / 0.587)
    }
  return result
}

export function blockPattern(rgb: RGB, w: number, h: number) {
  const top = Math.max(0, Math.floor((h - 768) / 16) * 8)
  const left = Math.max(0, Math.floor((w - 768) / 16) * 8)
  const rows = Math.min(768, h),
    cols = Math.min(768, w)
  if (Math.min(rows, cols) < 16) return false
  const diff = new Float64Array(8)
  for (let axis = 0; axis < 2; axis++) {
    const blocks = ((axis ? cols : rows) >> 3) - 1,
      span = axis ? rows : cols
    const step = axis ? 3 : w * 3
    for (let j = 0; j < blocks * 8; j++) {
      let sum = 0
      for (let k = 0; k < span; k++) {
        const i = ((top + (axis ? k : j + 7)) * w + left + (axis ? j + 7 : k)) * 3
        const dy = luma(rgb, i + step) - luma(rgb, i)
        sum +=
          Math.min(16, Math.abs(0.492 * (rgb[i + step + 2] - rgb[i + 2] - dy))) -
          Math.min(16, Math.abs(0.877 * (rgb[i + step] - rgb[i] - dy)))
      }
      diff[j & 7] += sum / (2 * span * blocks)
    }
  }
  const even = diff[2] + diff[4] + diff[6]
  return (diff[0] + even - diff[1] - diff[3] - diff[5] - diff[7]) / 4 > 0.3 || diff[0] - even / 3 > 0.4
}
