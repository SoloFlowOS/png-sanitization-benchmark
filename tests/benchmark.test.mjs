import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync, readdirSync } from 'node:fs'
import { spawnSync } from 'node:child_process'
import { PNG } from 'pngjs'
import { fixtures } from '../scripts/generate-fixtures.mjs'
import { clean, modes } from '../scripts/run-benchmark.mjs'
import { inspect, verify } from '../scripts/verify-png.mjs'
import { encode } from '../scripts/encode.mjs'

const samples = fixtures()
const rows = JSON.parse(readFileSync('benchmarks/results.json'))
const expected = ['tEXt tEXt pHYs tIME iTXt', 'iCCP caBX eXIf iTXt', 'tEXt', 'tEXt']
test('four reproducible synthetic PNGs and complete reports', () => {
  assert.equal(samples.length, 4)
  assert.equal(rows.length, 12)
  assert.deepEqual(modes, ['pure-rgba','rgb-only','general'])
  const table = file => readFileSync(file,'utf8').split('\n').filter(line => line.startsWith('| 0') && line.includes('.png |'))
  assert.equal(table('README.md').length, rows.length)
  assert.deepEqual(table('README.md'), table('benchmarks/REPORT.md'))
  samples.forEach(([name, bytes], i) => {
    assert.deepEqual(bytes, readFileSync('fixtures/' + name))
    assert.equal(inspect(bytes).types.join(' '), 'IHDR ' + expected[i] + ' IDAT IEND')
    assert.ok(inspect(bytes).crcPassed)
  })
})

for (const [fixture, input] of samples) for (const mode of modes) {
  test(fixture + ' / ' + mode, () => {
    const { bytes, details } = clean(input, mode)
    const r = verify(input, bytes)
    assert.deepEqual(r.output.types, ['IHDR','IDAT','IEND'])
    assert.ok(r.input.crcPassed && r.output.crcPassed && r.strictAllowListPassed && r.passed)
    assert.ok((r.psnrDb ?? Infinity) >= 42.5 && r.lumaSsim >= .995 && r.maxChannelDelta <= 5)
    const transparent = fixture.startsWith('04')
    assert.equal(bytes[25], mode === 'pure-rgba' || (mode === 'general' && transparent) ? 6 : 2)
    assert.equal(r.alphaChangedPixels, transparent && mode === 'rgb-only' ? 255*256 : 0)
    if (mode === 'general') assert.ok(r.maxChannelDelta > 0)
    else assert.equal(r.psnrDb, null)
    const published = rows.find(x => x.fixture === fixture && x.mode === mode)
    assert.deepEqual(published, { fixture, mode, ...details, removedBytes: r.input.ancillaryBytes, ...r })
  })
}

const [name, input] = samples[0]
test('untouched tEXt fails despite perfect RGB, including CLI status', () => {
  const path = 'fixtures/' + name
  const cli = spawnSync(process.execPath, ['scripts/verify-png.mjs', path, path])
  assert.equal(cli.status, 1)
  const audit = JSON.parse(cli.stdout)
  assert.equal(audit.strictAllowListPassed, false)
  assert.equal(audit.guardPassed, true)
})
test('invalid signature, trailing data, truncated file and CRC corruption', () => {
  const { bytes } = clean(input, 'pure-rgba')
  assert.throws(() => verify(input, bytes.subarray(1)), /signature/)
  assert.throws(() => verify(input, Buffer.concat([bytes, Buffer.alloc(1)])), /trailing/)
  assert.throws(() => verify(input, bytes.subarray(0,-1)), /Truncated/)
  bytes[bytes.length-1] ^= 1
  assert.equal(verify(input, bytes).output.crcPassed, false)
  const bad = Buffer.from(input)
  bad[45] ^= 1
  assert.equal(verify(bad, input).input.crcPassed, false)
})
test('one pixel breaks delta alone, massive drift breaks PSNR and SSIM', () => {
  const img = PNG.sync.read(input)
  img.data[0] += 6
  const one = verify(input, encode(img,true))
  assert.ok(one.psnrDb > 42.5 && one.lumaSsim > .995 && !one.guardPassed)
  img.data.fill(255)
  const all = verify(input, encode(img,true))
  assert.ok(all.psnrDb < 42.5 && all.lumaSsim < .995 && !all.passed)
})
test('public project identity and privacy', () => {
  const banned = ['\\u7384\\u5b66','\\u6613\\u5b66','\\u516b\\u5b57','\\u98ce\\u6c34','\\u7075\\u8fd0\\u732b',
    'feng[ -]?shui','ba[ -]?zi','lingyun'+'mao','myst'+'ic','solo'+'flow(?!os)']
  const deny = new RegExp(banned.join('|'), 'iu')
  function scan(dir) {
    for (const entry of readdirSync(dir,{ withFileTypes:true })) {
      if (['.git','node_modules','outputs'].includes(entry.name)) continue
      const path = dir + '/' + entry.name
      if (entry.isDirectory()) { scan(path); continue }
      const content = readFileSync(path,'utf8')
      assert.doesNotMatch(path, deny)
      assert.doesNotMatch(content, deny, path)
      assert.doesNotMatch(content, /[a-z]:[\\/]+users[\\/]|[\w.+-]+@[\w.-]+\.[a-z]{2,}/i, path)
    }
  }
  scan('.')
})
