// 验证 BiquadEqAudioProcessor 的 DSP 系数/级联与 Web Audio (RBJ peaking) 一致。
// 这里用 JS 逐行复刻 Java 实现的核心数学，确保移植公式无误。
const assert = require('assert')

const FREQS = [31, 62, 125, 250, 500, 1000, 2000, 4000, 8000, 16000]
const Q = 1.4

// RBJ cookbook peaking（Web Audio 规范采用），与 Java recomputeCoeffs 完全同式
function coefficients(f0, gainDb, fs, q = Q) {
  if (f0 >= fs / 2) f0 = fs / 2 - 1
  const w0 = 2 * Math.PI * f0 / fs
  const alpha = Math.sin(w0) / (2 * q)
  const A = Math.pow(10, gainDb / 40)
  const b0 = 1 + alpha * A
  const b1 = -2 * Math.cos(w0)
  const b2 = 1 - alpha * A
  const a0 = 1 + alpha / A
  const a1 = -2 * Math.cos(w0)
  const a2 = 1 - alpha / A
  return [b0 / a0, b1 / a0, b2 / a0, a1 / a0, a2 / a0]
}

// Java processSample：transposed direct form II，每带 state [x1? 实为两个延迟] 两级
function processSample(x, coeffsAll, state) {
  for (let b = 0; b < FREQS.length; b++) {
    const c = coeffsAll[b]
    const st = state[b]
    const y = c[0] * x + st[0]
    st[0] = c[1] * x - c[3] * y + st[1]
    st[1] = c[2] * x - c[4] * y
    x = y
  }
  return x
}

function makeProcessor(gainsDb, fs = 44100) {
  const coeffsAll = FREQS.map((f, i) => coefficients(f, gainsDb[i] || 0, fs))
  const state = FREQS.map(() => [0, 0])
  return { coeffsAll, state }
}

function steadyGain(proc, freq, fs = 44100) {
  // 输入稳态正弦，测输出/输入幅度比（跳过前 5000 帧过渡）
  const N = 20000, skip = 5000
  let maxIn = 0, maxOut = 0
  for (let n = 0; n < N; n++) {
    const x = Math.sin(2 * Math.PI * freq * n / fs)
    const y = processSample(x, proc.coeffsAll, proc.state)
    if (n >= skip) {
      maxIn = Math.max(maxIn, Math.abs(x))
      maxOut = Math.max(maxOut, Math.abs(y))
    }
  }
  return maxOut / maxIn
}

const results = []
const check = (name, cond, detail = '') => { results.push([name, cond]); console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${detail ? '  ' + detail : ''}`) }

// 1) 全 0 增益：单位增益（信号直通，允许浮点误差）
{
  const p = makeProcessor(FREQS.map(() => 0))
  check('全 0dB 单位增益', Math.abs(steadyGain(p, 1000) - 1) < 0.01, `gain=${steadyGain(p, 1000).toFixed(4)}`)
}

// 2) 只把 1kHz 段 +12dB：1kHz 附近应放大 ~10^(12/20)=3.98 倍
{
  const gains = FREQS.map(() => 0); gains[5] = 12 // hz1000
  const p = makeProcessor(gains)
  const g = steadyGain(p, 1000)
  const expected = Math.pow(10, 12 / 20)
  check('1kHz +12dB 段放大', Math.abs(g - expected) / expected < 0.15, `实测=${g.toFixed(3)} 期望≈${expected.toFixed(3)}`)
}

// 3) 1kHz +12dB 对远离的 100Hz 影响很小
{
  const gains = FREQS.map(() => 0); gains[5] = 12
  const p = makeProcessor(gains)
  const g = steadyGain(p, 100)
  check('1kHz 提升不影响 100Hz', Math.abs(g - 1) < 0.3, `gain=${g.toFixed(4)}`)
}

// 4) 31Hz +15dB 低频段（subwoofer 预设的第 1 段）不发散、有放大
{
  const gains = FREQS.map(() => 0); gains[0] = 15
  const p = makeProcessor(gains)
  const g = steadyGain(p, 31)
  check('31Hz +15dB 稳定放大', g > 3 && g < 8, `gain=${g.toFixed(3)}`)
}

// 5) -15dB 衰减段
{
  const gains = FREQS.map(() => 0); gains[7] = -15 // hz4000
  const p = makeProcessor(gains)
  const g = steadyGain(p, 4000)
  check('4kHz -15dB 衰减', g < 0.4, `gain=${g.toFixed(4)}`)
}

// 6) 桌面端 9 个预设全部稳定（无 NaN/Inf，输出有限）
const presets = {
  pop: [6, 5, -3, -2, 5, 4, -4, -3, 6, 4],
  dance: [4, 3, -4, -6, 0, 0, 3, 4, 4, 5],
  rock: [7, 6, 2, 1, -3, -4, 2, 1, 4, 5],
  classical: [6, 7, 1, 2, -1, 1, -4, -6, -7, -8],
  vocal: [-5, -6, -4, -3, 3, 4, 5, 4, -3, -3],
  slow: [5, 4, 2, 0, -2, 0, 3, 6, 7, 8],
  electronic: [6, 5, 0, -5, -4, 0, 6, 8, 8, 7],
  subwoofer: [8, 7, 5, 4, 0, 0, 0, 0, 0, 0],
  soft: [-5, -5, -4, -4, 3, 2, 4, 4, 0, 0],
}
for (const [name, gains] of Object.entries(presets)) {
  const p = makeProcessor(gains)
  let finite = true
  for (let n = 0; n < 3000; n++) {
    const x = Math.sin(2 * Math.PI * 440 * n / 44100) * 0.9
    const y = processSample(x, p.coeffsAll, p.state)
    if (!Number.isFinite(y) || Math.abs(y) > 10) { finite = false; break }
  }
  check(`预设 ${name} 稳定无发散`, finite)
}

const failed = results.filter(([, ok]) => !ok)
console.log(`\n${failed.length ? 'FAILED ' + failed.length : 'ALL PASS'} (${results.length} 项)`)
process.exit(failed.length ? 1 : 0)
