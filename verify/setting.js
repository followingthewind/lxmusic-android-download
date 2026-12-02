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
  'c-primary-alpha-900': 'rgba(77,175,124,0.1)', 'c-bg': '#fff', 'c-border': '#eee', 'c-font-active': '#000',
}
const messages = require(path.join(SRC, 'lang/zh-cn.json'))
const i18nT = (k, v) => {
  let m = messages[k] ?? `<<MISSING:${k}>>`
  if (v) for (const [kk, vv] of Object.entries(v)) m = m.split(`{${kk}}`).join(String(vv))
  return m
}
const setting = { 'download.quality': '320k', 'download.fileName': '歌名 - 歌手', 'download.path': '', 'download.saveLrc': false }
const updates = []
const stubs = {
  '../../components/Slider': { __esModule: true, default: host('Slider') },
  'react-native': rn,
  '@/components/common/Text': { __esModule: true, default: ({ children, ...r }) => React.createElement('Text', r, children) },
  '@/components/common/Icon': { __esModule: true, Icon: ({ name }) => React.createElement('Icon', { name }), default: ({ name }) => React.createElement('Icon', { name }) },
  '@/components/common/CheckBox': {
    __esModule: true,
    default: ({ label, check, onChange }) => React.createElement('CheckBox', { label, check, onChange }, label),
  },
  '@/components/common/ChoosePath': { __esModule: true, default: React.forwardRef(() => React.createElement('ChoosePath')), ChoosePath: React.forwardRef(() => React.createElement('ChoosePath')) },
  '@/store/setting/hook': { useSettingValue: (k) => setting[k] },
  '@/store/theme/hook': { useTheme: () => theme },
  '@/core/common': { updateSetting: (patch) => { updates.push(patch); Object.assign(setting, patch) } },
  '@/lang': { useI18n: () => i18nT },
  '@/core/music/utils': (() => {
    const Q = require(path.join(SRC, 'core/music/quality.js'))
    return {
      QUALITY_RANK: Q.QUALITY_RANK,
      TRY_QUALITYS_LIST: ['master', 'atmos_plus', 'atmos', 'hires', 'flac24bit', 'flac', '320k'],
      getAvailableQualities: (m) => Q.filterAvailable(m.meta._qualitys, global.lx.qualityList[m.source]),
      getPlayQuality: (q, m) => Q.pickPlayQuality(q, Q.filterAvailable(m.meta._qualitys, global.lx.qualityList[m.source])),
      getBatchDownloadQuality: (q, m, s) => Q.pickBatchQuality(q, Q.filterAvailable(m.meta._qualitys, global.lx.qualityList[m.source]), s),
    }
  })(),
  '@/core/download': { getSavePath: () => '/storage/emulated/0/Android/data/cn.toside.music.mobile/files/downloads' },
  '@/utils/tools': { createStyle: o => o },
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

const collect = (n, out = []) => {
  if (!n) return out
  if (typeof n == 'string') { out.push(n); return out }
  if (Array.isArray(n)) { n.forEach(x => collect(x, out)); return out }
  if (n.children) n.children.forEach(c => collect(c, out))
  return out
}
const findType = (n, name, out = []) => {
  if (!n) return out
  if (Array.isArray(n)) { n.forEach(x => findType(x, name, out)); return out }
  if (n.type == name) out.push(n)
  if (n.children) n.children.forEach(c => findType(c, name, out))
  return out
}
const tick = () => new Promise(r => setTimeout(r, 30))

;(async() => {
  const SettingDownload = require(path.join(SRC, 'screens/Home/Views/Setting/settings/Download/index.tsx')).default
  const r = require(path.join(RTR)).create(React.createElement(SettingDownload))
  await tick()

  const texts = collect(r.toJSON())
  console.log('== 下载设置页文本 ==')
  console.log(' ', texts.filter(Boolean).join(' | '))

  console.log('\n== 缺失的 i18n key ==')
  const missing = texts.filter(t => t.startsWith('<<MISSING:'))
  console.log(' ', missing.length ? missing.join(', ') : '无')

  console.log('\n== 勾选状态 ==')
  const boxes = findType(r.toJSON(), 'CheckBox')
  for (const b of boxes) console.log(`  ${b.props.check ? '[x]' : '[ ]'} ${b.props.label}`)

  console.log('\n== 点击「无损 FLAC」==')
  const flac = boxes.find(b => b.props.label.includes('FLAC'))
  flac.props.onChange(true)
  console.log('  updateSetting 调用:', JSON.stringify(updates))

  console.log('\n== 点击「歌手 - 歌名」==')
  const fn = boxes.find(b => b.props.label.includes('歌手 - 歌名'))
  fn.props.onChange(true)
  console.log('  updateSetting 调用:', JSON.stringify(updates.slice(-1)))

  console.log('\n== 保存目录 ==')
  console.log(' ', texts.find(t => t.includes('/downloads')))

  const chunkSlider = findType(r.toJSON(), 'Slider')[0]
  const savedChunks = []
  for (const value of [0, 1, 2, 3, 4]) {
    chunkSlider.props.onSlidingComplete(value)
    savedChunks.push(setting['download.chunkSize'])
  }
  const translationBox = boxes.find(b => b.props.label === '同时嵌入翻译歌词')
  const romaBox = boxes.find(b => b.props.label === '同时嵌入罗马音歌词')
  translationBox.props.onChange(true)
  romaBox.props.onChange(true)
  console.log('\n== 断言 ==')
  const checks = [
    ['翻译与罗马音开关紧跟嵌入歌词排列', boxes.indexOf(translationBox) + 1 === boxes.indexOf(romaBox) && boxes[boxes.indexOf(translationBox) - 1].props.label.includes('歌词')],
    ['两个开关分别保存独立设置', updates.some(u => u['download.embedLyricTranslation'] === true) && updates.some(u => u['download.embedLyricRoma'] === true)],
    ['五档滑块默认中等档', chunkSlider.props.value === 2 && chunkSlider.props.maximumValue === 4 && chunkSlider.props.step === 1],
    ['五档实际保存2/10/20/30/40', JSON.stringify(savedChunks) === JSON.stringify([2,10,20,30,40])],
    ['显示最小中等最大，不显示MB数值', ['最小','中等','最大'].every(t => texts.includes(t)) && !texts.some(t => /MiB|MB|0.25/.test(t))],
    ['无缺失 i18n key', missing.length == 0],
    ['显示9档音质且无APE/WAV', boxes.filter(b => /128k|192k|320k|FLAC|Hi-Res|母带|全景声/.test(b.props.label)).length == 9 && !boxes.some(b => /WAV|APE/.test(b.props.label))],
    ['显示 3 个批量回退策略', boxes.filter(b => /更高一级|更低一级|最高音质/.test(b.props.label)).length == 3],
    ['音质 320k 默认勾选', boxes.find(b => b.props.label == '320k')?.props.check === true],
    ['保存歌词默认未勾选', boxes.find(b => b.props.label.includes('歌词'))?.props.check === false],
    ['点击 FLAC 写入设置', updates.some(u => u['download.quality'] == 'flac')],
    ['点击文件名模板写入设置', updates.some(u => u['download.fileName'] == '歌手 - 歌名')],
    ['展示默认下载目录', texts.some(t => t.includes('/downloads'))],
  ]
  let fail = 0
  for (const [n, p] of checks) { console.log(`  ${p ? 'PASS' : 'FAIL'}  ${n}`); if (!p) fail++ }
  process.exit(fail ? 1 : 0)
})()
