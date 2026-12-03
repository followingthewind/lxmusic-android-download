require('./hooks')

const path = require('path')
const Module = require('module')
const SRC = path.resolve(__dirname, '../src/src')

/* ---------- 极简 react-native 桩 ---------- */
const RTR = '/app/user-packages/node/lib/node_modules/react-test-renderer'
const React = require(path.join(RTR, 'node_modules/react'))
{
  const _ce = React.createElement
  React.createElement = function (type, ...rest) {
    if (type == null || (typeof type != 'string' && typeof type != 'function')) console.log('>>> BAD element type =', typeof type, type && Object.keys(type), '; props =', JSON.stringify(rest[0]))
    return _ce.call(this, type, ...rest)
  }
}
const host = (name) => {
  const C = ({ children, ...rest }) => React.createElement(name, rest, children)
  C.displayName = name
  return C
}
const rn = {
  View: host('View'),
  Text: host('Text'),
  FlatList: ({ data, renderItem, ListEmptyComponent, keyExtractor }) => {
    if (!data || !data.length) return React.createElement('FlatList', { empty: true }, ListEmptyComponent)
    return React.createElement('FlatList', null, data.map((item, i) =>
      React.createElement('Row', { key: keyExtractor ? keyExtractor(item) : i }, renderItem({ item, index: i }))))
  },
  TouchableOpacity: host('TouchableOpacity'),
  ActivityIndicator: host('ActivityIndicator'),
  StyleSheet: { create: (o) => o, flatten: (o) => o, absoluteFillObject: {} },
  Platform: { OS: 'android', select: (o) => o.android ?? o.default },
  Dimensions: { get: () => ({ width: 400, height: 800 }), addEventListener: () => ({ remove() {} }) },
  PixelRatio: { get: () => 2, getFontScale: () => 1 },
  AppState: { addEventListener: () => ({ remove() {} }), currentState: 'active' },
  NativeModules: {},
  NativeEventEmitter: class { addListener() { return { remove() {} } } },
  UIManager: {},
  I18nManager: { isRTL: false },
  Animated: { View: host('Animated.View'), Value: class { constructor(v) { this.v = v } setValue() {} interpolate() { return {} } }, timing: () => ({ start() {} }), createAnimatedComponent: (c) => c },
  useColorScheme: () => 'light',
  useWindowDimensions: () => ({ width: 400, height: 800, scale: 2, fontScale: 1 }),
}

/* ---------- 业务模块桩 ---------- */
const theme = {
  'c-font': '#000', 'c-font-label': '#888', 'c-primary': '#4daf7c',
  'c-primary-alpha-300': 'rgba(77,175,124,0.7)', 'c-primary-alpha-900': 'rgba(77,175,124,0.1)',
  'c-bg': '#fff',
}
const messages = require(path.join(SRC, 'lang/zh-cn.json'))
const i18nT = (key, val) => {
  let msg = messages[key] ?? `<<MISSING:${key}>>`
  if (val) for (const [k, v] of Object.entries(val)) msg = msg.split(`{${k}}`).join(String(v))
  return msg
}

const stubs = {
  './tags': { embedTags: async() => {}, isEmbedSupported: ext => ['mp3', 'flac'].includes(String(ext).toLowerCase()) },
  '@/core/download/tags': { embedTags: async() => {}, isEmbedSupported: ext => ['mp3', 'flac'].includes(String(ext).toLowerCase()) },
  'react-native': rn,
  '@/store/theme/hook': { useTheme: () => theme },
  '@/lang': { useI18n: () => i18nT },
  '@/components/common/Text': {
    __esModule: true,
    default: ({ children, ...rest }) => React.createElement('Text', rest, children),
  },
  '@/components/common/Icon': {
    __esModule: true,
    Icon: ({ name }) => React.createElement('Icon', { name }),
    default: ({ name }) => React.createElement('Icon', { name }),
  },
  '@/utils/tools': {
    createStyle: (o) => o,
    confirmDialog: async() => true,
    formatMusicName: (f, n, s) => f.replace('歌手', s).replace('歌名', n),
    toast: (m) => console.log('  [toast]', m),
  },
  '@/utils/common': {
    sizeFormate: (s) => `${(s / 1024 / 1024).toFixed(2)}MB`,
    filterFileName: (n) => n,
  },
  '@/store/setting/state': { __esModule: true, default: { setting: { 'download.path': '', 'list.addMusicLocationType': 'top', 'download.quality': '320k', 'download.saveLrc': false, 'download.fileName': '歌名 - 歌手' } } },
  '@/config/constant': { storageDataPrefix: { downloadList: '@download_list' } },
  '@/plugins/storage': { getData: async() => null, saveData: async() => {} },
  'react-native-fs': { ExternalDirectoryPath: '/fake/ext', DocumentDirectoryPath: '/fake/doc' },
  '@/utils/fs': { existsFile: async() => false, mkdir: async() => {}, unlink: async() => {}, writeFile: async() => {} },
  '@/core/music/online': { getMusicUrl: async() => 'http://x/y.mp3', getLyricInfo: async() => ({ lyric: '' }) },
  '@/core/music/utils': { TRY_QUALITYS_LIST: ['flac24bit', 'flac', '320k'], getPlayQuality: (q) => q },
}
const origLoad = Module._load
Module._load = function (request, parent, isMain) {
  if (request === './metadata') return { getDownloadMetadata: async info => ({ album: info.meta?.albumName }) }

  if (request == 'react') return React
  if (request == 'react/jsx-runtime') return require(path.join(RTR, 'node_modules/react/jsx-runtime'))
  if (Object.prototype.hasOwnProperty.call(stubs, request)) return stubs[request]
  return origLoad.call(this, request, parent, isMain)
}

/* ---------- 全局 ---------- */
const { createStateEventHub } = require(path.join(SRC, 'event/stateEvent.ts'))
global.state_event = createStateEventHub()
global.i18n = { t: i18nT }
global.lx = { qualityList: { kw: ['320k'] } }

/* ---------- 渲染 ---------- */
const TestRenderer = require('/app/user-packages/node/lib/node_modules/react-test-renderer')
const downloadAction = require(path.join(SRC, 'store/download/action.ts')).default

const mkTask = (over = {}) => ({
  id: 't1', isComplate: false, status: 'waiting', statusText: '等待中',
  downloaded: 0, total: 1024 * 1024, progress: 0, speed: '',
  metadata: { musicInfo: { id: 'm1', source: 'kw', name: '晴天', singer: '周杰伦', meta: { _qualitys: { '320k': {} } } }, url: null, quality: '320k', ext: 'mp3', fileName: '晴天 - 周杰伦.mp3', filePath: '/fake/ext/downloads/晴天 - 周杰伦.mp3' },
  ...over,
})

// 找到所有 Text 节点文本
const collectText = (node, out = []) => {
  if (!node) return out
  if (typeof node === 'string') { out.push(node); return out }
  if (Array.isArray(node)) { node.forEach(n => collectText(n, out)); return out }
  if (node.children) node.children.forEach(c => collectText(c, out))
  return out
}
const barWidths = (tree) => {
  const res = []
  const walk = (n) => {
    if (!n) return
    if (Array.isArray(n)) return n.forEach(walk)
    const st = n.props?.style
    if (st && typeof st === 'object' && !Array.isArray(st) && typeof st.width == 'string' && st.width.endsWith('%')) res.push(st.width)
    if (n.children) n.children.forEach(walk)
  }
  walk(tree)
  return res
}

;(async() => {
  const Download = require(path.join(SRC, 'screens/Home/Views/Download/index.tsx')).default

  console.log('== A. 空列表 ==')
  downloadAction.setList([])
  let r = TestRenderer.create(React.createElement(Download))
  await new Promise(res => setTimeout(res, 30))
  console.log('  渲染文本:', collectText(r.toJSON()).join(' | '))

  console.log('\n== B. 添加一个 waiting 任务 ==')
  const task = mkTask()
  downloadAction.setList([task])
  await new Promise(res => setTimeout(res, 30))
  console.log('  渲染文本:', collectText(r.toJSON()).join(' | '))
  console.log('  进度条宽度:', barWidths(r.toJSON()))

  console.log('\n== C. 进度推进到 42%（模拟 core 原地改 task 后 emit）==')
  task.progress = 42
  task.downloaded = Math.round(1024 * 1024 * 0.42)
  task.speed = '128 KB/s'
  task.status = 'run'
  task.statusText = '下载中'
  downloadAction.updateTask(task)
  await new Promise(res => setTimeout(res, 30))
  const textsC = collectText(r.toJSON())
  const widthsC = barWidths(r.toJSON())
  console.log('  渲染文本:', textsC.join(' | '))
  console.log('  进度条宽度:', widthsC)

  console.log('\n== D. 完成态 ==')
  task.progress = 100
  task.speed = ''
  task.isComplate = true
  task.status = 'completed'
  task.statusText = '下载完成'
  downloadAction.updateTask(task)
  await new Promise(res => setTimeout(res, 30))
  console.log('  渲染文本:', collectText(r.toJSON()).join(' | '))
  console.log('  进度条宽度:', barWidths(r.toJSON()))
  console.log('  出现"清除已完成"?', collectText(r.toJSON()).some(t => t.includes('清除已完成')))

  console.log('\n== E. 断言 ==')
  const okC = textsC.join('|')
  const checks = [
    ['进度文本含 42%', okC.includes('42%')],
    ['进度文本含 128 KB/s', okC.includes('128 KB/s')],
    ['状态文本为 下载中', okC.includes('下载中')],
    ['进度条宽度 42%', widthsC.includes('42%')],
    ['音质标签 320k', okC.includes('320k')],
    ['扩展名 mp3', okC.includes('mp3')],
  ]
  let fail = 0
  for (const [name, pass] of checks) { console.log(`  ${pass ? 'PASS' : 'FAIL'}  ${name}`); if (!pass) fail++ }
  process.exit(fail ? 1 : 0)
})()
