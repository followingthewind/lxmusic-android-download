// Real player buttons + shared hook + production core/list, ListEvent, list manager
// and persistence stack. Only React Native hosts and AsyncStorage I/O are adapted.
'use strict'
process.env.NODE_ENV = 'development'
const fs = require('node:fs')
const path = require('node:path')
const vm = require('node:vm')
const { EventEmitter } = require('node:events')
const { assert, tick, deferred, plain, song, listHarness, run } = require('./fix16_data_helpers')
const root = path.resolve(__dirname, '..')
const dependencyRoot = process.env.LX_TEST_DEPENDENCIES || root
const resolveDependency = name => require.resolve(name, { paths: [dependencyRoot] })
const ts = require(resolveDependency('typescript'))
const sourceRoot = process.env.LX_SOURCE_ROOT || path.join(root, 'src')
const baseline = path.resolve(__dirname, '../backup-before-player-favorite-20261206-001055/source')
const before = process.argv.includes('--before')
const only = process.argv.find(arg => arg.startsWith('--only='))?.slice(7)
const rendererPath = process.env.REACT_TEST_RENDERER_PATH || resolveDependency('react-test-renderer')
const React = require(require.resolve('react', { paths: [rendererPath] }))
const { create, act } = require(rendererPath)
const layouts = {
  portrait: 'screens/PlayDetail/Vertical/Player/components/MoreBtn/MusicAddBtn.tsx',
  landscape: 'screens/PlayDetail/Horizontal/MoreBtn/MusicAddBtn.tsx',
}
const RED = '#e53935'
const messages = JSON.parse(fs.readFileSync(path.join(sourceRoot, 'lang/zh-cn.json')))
function readSource(file) {
  const candidate = path.join(baseline, path.relative(root, file))
  return fs.readFileSync(before && fs.existsSync(candidate) ? candidate : file, 'utf8')
}
async function harness({ layout = 'portrait', initial = song('A'), favorites = [], addAt = 'top' } = {}) {
  const h = listHarness(), stateEvents = new EventEmitter(), appEvents = new EventEmitter()
  const player = { playMusicInfo: { musicInfo: initial, listId: 'playing-list', isTempPlay: false } }
  const setting = { setting: { 'list.addMusicLocationType': addAt } }
  const modalCalls = [], toasts = [], warnings = [], calls = [], cache = new Map()
  const queuedReads = []
  const LOVE = h.constants.LIST_IDS.LOVE
  await h.data.saveListMusics([{ id: LOVE, musics: favorites }])
  const normalPush = h.appUpdates.push
  h.appUpdates.push = function(ids) { const result = normalPush.call(this, ids); appEvents.emit('myListMusicUpdate', ids); return result }
  const core = {
    ...h.core,
    getListMusics(id) {
      calls.push(['read', id])
      const next = queuedReads.shift()
      return next ? next() : h.core.getListMusics(id)
    },
    async addListMusics(id, list, location) { calls.push(['add', id, list.map(info => info.id), location]); return h.core.addListMusics(id, list, location) },
    async removeListMusics(id, ids) { calls.push(['remove', id, ids]); return h.core.removeListMusics(id, ids) },
  }
  const host = name => ({ children, ...props }) => React.createElement(name, props, children)
  const modal = React.forwardRef((props, ref) => {
    React.useImperativeHandle(ref, () => ({ show(info) { modalCalls.push(info) } }))
    return null
  })
  const stubs = {
    react: React,
    'react/jsx-runtime': require(require.resolve('react/jsx-runtime', { paths: [rendererPath] })),
    'react-native': { TouchableOpacity: host('TouchableOpacity') },
    '@/components/common/Icon': { Icon: host('Icon') },
    '@/components/MusicAddModal': { __esModule: true, default: modal },
    '@/config/constant': h.constants,
    '@/core/list': core,
    '@/store/player/state': { __esModule: true, default: player },
    '@/store/setting/state': { __esModule: true, default: setting },
    '@/store/theme/hook': { useTheme: () => ({ 'c-font-label': '#777777' }) },
    '@/utils/pixelRatio': { scaleSizeW: value => value },
    '@/utils/tools': { createStyle: value => value, toast: text => toasts.push(text) },
    '@/lang': { useI18n: () => (key, params) => {
      assert(key in messages, 'Missing translation: ' + key)
      let text = messages[key]
      for (const [name, value] of Object.entries(params || {})) text = text.replace('{' + name + '}', value)
      return text
    } },
  }
  function load(file) {
    if (Object.hasOwn(stubs, file)) return stubs[file]
    if (!path.isAbsolute(file)) throw Error('Unexpected import: ' + file)
    file = [file, file + '.ts', file + '.tsx'].find(candidate => fs.existsSync(candidate))
    assert(file, 'Missing source')
    if (cache.has(file)) return cache.get(file)
    const module = { exports: {} }; cache.set(file, module.exports)
    const code = ts.transpileModule(readSource(file), { fileName: file, reportDiagnostics: true, compilerOptions: { target: ts.ScriptTarget.ES2020, module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX, esModuleInterop: true } })
    assert.equal(code.diagnostics.length, 0)
    vm.runInNewContext(code.outputText, {
      exports: module.exports, module, console: { warn: (...args) => warnings.push(args) },
      global: { state_event: stateEvents, app_event: appEvents },
      require: id => load(id.startsWith('.') ? path.resolve(path.dirname(file), id) : id),
    }, { filename: file })
    return module.exports
  }
  const types = (layout === 'both' ? ['portrait', 'landscape'] : [layout]).map(name => load(path.join(sourceRoot, layouts[name])).default)
  let tree
  act(() => { tree = create(React.createElement(React.Fragment, null, ...types.map((Type, key) => React.createElement(Type, { key })))) })
  const flush = async() => { await act(async() => { for (let i = 0; i < 12; i++) await tick() }) }
  const buttons = () => tree.root.findAllByType('TouchableOpacity')
  const colors = () => tree.root.findAllByType('Icon').map(icon => icon.props.color)
  const iconNames = () => tree.root.findAllByType('Icon').map(icon => icon.props.name)
  const tap = (index = 0) => act(() => buttons()[index].props.onPress())
  const switchSong = musicInfo => act(() => { player.playMusicInfo = { musicInfo, listId: 'next-list', isTempPlay: false }; stateEvents.emit('playMusicInfoChanged', player.playMusicInfo) })
  const unmount = () => act(() => tree.unmount())
  const rows = async() => plain(await h.data.getListMusics(LOVE))
  await flush()
  return { ...h, LOVE, core, player, modalCalls, calls, toasts, warnings, queuedReads, stateEvents, appEvents, tree, buttons, colors, iconNames, tap, flush, switchSong, unmount, rows }
}
function longGesture(props) {
  // Drive the actual installed RN Pressability state machine through long-press
  // detection and release, so release cannot accidentally invoke onPress.
  const file = path.join(path.dirname(resolveDependency('react-native/package.json')), 'Libraries/Pressability/Pressability.js')
  const babel = require(resolveDependency('@babel/core'))
  const output = babel.transformSync(fs.readFileSync(file, 'utf8'), { filename: file, babelrc: false, configFile: false, presets: [resolveDependency('@react-native/babel-preset')] }).code
  const module = { exports: {} }
  const dependencies = {
    '../Components/Sound/SoundManager': { playTouchSound() {} },
    '../ReactNative/ReactNativeFeatureFlags': {}, '../ReactNative/UIManager': {},
    '../StyleSheet/Rect': { normalizeRect: value => value },
    '../Utilities/Platform': { OS: 'android' }, './HoverState': { isHoverEnabled: () => false },
    './PressabilityPerformanceEventEmitter.js': { emitEvent() {} },
    invariant: require(resolveDependency('invariant')), react: React,
  }
  vm.runInNewContext(output, { exports: module.exports, module, __DEV__: false, setTimeout, clearTimeout, performance, require: id => {
    if (id.startsWith('@babel/runtime/')) return require(resolveDependency(id))
    assert(id in dependencies, id); return dependencies[id]
  } }, { filename: file })
  const instance = new module.exports.default({ ...props, android_disableSound: true })
  instance._touchState = 'RESPONDER_ACTIVE_PRESS_IN'; instance._responderID = 1
  const event = { nativeEvent: { timestamp: 1, pageX: 0, pageY: 0 } }
  act(() => { instance._receiveSignal('LONG_PRESS_DETECTED', event); instance._receiveSignal('RESPONDER_RELEASE', event) })
  instance.reset()
}
const cases = []
for (const layout of ['portrait', 'landscape']) {
  cases.push([layout + '-tap', async() => {
    const h = await harness({ layout, favorites: [song('other')], addAt: 'bottom' })
    assert.equal(h.colors()[0], '#777777')
    assert.equal(h.iconNames()[0], 'heart-outline')
    h.tap(); await h.flush()
    assert.equal(h.colors()[0], RED)
    assert.equal(h.iconNames()[0], 'heart-filled')
    assert.deepEqual((await h.rows()).map(info => info.id), ['wy_other', 'wy_A'])
    assert.equal(h.calls.filter(call => call[0] === 'add').length, 1)
    assert.equal(h.modalCalls.length, 0)
    h.tap(); await h.flush()
    assert.equal(h.colors()[0], '#777777')
    assert.equal(h.iconNames()[0], 'heart-outline')
    assert.deepEqual((await h.rows()).map(info => info.id), ['wy_other'])
    assert.equal(h.calls.filter(call => call[0] === 'remove').length, 1)
    h.unmount()
  }])
  cases.push([layout + '-long-press', async() => {
    const h = await harness({ layout })
    assert.equal(typeof h.buttons()[0].props.onLongPress, 'function')
    longGesture(h.buttons()[0].props); await h.flush()
    assert.equal(h.modalCalls.length, 1)
    assert.equal(h.modalCalls[0].musicInfo.id, 'wy_A')
    assert.equal(h.modalCalls[0].listId, 'playing-list')
    assert.equal(h.modalCalls[0].isMove, false)
    assert.equal(h.calls.filter(call => ['add', 'remove'].includes(call[0])).length, 0)
    assert.notEqual(h.colors()[0], RED)
    h.unmount()
  }])
}
cases.push(['existing-favorites-song-switch-and-no-song', async() => {
  const h = await harness({ favorites: [song('A')] })
  assert.equal(h.colors()[0], RED)
  h.switchSong(song('B')); await h.flush(); assert.notEqual(h.colors()[0], RED)
  h.switchSong(song('A')); await h.flush(); assert.equal(h.colors()[0], RED)
  h.switchSong(null); await h.flush(); h.tap(); longGesture(h.buttons()[0].props); await h.flush()
  assert.notEqual(h.colors()[0], RED); assert.equal(h.modalCalls.length, 0)
  assert.equal(h.calls.filter(call => ['add', 'remove'].includes(call[0])).length, 0)
  h.unmount()
}])
cases.push(['external-list-add-remove-clear-and-both-orientations', async() => {
  const h = await harness({ layout: 'both' })
  await h.core.addListMusics(h.LOVE, [song('A')], 'top'); await h.flush()
  assert.deepEqual(h.colors(), [RED, RED])
  await h.core.removeListMusics(h.LOVE, ['wy_A']); await h.flush()
  assert(h.colors().every(color => color !== RED))
  h.tap(1); await h.flush(); assert.deepEqual(h.colors(), [RED, RED])
  await h.core.clearListMusics([h.LOVE]); await h.flush()
  assert(h.colors().every(color => color !== RED))
  h.unmount()
}])
cases.push(['downloaded-song-unwrap-and-original-chooser', async() => {
  const musicInfo = song('downloaded')
  const h = await harness({ initial: { id: 'download-task', progress: 1, metadata: { musicInfo } } })
  h.tap(); await h.flush(); assert.equal(h.colors()[0], RED)
  assert.deepEqual((await h.rows()).map(info => info.id), ['wy_downloaded'])
  longGesture(h.buttons()[0].props); await h.flush()
  assert.equal(h.modalCalls.length, 1); assert.deepEqual(plain(h.modalCalls[0].musicInfo), musicInfo)
  assert.equal(h.colors()[0], RED); h.unmount()
}])
cases.push(['rapid-double-tap-and-orientation-change-share-pending-guard', async() => {
  const h = await harness({ layout: 'both' }); const gate = deferred()
  h.queuedReads.push(() => gate.promise)
  h.tap(0); h.tap(1); await h.flush()
  gate.resolve([]); await h.flush()
  assert.equal(h.calls.filter(call => call[0] === 'add').length, 1)
  assert.deepEqual((await h.rows()).map(info => info.id), ['wy_A'])
  assert.deepEqual(h.colors(), [RED, RED]); h.unmount()
}])
cases.push(['gesture-captures-song-and-serializes-new-song-write', async() => {
  const h = await harness(); const gate = deferred()
  h.queuedReads.push(() => gate.promise); h.tap(); await h.flush()
  h.switchSong(song('B')); await h.flush(); h.tap(); await h.flush()
  gate.resolve([]); await h.flush()
  assert.deepEqual((await h.rows()).map(info => info.id), ['wy_B', 'wy_A'])
  assert.equal(h.colors()[0], RED)
  assert.deepEqual(plain(h.calls.filter(call => call[0] === 'add').map(call => call[2])), [['wy_A'], ['wy_B']])
  h.unmount()
}])
cases.push(['stale-favorite-read-cannot-color-next-song', async() => {
  const h = await harness(); const old = deferred()
  h.queuedReads.push(() => old.promise); h.appEvents.emit('myListMusicUpdate', [h.LOVE]); await h.flush()
  h.switchSong(song('B')); await h.flush()
  old.resolve([song('A')]); await h.flush()
  assert.notEqual(h.colors()[0], RED); h.unmount()
}])
cases.push(['read-failure-surfaces-localized-error-and-allows-retry', async() => {
  const h = await harness()
  h.queuedReads.push(() => Promise.reject(Error('injected favorite read failure')))
  h.tap(); await h.flush()
  assert.equal(h.toasts.length, 1); assert(h.toasts[0].includes('我的收藏'))
  assert.deepEqual(await h.rows(), []); assert.notEqual(h.colors()[0], RED)
  h.tap(); await h.flush(); assert.equal(h.colors()[0], RED)
  assert.deepEqual((await h.rows()).map(info => info.id), ['wy_A']); h.unmount()
}])
cases.push(['unmount-cleans-listeners-and-rejects-late-read', async() => {
  const h = await harness(); const gate = deferred()
  h.queuedReads.push(() => gate.promise); h.appEvents.emit('myListMusicUpdate', [h.LOVE]); await h.flush()
  assert.equal(h.stateEvents.listenerCount('playMusicInfoChanged'), 1)
  assert.equal(h.appEvents.listenerCount('myListMusicUpdate'), 1)
  h.unmount(); gate.resolve([song('A')]); await h.flush()
  assert.equal(h.stateEvents.listenerCount('playMusicInfoChanged'), 0)
  assert.equal(h.appEvents.listenerCount('myListMusicUpdate'), 0)
}])
run(only ? cases.filter(([name]) => name === only) : cases)
