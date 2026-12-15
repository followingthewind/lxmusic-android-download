// Exercise production TS modules with native I/O stubs; no device or network.
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const vm = require('node:vm')
const { EventEmitter } = require('node:events')
const ts = require(require.resolve('typescript', { paths: [process.env.LX_TEST_DEPENDENCIES || path.resolve(__dirname, '..')] }))
const root = path.resolve(__dirname, '../src')
const plain = x => JSON.parse(JSON.stringify(x))
const defer = () => { let resolve, reject; const promise = new Promise((a, b) => { resolve = a; reject = b }); return { promise, resolve, reject } }
const flush = async() => { for (let i = 0; i < 20; i++) await Promise.resolve() }
let groups = 0
function harness() {
  const cache = new Map(), events = new EventEmitter(), stateEvents = new EventEmitter()
  const player = { musicInfo: { id: 'A', name: 'Song A', singer: 'Singer', album: 'Album', lrc: '[00:01.00]first\n[00:02.00]second' }, playMusicInfo: {}, isPlay: true, lastLyric: undefined }
  const settings = { setting: { 'player.isShowBluetoothLyric': false, 'player.isShowBluetoothFullLyric': false, 'player.isShowCarWithLyric': false, 'player.playbackRate': 1 } }
  const sent = [], remoteCalls = [], plays = [], lineListeners = [], nativeLineListeners = []
  let remoteImpl = async() => {}, nextState, nextPosition
  const native = {
    setLyric: async(...args) => { native.lyrics.push(args) }, lyrics: [],
    setSendLyricTextEvent: async flag => { remoteCalls.push(flag) },
    play: async position => { plays.push(position) },
  }
  const trackPlayer = {
    getState: async() => nextState ? nextState.promise : 2,
    updateNowPlayingMetadata: async data => sent.push(plain(data)),
  }
  const timers = new Map(); let timerId = 0
  const stubs = {
    '@/store/player/state': { default: player }, '@/store/setting/state': { default: settings },
    '@/core/player/playInfo': { setLastLyric: line => { player.lastLyric = line } },
    '@/plugins/player/utils': { updateNowPlayingTitles: async data => sent.push(plain(data)) },
    '@/plugins/lyric': { init: async() => {}, setLyric() {}, play() {}, pause() {}, setPlaybackRate() {}, toggleTranslation() {}, toggleRoma() {} },
    '@/core/desktopLyric': {
      playDesktopLyric: async position => plays.push(position), setDesktopLyric: async() => {}, pauseDesktopLyric: async() => {}, setDesktopLyricPlaybackRate: async() => {}, toggleDesktopLyricTranslation: async() => {}, toggleDesktopLyricRoma: async() => {},
      onDesktopLyricPositionChange: () => () => {}, showDesktopLyric: async() => {},
      onLyricLinePlay: cb => { lineListeners.push(cb); return () => {} },
      showRemoteLyric: async flag => { remoteCalls.push(flag); return remoteImpl(flag) },
    },
    '@/core/common': { updateSetting: patch => { Object.assign(settings.setting, patch); stateEvents.emit('configUpdated', Object.keys(patch), settings.setting) } },
    '@/plugins/player': { getPosition: async() => nextPosition ? nextPosition.promise : 1.5 },
    '@/utils/simplify-chinese-main': { tranditionalize: text => text },
    '@/config': { defaultUrl: '/placeholder.mp3' },
    'react-native-track-player': { default: trackPlayer, State: { Playing: 2 } },
    'react-native-background-timer': { default: { setTimeout(cb) { const id = ++timerId; timers.set(id, cb); return id }, clearTimeout(id) { timers.delete(id) } } },
    'react-native': { NativeModules: { LyricModule: native }, NativeEventEmitter: class { addListener(name, cb) { nativeLineListeners.push(cb); return { remove() {} } } } },
  }
  function load(name) {
    if (name in stubs) { const value = stubs[name]; return value.default ? { __esModule: true, ...value } : value }
    const base = name.startsWith('@/') ? path.join(root, name.slice(2)) : name
    const file = [base, base + '.ts', base + '.tsx', path.join(base, 'index.ts')].find(p => fs.existsSync(p) && fs.statSync(p).isFile())
    assert(file, 'Unknown production module ' + name)
    if (cache.has(file)) return cache.get(file)
    const exports = {}; cache.set(file, exports)
    const code = ts.transpileModule(fs.readFileSync(file, 'utf8'), { fileName: file, compilerOptions: { target: ts.ScriptTarget.ES2020, module: ts.ModuleKind.CommonJS, esModuleInterop: true } }).outputText
    vm.runInNewContext(code, { exports, console, setTimeout, clearTimeout, global: { app_event: events, state_event: stateEvents, lx: { gettingUrlId: '' } }, require: id => load(id.startsWith('.') ? path.resolve(path.dirname(file), id) : id) }, { filename: file })
    return exports
  }
  return { load, player, settings, sent, remoteCalls, events, stateEvents, plays, lineListeners, nativeLineListeners, native, timers,
    patch: patch => stubs['@/core/common'].updateSetting(patch), remote: fn => { remoteImpl = fn }, slowState: () => { nextState = defer(); return nextState },
    realDesktop: () => { delete stubs['@/core/desktopLyric'] }, slowPosition: () => { nextPosition = defer(); return nextPosition } }
}
async function test(name, fn) { await fn(); groups++; console.log('PASS ' + name) }
;(async() => {
  await test('metadata disabled, identity mismatch, empty lyrics and available lyrics', async() => {
    const h = harness(), { getCarWithMetadata: get } = h.load('@/plugins/player/carWith')
    assert.deepEqual(plain(get('A', 'first')), { carWithLyric: '', carWithLyricLine: '' })
    h.patch({ 'player.isShowCarWithLyric': true })
    assert.equal(get('A', 'first').carWithLyricLine, 'first')
    assert.equal(get('B', 'old').carWithLyric, '')
    assert.equal(get('A', 'old', '').carWithLyricLine, '')
    assert.equal(get('A', 'old', '  ').carWithLyricLine, '')
  })
  await test('CarWith publishes full LRC and line with real title, Bluetooth remains independent', async() => {
    const h = harness(), { publishRemoteLyric: publish } = h.load('@/core/remoteLyric')
    h.patch({ 'player.isShowCarWithLyric': true })
    await publish('first')
    assert.deepEqual(h.sent.at(-1), { musicId: 'A', title: 'Song A', artist: 'Singer', album: 'Album', lyric: '', carWithLyric: h.player.musicInfo.lrc, carWithLyricLine: 'first' })
    h.patch({ 'player.isShowBluetoothLyric': true })
    await publish('second'); assert.equal(h.sent.at(-1).title, 'Song A')
    h.patch({ 'player.isShowCarWithLyric': false })
    await publish('second'); assert.equal(h.sent.at(-1).title, 'second'); assert.equal(h.sent.at(-1).carWithLyric, '')
    h.patch({ 'player.isShowBluetoothFullLyric': true })
    await publish('first'); assert.equal(h.sent.at(-1).lyric, h.player.musicInfo.lrc)
  })
  await test('disable, stop and no-lyric paths explicitly clear both CarWith fields', async() => {
    const h = harness(), { publishRemoteLyric: publish } = h.load('@/core/remoteLyric')
    h.patch({ 'player.isShowCarWithLyric': true }); await publish('first'); await publish(undefined, '')
    assert.equal(h.sent.at(-1).carWithLyric, ''); assert.equal(h.sent.at(-1).carWithLyricLine, '')
    h.patch({ 'player.isShowCarWithLyric': false }); await publish('late')
    assert.equal(h.sent.at(-1).title, 'Song A'); assert.equal(h.player.lastLyric, undefined)
    h.patch({ 'player.isShowCarWithLyric': true }); h.player.musicInfo = { ...h.player.musicInfo, id: 'B', lrc: '' }
    await publish('late'); assert.equal(h.sent.at(-1).musicId, 'B'); assert.equal(h.sent.at(-1).carWithLyricLine, '')
  })
  await test('stop clear survives native empty-line events and subsequent full-metadata refresh', async() => {
    const h = harness(), api = h.load('@/core/remoteLyric')
    h.patch({ 'player.isShowCarWithLyric': true, 'player.isShowBluetoothFullLyric': true })
    await h.load('@/core/lyric').stop(); await flush()
    await api.publishRemoteLyric(undefined)
    assert.equal(h.sent.at(-1).carWithLyric, ''); assert.equal(h.sent.at(-1).lyric, '')
    h.load('@/plugins/player/playList').delayUpdateMusicInfo(h.player.musicInfo); await flush()
    assert.equal(h.sent.at(-1).carWithLyric, ''); assert.equal(h.sent.at(-1).lyric, '')
    await h.load('@/core/lyric').setLyric(); await flush()
    assert.equal(h.sent.at(-1).carWithLyric, h.player.musicInfo.lrc)
    h.player.playMusicInfo = {}; assert.equal(h.load('@/plugins/player/carWith').getRemoteLyricSnapshot('A'), h.player.musicInfo.lrc)
  })
  await test('shared line producer remains active while either CarWith or Bluetooth is enabled', async() => {
    const h = harness(); await h.load('@/core/init/player/lyric').default(h.settings.setting)
    h.patch({ 'player.isShowCarWithLyric': true }); await flush(); assert.equal(h.remoteCalls.at(-1), true)
    h.lineListeners[0]({ text: 'first' }); await flush(); assert.equal(h.sent.at(-1).carWithLyricLine, 'first')
    h.patch({ 'player.isShowBluetoothLyric': true }); await flush()
    h.patch({ 'player.isShowCarWithLyric': false }); await flush(); assert.equal(h.remoteCalls.at(-1), true)
    h.patch({ 'player.isShowBluetoothLyric': false }); await flush(); assert.equal(h.remoteCalls.at(-1), false)
    const before = h.sent.length; h.lineListeners[0]({ text: 'late' }); await flush(); assert.equal(h.sent.length, before)
  })
  await test('rapid settings changes serialize native enable/disable and preserve the latest value', async() => {
    const h = harness(); await h.load('@/core/init/player/lyric').default(h.settings.setting)
    const pending = defer(); let block = true
    h.remote(async flag => { if (flag && block) { block = false; await pending.promise } })
    h.patch({ 'player.isShowCarWithLyric': true }); await flush()
    h.patch({ 'player.isShowCarWithLyric': false }); h.patch({ 'player.isShowBluetoothLyric': true })
    pending.resolve(); await flush(); assert.equal(h.remoteCalls.at(-1), true)
    assert.equal(h.settings.setting['player.isShowBluetoothLyric'], true)
    assert.equal(h.sent.at(-1).carWithLyric, '')
    h.patch({ 'player.isShowBluetoothLyric': false }); await flush(); assert.equal(h.remoteCalls.at(-1), false)
  })
  await test('native setup failure resets remote switches and later enable can recover', async() => {
    const h = harness(); await h.load('@/core/init/player/lyric').default(h.settings.setting)
    h.remote(async flag => { if (flag) throw Error('injected native failure') })
    h.patch({ 'player.isShowCarWithLyric': true }); await flush(); assert.equal(h.settings.setting['player.isShowCarWithLyric'], false)
    h.remote(async() => {}); h.patch({ 'player.isShowCarWithLyric': true }); await flush(); assert.equal(h.remoteCalls.at(-1), true)
  })
  await test('native lyric revisions reject delayed old-song and missing-token line events', async() => {
    const h = harness(), api = h.load('@/utils/nativeModules/lyricDesktop'), received = []
    api.onLyricLinePlay(event => received.push(event.text))
    await api.setLyric('old', '', ''); const old = h.native.lyrics.at(-1)[3]
    await api.setLyric('new', '', ''); const current = h.native.lyrics.at(-1)[3]
    h.nativeLineListeners[0]({ revision: old, text: 'old' }); h.nativeLineListeners[0]({ text: 'missing' })
    h.nativeLineListeners[0]({ revision: current, text: 'new' }); assert.deepEqual(received, ['new'])
  })
  await test('delayed full metadata cannot restore a previous song after switching', async() => {
    const h = harness(), api = h.load('@/plugins/player/playList')
    h.patch({ 'player.isShowCarWithLyric': true }); h.player.lastLyric = 'first'
    const state = h.slowState(); api.delayUpdateMusicInfo(h.player.musicInfo); await flush()
    h.player.musicInfo = { ...h.player.musicInfo, id: 'B', name: 'Song B', lrc: '' }; h.player.playMusicInfo = {}
    state.resolve(2); await flush(); assert.equal(h.sent.length, 0)
  })
  await test('current full metadata includes dedicated lyrics and retains real song title', async() => {
    const h = harness(), api = h.load('@/plugins/player/playList')
    h.patch({ 'player.isShowCarWithLyric': true, 'player.isShowBluetoothLyric': true }); h.player.lastLyric = 'first'
    api.delayUpdateMusicInfo(h.player.musicInfo); await flush()
    assert.equal(h.sent.at(-1).title, 'Song A'); assert.equal(h.sent.at(-1).carWithLyricLine, 'first')
    assert.equal(h.sent.at(-1).carWithLyric, h.player.musicInfo.lrc)
  })
  await test('slow position reads cannot restart native lyrics after disable or song change', async() => {
    for (const change of ['disable', 'song']) {
      const h = harness(); h.realDesktop(); h.patch({ 'player.isShowCarWithLyric': true })
      const gate = h.slowPosition(), api = h.load('@/core/desktopLyric')
      await api.showRemoteLyric(true)
      if (change === 'disable') h.patch({ 'player.isShowCarWithLyric': false })
      else { h.player.musicInfo = { ...h.player.musicInfo, id: 'B' }; h.player.playMusicInfo = {} }
      gate.resolve(1.5); await flush(); assert.equal(h.plays.length, 0)
    }
    const h = harness(); h.realDesktop(); h.patch({ 'player.isShowCarWithLyric': true })
    await h.load('@/core/desktopLyric').showRemoteLyric(true); await flush(); assert.deepEqual(h.plays, [1500])
  })
  await test('CarWith and Bluetooth setting changes reuse the active lyric clock and preserve the current line', async() => {
    const h = harness()
    h.patch({ 'player.isShowCarWithLyric': true })
    await h.load('@/core/init/player/lyric').default(h.settings.setting)
    assert.deepEqual(h.remoteCalls, [true])
    h.lineListeners[0]({ text: 'first' }); await flush()
    h.patch({ 'player.isShowBluetoothFullLyric': true }); await flush()
    assert.deepEqual(h.remoteCalls, [true], 'full-LRC metadata switch must not reload the running lyric clock')
    assert.equal(h.sent.at(-1).carWithLyricLine, 'first')
    assert.equal(h.sent.at(-1).lyric, h.player.musicInfo.lrc)
    h.patch({ 'player.isShowBluetoothLyric': true }); await flush()
    h.patch({ 'player.isShowCarWithLyric': false }); await flush()
    assert.deepEqual(h.remoteCalls, [true], 'Bluetooth still owns the same running producer')
    assert.equal(h.sent.at(-1).title, 'first')
    assert.equal(h.sent.at(-1).carWithLyric, '')
    h.patch({ 'player.isShowCarWithLyric': true }); await flush()
    assert.equal(h.sent.at(-1).title, 'Song A')
    assert.equal(h.sent.at(-1).carWithLyricLine, 'first')
    h.patch({ 'player.isShowBluetoothLyric': false }); await flush()
    h.patch({ 'player.isShowCarWithLyric': false }); await flush()
    assert.deepEqual(h.remoteCalls, [true, false], 'only a producer enable/disable transition needs native setup')
    assert.equal(h.sent.at(-1).carWithLyric, '')
  })
  console.log(`PASS ${groups}/${groups} CarWith production logic groups`)
})().catch(error => { console.error(error); process.exitCode = 1 })
