import { clamp, luma, median, mirror, type RGB } from './block.ts'

// Select only the middle order statistic. No allocations in the pixel loop.
function median25(values: Float32Array) {
  let lo = 0,
    hi = 24
  while (lo < hi) {
    const pivot = values[12]
    let i = lo,
      j = hi
    while (i <= j) {
      while (values[i] < pivot) i++
      while (values[j] > pivot) j--
      if (i <= j) {
        const tmp = values[i]
        values[i++] = values[j]
        values[j--] = tmp
      }
    }
    if (j >= 12) hi = j
    else if (i <= 12) lo = i
    else break
  }
  return values[12]
}

function medianResidual(p: Float32Array, w: number, h: number) {
  const result = new Float32Array(p.length),
    window = new Float32Array(25)
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      let k = 0
      for (let dy = -2; dy <= 2; dy++) {
        const row = clamp(y + dy, 0, h - 1) * w
        for (let dx = -2; dx <= 2; dx++) window[k++] = p[row + clamp(x + dx, 0, w - 1)]
      }
      result[y * w + x] = median25(window) - p[y * w + x]
    }
  return result
}

export function reduceBlockBias(plane: Float32Array, w: number, h: number) {
  const out = new Float32Array(plane.length),
    g = new Float32Array(32)
  const at = (x: number, y: number) => plane[clamp(y, 0, h - 1) * w + clamp(x, 0, w - 1)]
  for (let y = 0; y < h; y += 8)
    for (let x = 0; x < w; x += 8) {
      for (let k = 0; k < 8; k++) {
        g[k] = at(x + k, y - 1) - at(x + k, y)
        g[k + 8] = at(x + k, y + 8) - at(x + k, y + 7)
        g[k + 16] = at(x - 1, y + k) - at(x, y + k)
        g[k + 24] = at(x + 8, y + k) - at(x + 7, y + k)
      }
      const shift = median(g)
      for (let i = 0; i < 32; i++) g[i] = Math.abs(g[i] - shift)
      const spread = median(g)
      const amount = clamp(shift, -4, 4) / ((1 + (spread / 6) ** 4) * (1 + (shift / 6.2) ** 6))
      for (let j = y; j < Math.min(h, y + 8); j++) out.fill(amount, j * w + x, j * w + Math.min(w, x + 8))
    }
  return out
}

export function reduceSpeckles(plane: Float32Array, w: number, h: number) {
  const sw = Math.ceil(w / 8) * 4,
    sh = Math.ceil(h / 8) * 4
  const small = new Float32Array(sw * sh),
    out = new Float32Array(plane.length)
  for (let y = 0; y < sh; y++)
    for (let x = 0; x < sw; x++) {
      const a = Math.min(w - 1, 2 * x),
        b = Math.min(w - 1, a + 1)
      const u = Math.min(h - 1, 2 * y) * w,
        v = Math.min(h - 1, 2 * y + 1) * w
      small[y * sw + x] = (plane[u + a] + plane[u + b] + plane[v + a] + plane[v + b]) / 4
    }
  const err = medianResidual(small, sw, sh)
  for (let y = 0; y < sh; y += 4)
    for (let x = 0; x < sw; x += 4) {
      let min = Infinity,
        max = -Infinity
      for (let j = y; j < y + 4; j++)
        for (let i = x; i < x + 4; i++) {
          const value = small[j * sw + i]
          min = Math.min(min, value)
          max = Math.max(max, value)
        }
      for (let j = y; j < y + 4; j++)
        for (let i = x; i < x + 4; i++) {
          const k = j * sw + i,
            e = err[k]
          const peak = (small[k] === max && e < 0) || (small[k] === min && e > 0)
          err[k] = (e * (peak ? 1 : 0.12)) / (1 + (e / 29) ** 8)
        }
    }
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) out[y * w + x] = err[(y >> 1) * sw + (x >> 1)]
  return out
}

export function estimateChange(rgb: RGB, w: number, h: number) {
  const gray = new Float32Array(w * h),
    change = new Float32Array(rgb.length)
  for (let i = 0; i < gray.length; i++) gray[i] = luma(rgb, i * 3)
  for (const channel of [2, 0]) {
    const color = new Float32Array(gray.length)
    for (let i = 0; i < gray.length; i++) color[i] = rgb[i * 3 + channel] - gray[i]
    const impulse = channel === 2 ? reduceSpeckles(color, w, h) : null
    if (impulse) for (let i = 0; i < color.length; i++) color[i] += impulse[i]
    const bias = reduceBlockBias(color, w, h)
    const weight = channel === 2 ? 0.9 : 0.23,
      limit = channel === 2 ? 11.75 : 4
    for (let i = 0; i < color.length; i++) color[i] += bias[i] *= weight
    const err = medianResidual(color, w, h)
    for (let i = 0; i < color.length; i++) {
      const near = (0.28 * err[i]) / (1 + (err[i] / 5) ** 2)
      change[i * 3 + channel] = clamp((impulse?.[i] ?? 0) + bias[i] + near, -limit, limit)
    }
  }
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      let blur = 0
      for (let j = -1; j <= 1; j++) {
        const row = mirror(y + j, h) * w
        blur +=
          (j ? 1 : 2) * (gray[row + mirror(x - 1, w)] + 2 * gray[row + x] + gray[row + mirror(x + 1, w)])
      }
      const p = y * w + x,
        i = 3 * p
      const detail = blur / 16 - gray[p],
        dy = (0.3 * detail) / (1 + (detail / 5) ** 2)
      change[i + 1] = -(0.114 * change[i + 2] + 0.299 * change[i]) / 0.587 + dy
      change[i] += dy
      change[i + 2] += dy
    }
  return change
}
