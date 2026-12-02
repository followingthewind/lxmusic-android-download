require('./hooks')
const path = require('path')
const SRC = path.resolve(__dirname, '../src/src')
const RTR = '/app/user-packages/node/lib/node_modules/react-test-renderer'
const React = require(path.join(RTR, 'node_modules/react'))

const host = (name) => { const C = ({ children, ...p }) => React.createElement(name, p, children); C.displayName = name; return C }
const rn = {
  View: host('View'), Text: host('Text'), ScrollView: host('ScrollView'), TouchableOpacity: host('TouchableOpacity'),
  StyleSheet: { create: o => o, flatten: o => o },
  Platform: { OS: 'android', select: o => o.android ?? o.default },
  Dimensions: { get: () => ({ width: 400, height: 800 }), addEventListener: () => ({ remove() {} }) },
  PixelRatio: { get: () => 2, getFontScale: () => 1 },
  Animated: { View: host('Animated.View'), Value: class { constructor(v) { this.v = v } setValue() {} interpolate() { return {} } }, timing: () => ({ start() {} }), createAnimatedComponent: c => c },
  useColorScheme: () => 'light', useWindowDimensions: () => ({ width: 400, height: 800, scale: 2, fontScale: 1 }),
  AppState: { addEventListener: () => ({ remove() {} }), currentState: 'active' },
}
const theme = {
  'c-font': '#000', 'c-font-label': '#888', 'c-primary': '#4daf7c', 'c-primary-font-active': '#3a8a5f',
  'c-button-background': '#4daf7c', 'c-button-font': '#fff', 'c-primary-alpha-300': 'rgba(77,175,124,0.7)',
  'c-primary-alpha-900': 'rgba(77,175,124,0.1)', 'c-bg': '#fff', 'c-border': '#eee',
}
const messages = require(path.join(SRC, 'lang/zh-cn.json'))
const i18nT = (k, v) => {
  let m = messages[k] ?? `<<MISSING:${k}>>`
  if (v) for (const [kk, vv] of Object.entries(v)) m = m.split(`{${kk}}`).join(String(vv))
  return m
}
let dialogVisible = false
const Dialog = React.forwardRef((props, ref) => {
  React.useImperativeHandle(ref, () => ({
    setVisible(v) { dialogVisible = v },
    getVisible: () => dialogVisible,
  }))
  return React.createElement('Dialog', { title: props.title }, props.children)
})
Dialog.displayName = 'Dialog'

const addCalls = []
const stubs = {
  'react-native': rn,
  '@/components/common/Dialog': { __esModule: true, default: Dialog },
  '@/components/common/Text': { __esModule: true, default: ({ children, ...r }) => React.createElement('Text', r, children) },
  '@/components/common/Icon': { __esModule: true, Icon: ({ name }) => React.createElement('Icon', { name }), default: ({ name }) => React.createElement('Icon', { name }) },
  '@/store/theme/hook': { useTheme: () => theme },
  '@/lang': { useI18n: () => i18nT },
  '@/utils/tools': { createStyle: o => o },
  '@/store/setting/state': { __esModule: true, default: { setting: { 'download.quality': '320k' } } },
  '@/core/music/utils': (() => {
    const Q = require(path.join(SRC, 'core/music/quality.js'))
    const avail = (musicInfo) => Q.filterAvailable(musicInfo.meta._qualitys, global.lx.qualityList[musicInfo.source])
    return {
      QUALITY_RANK: Q.QUALITY_RANK,
      TRY_QUALITYS_LIST: ['master', 'atmos_plus', 'atmos', 'hires', 'flac24bit', 'flac', '320k'],
      getAvailableQualities: avail,
      getPlayQuality: (q, m) => Q.pickPlayQuality(q, avail(m)),
      getBatchDownloadQuality: (q, m, s) => Q.pickBatchQuality(q, avail(m), s),
    }
  })(),
  '@/core/download': { addTasks: async(infos, q) => { addCalls.push({ count: infos.length, quality: q }) } },
  '@/core/music/qualitySupplement': { supplementQuality: async() => {} },
}
const origLoad = require('module')._load
require('module')._load = function (req, parent, isMain) {
  if (req == 'react') return React
  if (req == 'react/jsx-runtime') return require(path.join(RTR, 'node_modules/react/jsx-runtime'))
  if (Object.prototype.hasOwnProperty.call(stubs, req)) return stubs[req]
  return origLoad.call(this, req, parent, isMain)
}
global.i18n = { t: i18nT }
global.state_event = { on() {}, off() {}, emit() {} }
global.requestAnimationFrame = (cb) => setTimeout(cb, 0)
// 插件声明支持的音质：kw 支持到 hires（含旧档）
global.lx = {
  qualityList: {
    kw: ['128k', '320k', 'flac', 'flac24bit', 'hires'],
    kg: ['128k', '320k', 'flac', 'hires', 'master', 'atmos'],
  },
}

const collect = (n, out = []) => {
  if (!n) return out
  if (typeof n == 'string') { out.push(n); return out }
  if (Array.isArray(n)) { n.forEach(x => collect(x, out)); return out }
  if (n.children) n.children.forEach(c => collect(c, out))
  return out
}
const findByName = (n, name, out = []) => {
  if (!n) return out
  if (Array.isArray(n)) { n.forEach(x => findByName(x, name, out)); return out }
  if (n.type == name) out.push(n)
  if (n.children) n.children.forEach(c => findByName(c, name, out))
  return out
}

;(async() => {
  const DownloadModal = require(path.join(SRC, 'components/DownloadModal/index.tsx')).default
  const ref = React.createRef()
  const r = TestRendererCreate(React.createElement(DownloadModal, { ref }))
  await tick()

  const qualityRows = () => findByName(r.toJSON(), 'TouchableOpacity')
    .filter(row => { const tx = collect(row).join(''); return /Hi-Res|母带|全景声|无损|FLAC|320k|128k|192k/.test(tx) })
  const rowTexts = () => qualityRows().map(row => collect(row).join(''))

  console.log('== 1. 单曲：只显示该歌可用的音质 ==')
  // 该歌只有 hires/flac/320k（无 128k、无 master）
  ref.current.show([{ id: 'm1', source: 'kw', name: '晴天', singer: '周杰伦', meta: { _qualitys: { hires: {}, flac: {}, '320k': {} } } }])
  await tick()
  const t1 = rowTexts()
  console.log('  展示行:', t1.join(' | '))
  console.log('  行数:', t1.length, '(应为 3)')

  console.log('\n== 2. 单曲：只有 320k/128k 时不应出现 Hi-Res ==')
  ref.current.show([{ id: 'm2', source: 'kw', name: 'B', singer: 'x', meta: { _qualitys: { '320k': {}, '128k': {} } } }])
  await tick()
  const t2 = rowTexts()
  console.log('  展示行:', t2.join(' | '))

  console.log('\n== 3. 点击 Hi-Res 后下载，addTasks 收到 hires ==')
  ref.current.show([{ id: 'm1', source: 'kw', name: '晴天', singer: '周杰伦', meta: { _qualitys: { hires: {}, flac: {}, '320k': {} } } }])
  await tick()
  const hiRow = qualityRows().find(row => collect(row).join('').includes('Hi-Res'))
  hiRow.props.onPress()
  await tick()
  const btn = findByName(r.toJSON(), 'TouchableOpacity').find(b => /下载/.test(collect(b).join('')))
  btn.props.onPress()
  await tick()
  const capturedHiresCall = addCalls[addCalls.length - 1]
  console.log('  addTasks:', JSON.stringify(capturedHiresCall))

  console.log('\n== 4. 批量：并集（任意一首有即显示）==')
  ref.current.show([
    { id: 'a', source: 'kg', name: 'A', singer: 'x', meta: { _qualitys: { master: {}, '320k': {} } } },
    { id: 'b', source: 'kw', name: 'B', singer: 'y', meta: { _qualitys: { hires: {}, '128k': {} } } },
  ])
  await tick()
  const t4 = rowTexts()
  console.log('  展示行:', t4.join(' | '), '(应含母带+Hi-Res+320k+128k)')

  console.log('\n== 5. 断言 ==')
  const checks = [
    ['单曲只显示 3 行可用音质', t1.length == 3],
    ['单曲含 Hi-Res', t1.some(x => x.includes('Hi-Res'))],
    ['320k/128k 歌不显示 Hi-Res', !t2.some(x => x.includes('Hi-Res'))],
    ['addTasks 收到 hires', capturedHiresCall?.quality == 'hires'],
    ['批量并集含母带', t4.some(x => x.includes('母带'))],
    ['批量并集含 Hi-Res', t4.some(x => x.includes('Hi-Res'))],
    ['批量并集含 128k', t4.some(x => x.includes('128k'))],
  ]
  let fail = 0
  for (const [n, p] of checks) { console.log(`  ${p ? 'PASS' : 'FAIL'}  ${n}`); if (!p) fail++ }
  process.exit(fail ? 1 : 0)
})()

function tick() { return new Promise(r => setTimeout(r, 30)) }
function TestRendererCreate(el) {
  return require(path.join(RTR)).create(el)
}
