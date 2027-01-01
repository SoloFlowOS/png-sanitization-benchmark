# PNG sanitization benchmark

Can a PNG export shed embedded workflow data, location tags and profiles while preserving decoded samples? This local benchmark measures **chunk removal, RGB fidelity and alpha changes** on deterministic fixtures. It is intended for developers and SME teams evaluating an image export policy.

Use `pure-rgba` for exact RGBA copying. Choose `rgb-only` only when discarding transparency is intentional. It exposes the stored RGB behind transparent pixels without compositing. Choose `general` to exercise bounded pixel adjustments. Review the alpha column even when RGB fidelity is perfect.

## Reproduce

Use Node.js 22.18+ on the 22.x line or Node.js 24.2+ with native TypeScript support. The checked-in run used Node.js 24.16.0.

```sh
npm install && npm run benchmark && npm test
```

The run regenerates `fixtures/`, writes local PNGs under `outputs/<mode>/`, and refreshes this table, the [report](benchmarks/REPORT.md) and [machine-readable results](benchmarks/results.json). No upload or API key is needed. Use the same Node build for byte comparisons since bundled compression libraries can change compressed sizes. The tests compare generated files and metrics to the current reports.

## Measured results

Removed B counts the complete ancillary chunks, including their length, type and CRC fields. Recompression and channel count can change total size independently. ∞ (`null` in JSON) means zero RGB error. Decisions use unrounded values.

<!-- results -->
| Fixture | Mode | Input chunks | Removed B | Output chunks | CRC in/out | Allowlist | PSNR dB | Luma SSIM | Max Δ /255 | Changed α pixels | Guard |
|---|---|---|---:|---|---|---|---:|---:|---:|---:|---|
| 01-comfyui-workflow.png | pure-rgba | IHDR tEXt tEXt pHYs tIME iTXt IDAT IEND | 922 | IHDR IDAT IEND | pass/pass | pass | ∞ | 1.0000000 | 0 | 0 | pass |
| 01-comfyui-workflow.png | rgb-only | IHDR tEXt tEXt pHYs tIME iTXt IDAT IEND | 922 | IHDR IDAT IEND | pass/pass | pass | ∞ | 1.0000000 | 0 | 0 | pass |
| 01-comfyui-workflow.png | general | IHDR tEXt tEXt pHYs tIME iTXt IDAT IEND | 922 | IHDR IDAT IEND | pass/pass | pass | 51.142 | 0.9966425 | 1 | 0 | pass |
| 02-c2pa-exif-icc.png | pure-rgba | IHDR iCCP caBX eXIf iTXt IDAT IEND | 630 | IHDR IDAT IEND | pass/pass | pass | ∞ | 1.0000000 | 0 | 0 | pass |
| 02-c2pa-exif-icc.png | rgb-only | IHDR iCCP caBX eXIf iTXt IDAT IEND | 630 | IHDR IDAT IEND | pass/pass | pass | ∞ | 1.0000000 | 0 | 0 | pass |
| 02-c2pa-exif-icc.png | general | IHDR iCCP caBX eXIf iTXt IDAT IEND | 630 | IHDR IDAT IEND | pass/pass | pass | 51.142 | 0.9966425 | 1 | 0 | pass |
| 03-lsb-chroma-classic.png | pure-rgba | IHDR tEXt IDAT IEND | 64 | IHDR IDAT IEND | pass/pass | pass | ∞ | 1.0000000 | 0 | 0 | pass |
| 03-lsb-chroma-classic.png | rgb-only | IHDR tEXt IDAT IEND | 64 | IHDR IDAT IEND | pass/pass | pass | ∞ | 1.0000000 | 0 | 0 | pass |
| 03-lsb-chroma-classic.png | general | IHDR tEXt IDAT IEND | 64 | IHDR IDAT IEND | pass/pass | pass | 45.417 | 0.9970431 | 5 | 0 | pass |
| 04-alpha-transparent.png | pure-rgba | IHDR tEXt IDAT IEND | 51 | IHDR IDAT IEND | pass/pass | pass | ∞ | 1.0000000 | 0 | 0 | pass |
| 04-alpha-transparent.png | rgb-only | IHDR tEXt IDAT IEND | 51 | IHDR IDAT IEND | pass/pass | pass | ∞ | 1.0000000 | 0 | 65280 | pass |
| 04-alpha-transparent.png | general | IHDR tEXt IDAT IEND | 51 | IHDR IDAT IEND | pass/pass | pass | 51.240 | 0.9966987 | 1 | 0 | pass |
<!-- end -->

## Audit a pair independently

```sh
node scripts/verify-png.mjs fixtures/04-alpha-transparent.png outputs/pure-rgba/04-alpha-transparent.png
```

Replace both paths to check another pair. The command emits JSON. Exit 0 requires both CRC checks, the strict output allowlist and the RGB guard. Invalid files or failed checks exit 1. For a negative control, supply the same workflow fixture twice. The surviving text fails the allowlist even with identical pixels.

* The standalone reader checks the signature, chunk boundaries, CRC32 over type and payload, required chunks, consecutive IDATs and final IEND. Only IHDR, IDAT and IEND may remain. This is a targeted audit, not exhaustive PNG conformance validation.
* The comparison uses same-size static images decoded to 8-bit RGBA by pngjs. Animated inputs are rejected. Higher depths are normalized. No display profile conversion or background compositing is applied. Removing ICC data can change rendered appearance. Use trusted inputs of manageable dimensions.
* RGB PSNR is 10 log₁₀(255² / MSE) across all RGB samples. Luma uses weights 0.299, 0.587 and 0.114. SSIM averages local scores over an 11×11 Gaussian window (σ 1.5, reflected edges, population moments, K₁ 0.01, K₂ 0.03). Maximum Δ is the largest absolute RGB channel difference.
* The RGB guard requires PSNR ≥ 42.5 dB, luma SSIM ≥ 0.995 and maximum Δ ≤ 5/255. Alpha changes are counted separately. The runner additionally requires unchanged alpha outside RGB-only mode and exact RGB in both copy modes.

## Corpus and implementation

All images are synthetic 256×256 gradients. No photographs, customer records or real device data are used.

| Fixture | Deliberate test signal |
|---|---|
| 01 | Linked ComfyUI-style prompt and workflow JSON, resolution, time and international text |
| 02 | Synthetic caBX/JUMBF marker, TIFF device model and Null Island (0°, 0°) GPS, compressed synthetic RGB profile and XMP. No signed credential or authenticity check |
| 03 | Blue-channel parity pattern and opposing red/blue shifts on an 8×8 checkerboard, plus a text tag |
| 04 | Alpha ramp from fully transparent to opaque with a prompt tag |

The [PurePixel source](https://github.com/SoloFlowOS/purepixel-web) supplies the pixel adjustment logic adapted in [engine](engine/) from revision `d831df9711003c58ece3abbd8e008bd3f78f65c3`. The benchmark fixes the dither seed, uses a local Node encoder and independently recalculates quality from the exported files. General mode protects flat regions, estimates chroma corrections and retries at reduced strength if needed. JSON records reductions and fallback to original samples. This measures a reproducible local implementation. Browser decoding, randomized runs and deployment performance are outside the test.

## Choosing an architecture

These are design tradeoffs. Only the implementation in this repository was measured.

| Approach | Data handling | What to verify |
|---|---|---|
| This benchmark | Local decode and minimal PNG re-encode | Chunk inventory, RGB error, alpha and effects of dropping profiles |
| [ExifTool CLI](https://exiftool.org/TagNames/PNG.html) | Local tag inspection and targeted metadata edits | Selected tags and remaining chunks after the chosen command |
| Hosted processing service | Service may receive image bytes | Upload policy, retention, output format and independent audit of downloaded files |
| Metadata-only filter | Can copy compressed image data unchanged | Coverage of unknown chunks. Unchanged samples retain embedded pixel patterns |

## Limits and compliance

**No Google SynthID detector is integrated. We neither verify nor promise SynthID removal. Meta WAM is outside the free browser edition benchmark.** The synthetic pattern exercises the pixel path. No watermark detection rate or removal rate is measured. File cleanup cannot redact visible sensitive information, establish provenance or replace platform AI-content disclosure and labeling obligations. Retain originals where provenance matters.

See [PurePixel by SoloFlowOS](https://purepixel.soloflowos.com/en/), the [invisible watermark guide](https://purepixel.soloflowos.com/en/guides/invisible-watermark-honest-guide/) and [SoloFlowOS — Productized FDE AI Toolkit for SMEs](https://soloflowos.com/).

## 中文概述

本仓库用合成 PNG 比较三种导出模式，逐块检查 CRC32 和白名单，再从输出文件解码核验 RGB 画质和透明度。保留透明度用 `pure-rgba`，丢弃透明度会暴露透明区域原有的颜色。通用模式的画质通过不代表隐形水印已清除。未接入 Google SynthID 检测器，不验证也不承诺清除，浏览器免费版基准不包含 Meta WAM。脱敏不能替代平台要求的 AI 内容标注。
