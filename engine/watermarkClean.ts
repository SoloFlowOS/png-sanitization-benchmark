import { blockPattern, cellDelta, clamp, hasCellBias } from './block.ts'
import { estimateChange } from './estimate.ts'
import { computeQuality } from './quality.ts'

export { blockPattern, cellDelta, hasCellBias } from './block.ts'
export { estimateChange, reduceBlockBias, reduceSpeckles } from './estimate.ts'
export { computeQuality } from './quality.ts'

export type Progress = (pct: number, stage: string) => void

export function toRgb(rgba: Uint8ClampedArray) {
  const rgb = new Uint8Array((rgba.length / 4) * 3)
  for (let i = 0, j = 0; i < rgba.length; i += 4, j += 3) {
    rgb[j] = rgba[i]
    rgb[j + 1] = rgba[i + 1]
    rgb[j + 2] = rgba[i + 2]
  }
  return rgb
}

function randomSequence(seed: number) {
  // Independent seed per image. Replaying the sequence for each quality
  // attempt makes the dither coverage shrink as strength decreases.
  return () => {
    seed = (seed + 0x6d2b79f5) | 0
    let t = Math.imul(seed ^ (seed >>> 15), seed | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

// Bits 0..2 protect constant channels, bit 3 marks neutral 3×3 neighborhoods.
// Two separable passes implement the erode/dilate tests over clipped borders.
function protection(rgb: Uint8Array, rgba: Uint8ClampedArray, w: number, h: number, hasAlpha: boolean) {
  const mask = new Uint8Array(w * h),
    horizontal = new Uint8Array(w * h)
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      const p = y * w + x,
        i = p * 3
      let bits = 15
      for (let k = Math.max(-5, -x); k <= Math.min(5, w - x - 1); k++) {
        const j = (p + k) * 3
        if (rgb[i] !== rgb[j]) bits &= ~1
        if (rgb[i + 1] !== rgb[j + 1]) bits &= ~2
        if (rgb[i + 2] !== rgb[j + 2]) bits &= ~4
        if (Math.abs(k) <= 1 && (rgb[j] !== rgb[j + 1] || rgb[j] !== rgb[j + 2])) bits &= ~8
        if (hasAlpha && rgba[(p + k) * 4 + 3] === 0) bits |= 16
      }
      horizontal[p] = bits
    }
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      const p = y * w + x,
        i = p * 3
      let bits = 15
      for (let k = Math.max(-5, -y); k <= Math.min(5, h - y - 1); k++) {
        const q = p + k * w,
          j = q * 3
        if (horizontal[q] & 16) {
          bits = 7
          break
        }
        bits &= horizontal[q] | (Math.abs(k) > 1 ? 8 : 0)
        if (rgb[i] !== rgb[j]) bits &= ~1
        if (rgb[i + 1] !== rgb[j + 1]) bits &= ~2
        if (rgb[i + 2] !== rgb[j + 2]) bits &= ~4
      }
      mask[p] = bits
    }
  return mask
}

function tileEstimate(rgb: Uint8Array, w: number, h: number) {
  const result = new Float32Array(rgb.length)
  for (let top = 0; top < h; top += 512)
    for (let left = 0; left < w; left += 768) {
      const x = Math.max(0, left - 24),
        y = Math.max(0, top - 24)
      const right = Math.min(w, left + 768),
        bottom = Math.min(h, top + 512)
      const tw = Math.min(w, right + 24) - x,
        th = Math.min(h, bottom + 24) - y
      const tile = new Uint8Array(tw * th * 3)
      for (let j = 0; j < th; j++) {
        const src = ((y + j) * w + x) * 3
        tile.set(rgb.subarray(src, src + 3 * tw), j * tw * 3)
      }
      const delta = estimateChange(tile, tw, th)
      for (let j = top; j < bottom; j++) {
        const src = ((j - y) * tw + left - x) * 3
        result.set(delta.subarray(src, src + 3 * (right - left)), (j * w + left) * 3)
      }
    }
  return result
}

function roundEven(value: number) {
  const floor = Math.floor(value)
  return value - floor === 0.5 ? floor + (floor & 1) : Math.round(value)
}

function changeTile(
  rgb: Uint8Array,
  out: Uint8Array,
  delta: Float32Array,
  mask: Uint8Array,
  w: number,
  h: number,
  left: number,
  top: number,
  strength: number,
  dither: number,
  rng: () => number,
) {
  const shift = new Int8Array(3)
  for (let y = top; y < Math.min(h, top + 512); y++)
    for (let x = left; x < Math.min(w, left + 768); x++) {
      const p = y * w + x,
        i = p * 3,
        bits = mask[p]
      if ((bits & 7) === 7) continue
      for (let c = 0; c < 3; c++) {
        const v = rgb[i + c],
          target = v + strength * delta[i + c]
        const parity = rng() < 0.5 ? 0 : 1
        const tie = (rng() - 0.5) * 0.015
        const resampled = clamp(roundEven((target - parity) * 0.5 + tie), 0, 127) * 2 + parity
        const sampled = rng() < strength * dither ? resampled : roundEven(target)
        // The web edition caps every channel at five, including blue.
        shift[c] = clamp(sampled - v, -5, 5)
      }
      if (bits & 8) shift[1] = shift[2] = shift[0]
      for (let c = 0; c < 3; c++)
        shift[c] = bits & (1 << c) ? 0 : clamp(shift[c], -rgb[i + c], 255 - rgb[i + c])
      if (Math.abs(0.299 * shift[0] + 0.587 * shift[1] + 0.114 * shift[2]) > 2) continue
      for (let c = 0; c < 3; c++) out[i + c] += shift[c]
    }
}

export function runGeneralClean(
  rgba: Uint8ClampedArray,
  width: number,
  height: number,
  hasAlpha: boolean,
  onProgress?: Progress,
) {
  if (rgba.length !== width * height * 4 || !rgba.length) throw new Error('Invalid RGBA dimensions')
  const rgb = toRgb(rgba)
  const large = Math.min(width, height) >= 64 && width * height >= 256 ** 2
  const cell = large && hasCellBias(rgb, width, height)
  const block = large && !cell && blockPattern(rgb, width, height)
  const [methodZh, methodEn] = cell
    ? ['联合色差微调', 'Joint chroma correction']
    : block
      ? ['分块色差微调', 'Block chroma correction']
      : ['常规微调', 'Local chroma correction']
  onProgress?.(10, 'estimate')
  const delta = cell ? cellDelta(rgb, width, height) : tileEstimate(rgb, width, height)
  const mask = protection(rgb, rgba, width, height, hasAlpha)
  const seed = 0x504e4701 // Fixed for replay
  const plans = cell
    ? [
        [1, 1],
        [1, 0.15],
        [0.96, 0.15],
        [0.86, 0.15],
        [0.7, 0.15],
        [0.45, 0.15],
      ]
    : [
        [1, 1],
        [0.75, 1],
        [0.45, 1],
      ]
  const out = new Uint8Array(rgb.length)
  const afterRgba = rgba.slice()
  let quality = { psnrDb: null as number | null, ssim: 1, maxChannelDelta: 0 }
  let fallbackToOriginal = true,
    reduced = false
  for (let attempt = 0; attempt < plans.length; attempt++) {
    const [strength, dither] = plans[attempt]
    const rng = randomSequence(seed)
    out.set(rgb)
    onProgress?.(50 + Math.floor((25 * attempt) / plans.length), 'quality')
    for (let y = 0; y < height; y += 512)
      for (let x = 0; x < width; x += 768)
        changeTile(rgb, out, delta, mask, width, height, x, y, strength, dither, rng)
    const q = computeQuality(rgb, out, width, height)
    if ((q.psnrDb ?? Infinity) < 42.5 || q.ssim < 0.995) continue
    quality = q
    fallbackToOriginal = false
    reduced = attempt > 0
    for (let i = 0, j = 0; i < out.length; i += 3, j += 4) {
      afterRgba[j] = out[i]
      afterRgba[j + 1] = out[i + 1]
      afterRgba[j + 2] = out[i + 2]
    }
    break
  }
  return { afterRgba, methodEn, fallbackToOriginal, reduced }
}
