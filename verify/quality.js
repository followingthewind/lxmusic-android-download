// 高音质移植验证：降级链 / 批量策略 / 可用过滤 / 别名兼容（零依赖纯函数）
require('./hooks')
const path = require('path')
const SRC = path.resolve(__dirname, '../src/src')

let pass = 0, fail = 0
const eq = (name, got, want) => {
  const g = JSON.stringify(got), w = JSON.stringify(want)
  if (g === w) { pass++; console.log(`  ✓ ${name}`) }
  else { fail++; console.log(`  ✗ ${name}\n     got  ${g}\n     want ${w}`) }
}

const { QUALITY_RANK, filterAvailable, pickPlayQuality, pickBatchQuality, resolveAlias } =
  require(path.join(SRC, 'core/music/quality.js'))

console.log('\n[1] QUALITY_RANK 顺序（高→低）')
eq('前三档', QUALITY_RANK.slice(0, 3), ['master', 'atmos_plus', 'atmos'])
eq('可选等级仅9档且不含APE/WAV', QUALITY_RANK.length === 9 && !QUALITY_RANK.includes('ape') && !QUALITY_RANK.includes('wav'), true)
eq('旧元数据含APE/WAV时不进入可选列表', filterAvailable({ ape: {}, wav: {}, flac: {}, master: {} }, ['ape', 'wav', 'flac', 'master']), ['master', 'flac'])
eq('含原有档位', ['flac24bit', 'flac', '320k', '192k', '128k'].every(q => QUALITY_RANK.includes(q)), true)

console.log('\n[2] filterAvailable：歌曲有 & 插件支持')
eq('全支持', filterAvailable({ hires: {}, flac: {}, '320k': {}, '128k': {} }, ['128k', '320k', 'flac', 'hires']),
  ['hires', 'flac', '320k', '128k'])
eq('插件不支持 master 则剔除', filterAvailable({ master: {}, flac: {} }, ['flac']), ['flac'])
eq('无 types 返回空', filterAvailable(undefined, ['flac']), [])
eq('supported 缺省则不过滤', filterAvailable({ master: {}, flac: {} }, undefined), ['master', 'flac'])

console.log('\n[3] pickPlayQuality 播放降级')
const a = ['flac', '320k', '128k']
eq('要 hires→flac', pickPlayQuality('hires', a), 'flac')
eq('要 flac→flac', pickPlayQuality('flac', a), 'flac')
eq('要 master→flac', pickPlayQuality('master', a), 'flac')
eq('要 128k→128k', pickPlayQuality('128k', a), '128k')
eq('空可用→128k', pickPlayQuality('hires', []), '128k')
eq('有 master 可用→master', pickPlayQuality('master', ['master', 'flac']), 'master')

console.log('\n[4] pickBatchQuality 三种策略')
// s 缺 hires/master/atmos，有 flac/320k/128k
const s = ['flac', '320k', '128k']
eq('higher: 目标hires→更高无,取最高 flac', pickBatchQuality('hires', s, 'higher'), 'flac')
eq('lower : 目标hires→更低最接近 flac', pickBatchQuality('hires', s, 'lower'), 'flac')
eq('highest: 目标hires缺→最高 flac', pickBatchQuality('hires', s, 'highest'), 'flac')
// 缺 320k，有 master/flac/128k —— 测"最接近"
const s3 = ['master', 'flac', '128k']
eq('higher: 目标320k缺→更高最接近 flac', pickBatchQuality('320k', s3, 'higher'), 'flac')
eq('lower : 目标320k缺→更低最接近 128k', pickBatchQuality('320k', s3, 'lower'), '128k')
eq('highest: 目标320k缺→最高 master', pickBatchQuality('320k', s3, 'highest'), 'master')
eq('lower : 目标atmos缺→更低最接近 flac', pickBatchQuality('atmos', s3, 'lower'), 'flac')
eq('目标可用则原样', pickBatchQuality('flac', s3, 'lower'), 'flac')
eq('higher: 目标已最低且无更高→最高可用', pickBatchQuality('128k', ['320k'], 'higher'), '320k')

console.log('\n[5] 批量并集（DownloadModal 逻辑）')
const batchTypes = [{ hires: {}, '320k': {} }, { master: {}, '128k': {} }, { flac: {} }]
const union = new Set()
for (const t of batchTypes) for (const q of filterAvailable(t, undefined)) union.add(q)
eq('并集排序', QUALITY_RANK.filter(q => union.has(q)), ['master', 'hires', 'flac', '320k', '128k'])

console.log('\n[6] resolveAlias 兼容旧插件')
eq('旧插件 hires→flac24bit', resolveAlias('hires', ['128k', '320k', 'flac', 'flac24bit']), 'flac24bit')
eq('旧插件 master→flac', resolveAlias('master', ['128k', '320k', 'flac', 'flac24bit']), 'flac')
eq('旧插件 atmos→flac', resolveAlias('atmos', ['flac']), 'flac')
eq('新插件 hires 原样', resolveAlias('hires', ['flac', 'hires']), 'hires')
eq('无配置原样', resolveAlias('hires', undefined), 'hires')
eq('普通档原样', resolveAlias('320k', ['320k']), '320k')

console.log(`\n结果: ${pass} 通过, ${fail} 失败`)
process.exit(fail ? 1 : 0)
