process.env.NODE_ENV = 'development'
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
let latestDialogProps
const Dialog = React.forwardRef((props, ref) => {
  latestDialogProps = props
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


const assert = require('assert')
const { act, create } = require(RTR)
const probes = []
stubs['@/core/music/qualitySupplement'].supplementQuality = async(songs, source, isCurrent) => {
  await new Promise((resolve,reject) => probes.push({songs,source,isCurrent,resolve,reject}))
  if (isCurrent()) for (const song of songs) song.meta._qualitys.master = {}
}
global.lx.qualityList.wy = ['128k','flac24bit','master']
global.lx.qualityList.tx = ['128k','master']
const song=(id,source='wy')=>({id,source,name:id,singer:'S',meta:{songId:id,id,_qualitys:{'128k':{}}}})
const wait=()=>new Promise(resolve=>setImmediate(resolve))
;(async()=>{
 const C=require(path.join(SRC,'components/DownloadModal/index.tsx')).default
 const ref=React.createRef();let tree
 await act(async()=>{tree=create(React.createElement(C,{ref}))})
 const texts=()=>collect(tree.toJSON()).join('|')
 await act(async()=>{ref.current.show([song('a'),song('b','tx')]);await wait()})
 assert.equal(probes.length,2);assert(texts().includes('加载中'));assert(!texts().includes('母带'));assert(!texts().includes('开始下载'))
 await act(async()=>{probes[0].resolve();await wait()})
 assert(texts().includes('加载中'));assert(!texts().includes('母带'))
 await act(async()=>{probes[1].resolve();await wait()})
 assert(!texts().includes('加载中'));assert(texts().includes('母带'));assert(texts().includes('128k'))
 console.log('PASS batch dialog hides all quality options until every source completes')
 await act(async()=>{ref.current.show([song('old')]);await wait();ref.current.show([song('new')]);await wait()})
 assert(!probes[2].isCurrent());assert(probes[3].isCurrent())
 await act(async()=>{probes[2].resolve();await wait()});assert(texts().includes('加载中'));assert(!texts().includes('母带'))
 await act(async()=>{probes[3].resolve();await wait()});assert(texts().includes('new'));assert(texts().includes('母带'))
 console.log('PASS reopened dialog cannot show stale options or old song results')
 await act(async()=>{ref.current.show([song('closed')]);await wait();latestDialogProps.onHide();await wait()})
 assert(!probes[4].isCurrent())
 await act(async()=>{probes[4].resolve();await wait()});assert(!texts().includes('母带'))
 console.log('PASS close invalidates pending quality and leaves no options')
 await act(async()=>{ref.current.show([song('failed')]);await wait();probes[5].reject(Error('offline'));await wait()})
 assert(!texts().includes('加载中'));assert(texts().includes('128k'));assert(!texts().includes('母带'))
 console.log('PASS failed request settles before showing existing qualities')
 await act(async()=>{ref.current.show([{id:'local',source:'local',name:'local',singer:'S',meta:{}}]);await wait()})
 assert(!texts().includes('加载中'));assert.equal(probes.length,6)
 console.log('PASS local file has no remote probe')
 await act(async()=>{ref.current.show([song('unmount')]);await wait();tree.unmount()})
 assert(!probes[6].isCurrent());probes[6].resolve();await wait()
 console.log('PASS unmount cancels outstanding completion')
})().catch(e=>{console.error(e);process.exitCode=1})
