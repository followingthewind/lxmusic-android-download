// 离线验证音效配置层：预设/启用/归一化/存储/应用链路（mock RN 的 storage 与 native）
require('./hooks')

const path = require('path')
const ROOT = path.resolve(__dirname, '../src')

// --- mock react-native / AsyncStorage via require.cache（避免加载 Flow 源码）---
const calls = { setEqGains: [], resetEq: 0, setPanner: [], setPitchShift: [], reset: 0, setConvolution: [] }
function mockModule(name, exports) {
  const resolved = require.resolve(name, { paths: [path.join(ROOT, 'src')] })
  const m = new (require('module'))(resolved)
  m.filename = resolved
  m.loaded = true
  m.exports = exports
  require.cache[resolved] = m
}
mockModule('react-native', {
  NativeModules: {
    SoundEffectModule: {
      setEqGains: g => calls.setEqGains.push([...g]),
      resetEq: () => { calls.resetEq++ },
      setPanner: (p, s) => calls.setPanner.push([p, s]),
      setConvolution: (src, m, s) => calls.setConvolution.push([src, m, s]),
      reset: () => { calls.reset++ },
    },
    TrackPlayerModule: {
      setPitch: p => { calls.setPitchShift.push(p); return Promise.resolve() },
    },
  },
})

const store = new Map()
// 直接 mock @/plugins/storage，绕过 RNFS / log 等原生依赖
const storagePath = path.join(ROOT, 'src/plugins/storage.ts')
const storageMock = new (require('module'))(storagePath)
storageMock.filename = storagePath
storageMock.loaded = true
storageMock.exports = {
  getData: async k => store.has(k) ? JSON.parse(store.get(k)) : null,
  saveData: async (k, v) => { store.set(k, JSON.stringify(v)) },
  removeData: async k => { store.delete(k) },
}
require.cache[storagePath] = storageMock

const se = require(path.join(ROOT, 'src/core/soundEffect/index.ts'))
const { EQ_PRESETS, EQ_FREQS } = require(path.join(ROOT, 'src/core/soundEffect/presets.ts'))

const results = []
const check = (name, cond, detail = '') => { results.push([name, cond]); console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${detail ? '  ' + detail : ''}`) }
const eq = () => se.getConfigSnapshot().eq

;(async () => {
  // 1) 初始默认全 0、未启用
  check('初始 EQ 默认全 0', EQ_FREQS.every((_, i) => eq().gains[i] === 0))
  check('初始 EQ 未启用', eq().enabled === false)

  // 2) 应用预设 pop：10 段精确对齐桌面端 + 自动启用
  await se.applyEqPreset('pop')
  check('pop 预设增益对齐', EQ_PRESETS[0].gains.every((g, i) => eq().gains[i] === g), JSON.stringify(eq().gains))
  check('pop 预设自动启用', eq().enabled === true)
  check('pop 预设 preset 名', eq().preset === 'pop')
  check('pop 预设调用 native setEqGains', calls.setEqGains.length >= 1 && calls.setEqGains.at(-1).join(',') === EQ_PRESETS[0].gains.join(','))

  // 3) 手动改一段 → preset 变 custom（除改回恰好匹配某预设）
  await se.setEqGains([0, 0, 0, 0, 0, 0, 0, 0, 0, 0])
  check('全 0 → custom', eq().preset === 'custom')
  check('全 0 native resetEq', calls.resetEq >= 1)

  // 4) 增益钳位 -15..15
  await se.setEqGains([99, -99, 0, 0, 0, 0, 0, 0, 0, 0])
  check('增益上限钳位 15', eq().gains[0] === 15)
  check('增益下限钳位 -15', eq().gains[1] === -15)

  // 5) 重置
  await se.resetEqGains()
  check('重置全 0', EQ_FREQS.every((_, i) => eq().gains[i] === 0))

  // 6) panner 钳位 + 应用
  await se.setPanner(5, -3)
  check('pan 钳位 +1', se.getConfigSnapshot().panner.pan === 1)
  check('space 钳位 0', se.getConfigSnapshot().panner.space === 0)
  check('native setPanner 调用', calls.setPanner.length >= 1 && calls.setPanner.at(-1)[0] === 1)

  // 7) pitch 半音→因子 2^(n/12)
  await se.setPitchShift(12)
  check('+12 半音 → pitch 因子 2', Math.abs(calls.setPitchShift.at(-1) - 2) < 1e-9)
  await se.setPitchShift(-12)
  check('-12 半音 → pitch 因子 0.5', Math.abs(calls.setPitchShift.at(-1) - 0.5) < 1e-9)

  // 8) 持久化：重新 load 应恢复
  await se.setEqEnabled(true)
  await se.applyEqPreset('rock')
  await se.loadConfig()
  check('重载保留 rock 预设', eq().preset === 'rock' && eq().enabled === true, eq().preset)

  // 9) 存储 key 正确
  check('存储 key @sound_effect', store.has('@sound_effect'))

  const failed = results.filter(([, ok]) => !ok)
  console.log(`\n${failed.length ? 'FAILED ' + failed.length : 'ALL PASS'} (${results.length} 项)`)
  process.exit(failed.length ? 1 : 0)
})().catch(e => { console.error(e); process.exit(1) })
