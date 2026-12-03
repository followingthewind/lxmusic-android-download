require('./hooks')
const path = require('path')
const Module = require('module')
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
  FlatList: ({ data, renderItem, ListEmptyComponent, keyExtractor }) => {
    if (!data || !data.length) return React.createElement('FlatList', null, ListEmptyComponent)
    return React.createElement('FlatList', null, data.map((it, i) => React.createElement('Row', { key: keyExtractor ? keyExtractor(it) : i }, renderItem({ item: it, index: i }))))
  },
}
const theme = {
  'c-font': '#000', 'c-font-label': '#888', 'c-primary': '#4daf7c', 'c-primary-font-active': '#3a8a5f',
  'c-button-background': '#4daf7c', 'c-primary-alpha-300': 'rgba(77,175,124,0.7)', 'c-primary-alpha-900': 'rgba(77,175,124,0.1)',
}
const messages = require(path.join(SRC, 'lang/zh-cn.json'))
const i18nT = (k, v) => {
  let m = messages[k] ?? `<<MISSING:${k}>>`
  if (v) for (const [kk, vv] of Object.entries(v)) m = m.split(`{${kk}}`).join(String(vv))
  return m
}

/* 真实 RNFS 桩：进度按 4 段推进 */
const jobs = new Map(); let seq = 1
const written = new Map()
const rnfs = {
  ExternalDirectoryPath: '/fake/ext', DocumentDirectoryPath: '/fake/doc',
  downloadFile(opts) {
    const jobId = seq++
    jobs.set(jobId, { stopped: false })
    const total = 1048576
    const steps = [0.1, 0.35, 0.7, 1]
    const p = new Promise((res, rej) => {
      let i = 0
      const tick = () => {
        const j = jobs.get(jobId)
        if (!j) return rej(new Error('gone'))
        if (j.stopped) return rej(new Error('stopped'))
        const f = steps[i++]
        opts.progress?.({ jobId, bytesWritten: Math.round(total * f), contentLength: total })
        if (i < steps.length) setTimeout(tick, 120)
        else { written.set(opts.toFile, 'AUDIO'); res({ jobId, statusCode: 200, bytesWritten: total }) }
      }
      setTimeout(tick, 40)
    })
    return { jobId, promise: p }
  },
  stopDownload(id) { const j = jobs.get(id); if (j) j.stopped = true },
}

rn.NativeModules = { UtilsModule: { reserveDownloadFile: async p => { if (written.has(p)) return false; written.set(p, ''); return true } } }
const setting = { 'download.fileName': '歌名 - 歌手', 'download.quality': '320k', 'download.path': '', 'download.saveLrc': false, 'list.addMusicLocationType': 'top' }
const stubs = {
  'react-native': rn,
  'react-native-fs': rnfs,
  '@/utils/fs': { existsFile: async p => written.has(p), mkdir: async() => {}, unlink: async p => { written.delete(p) }, writeFile: async() => {} },
  '@/store/setting/state': { __esModule: true, default: { setting } },
  '@/store/theme/hook': { useTheme: () => theme },
  '@/lang': { useI18n: () => i18nT },
  '@/components/common/Text': { __esModule: true, default: ({ children, ...r }) => React.createElement('Text', r, children) },
  '@/components/common/Icon': { __esModule: true, Icon: ({ name }) => React.createElement('Icon', { name }), default: ({ name }) => React.createElement('Icon', { name }) },
  '@/config/constant': { storageDataPrefix: { downloadList: '@download_list' } },
  '@/plugins/storage': { getData: async() => null, saveData: async() => {} },
  '@/utils/common': { filterFileName: n => n.replace(/[\\/:*?#"<>|]/g, ''), sizeFormate: s => `${(s / 1048576).toFixed(2)}MB` },
  '@/utils/tools': {
    createStyle: o => o, confirmDialog: async() => true,
    formatMusicName: (f, n, s) => f.replace('歌手', s).replace('歌名', n),
    toast: m => console.log('  [toast]', m),
    requestStoragePermission: async() => true,
  },
  '@/core/music/utils': {
    getAvailableQualities: m => Object.keys(m.meta._qualitys ?? {}).filter(q => global.lx.qualityList[m.source]?.includes(q)),
    getBatchDownloadQuality: q => q,
    TRY_QUALITYS_LIST: ['flac24bit', 'flac', '320k'],
    getPlayQuality: (q) => q,
  },
  './tags': {
    embedTags: async() => {},
    isEmbedSupported: (ext) => ['mp3', 'flac'].includes(String(ext).toLowerCase()),
  },
  '@/core/music/online': {
    getMusicUrl: async() => 'http://fake/a.mp3',
    getLyricInfo: async() => ({ lyric: '' }),
  },
}
const origLoad = Module._load
Module._load = function (req, parent, isMain) {
  if (req === './metadata') return { getDownloadMetadata: async info => ({ album: info.meta?.albumName }) }

  if (req == 'react') return React
  if (req == 'react/jsx-runtime') return require(path.join(RTR, 'node_modules/react/jsx-runtime'))
  if (Object.prototype.hasOwnProperty.call(stubs, req)) return stubs[req]
  return origLoad.call(this, req, parent, isMain)
}

const { createStateEventHub } = require(path.join(SRC, 'event/stateEvent.ts'))
global.state_event = createStateEventHub()
global.i18n = { t: i18nT }
global.lx = { qualityList: { kw: ['320k'] } }
global.requestAnimationFrame = cb => setTimeout(cb, 0)

const collect = (n, out = []) => {
  if (!n) return out
  if (typeof n == 'string') { out.push(n); return out }
  if (Array.isArray(n)) { n.forEach(x => collect(x, out)); return out }
  if (n.children) n.children.forEach(c => collect(c, out))
  return out
}
const barWidth = (n) => {
  const r = []
  const w = (x) => {
    if (!x) return
    if (Array.isArray(x)) return x.forEach(w)
    const s = x.props?.style
    if (s && typeof s == 'object' && !Array.isArray(s) && typeof s.width == 'string' && s.width.endsWith('%')) r.push(s.width)
    if (x.children) x.children.forEach(w)
  }
  w(n); return r[0]
}

;(async() => {
  const Download = require(path.join(SRC, 'screens/Home/Views/Download/index.tsx')).default
  const core = require(path.join(SRC, 'core/download/index.ts'))

  const r = require(path.join(RTR)).create(React.createElement(Download))
  await new Promise(s => setTimeout(s, 30))
  console.log('挂载后:', collect(r.toJSON()).join(' | '))

  console.log('\n== 真实 core 下载，按时间采样渲染 ==')
  void core.addTasks([{ id: 'm1', source: 'kw', name: '晴天', singer: '周杰伦', meta: { _qualitys: { '320k': {} } } }], '320k')

  const samples = []
  for (let i = 0; i < 12; i++) {
    await new Promise(s => setTimeout(s, 100))
    const txt = collect(r.toJSON()).join(' | ')
    const w = barWidth(r.toJSON())
    samples.push({ t: (i + 1) * 100, w, txt })
    console.log(`  ${String((i + 1) * 100).padStart(4)}ms  width=${String(w).padStart(8)}  ${txt.slice(0, 90)}`)
  }

  const widths = [...new Set(samples.map(s => s.w))]
  console.log('\n出现过的进度条宽度:', widths.join(' -> '))
  console.log(widths.length > 2 ? 'PASS 进度在页面上持续变化' : 'FAIL 进度冻结（复现了用户的问题）')
})()
