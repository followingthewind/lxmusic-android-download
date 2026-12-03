// Offline regression suite: node lxwork/verify/quality_request_races.js
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const vm = require('node:vm')
const ts = require('../src/node_modules/typescript')
const root = path.resolve(__dirname, '../src/src')
const tick = () => new Promise(resolve => setImmediate(resolve))
const deferred = () => { let resolve, reject; const promise = new Promise((a, b) => { resolve = a; reject = b }); return { promise, resolve, reject } }
function load(file, stubs, globals = {}, content) {
  const code = ts.transpileModule(content ?? fs.readFileSync(path.join(root, file), 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020, jsx: ts.JsxEmit.ReactJSX }, fileName: file,
  }).outputText
  const exports = {}
  vm.runInNewContext(code, {
    exports, require(name) { if (!(name in stubs)) throw Error('Unstubbed import: ' + name); return stubs[name] },
    console: { log() {} }, global: { app_event: { musicInfoUpdate() {} } }, ...globals,
  }, { filename: file })
  return exports
}
const song = (id, source = 'wy') => ({ id: `${source}_${id}`, source, name: String(id), singer: 'test', meta: { songId: id, id, hash: String(id), _qualitys: {}, qualitys: [] } })
const quality = { _types: { master: { size: '100MB' } } }
async function qualityTests() {
  let now = 0, calls = [], active = 0, peak = 0, fail = false, empty = false, gate
  const events = []
  const batch = async(ids, source) => {
    calls.push({ ids: [...ids], source }); active += source === 'wy' ? ids.length : 1; peak = Math.max(peak, active)
    try {
      if (gate) await gate.promise
      if (fail) throw Error('offline failure')
      return Object.fromEntries(ids.map(id => [id, empty ? { _types: {} } : quality]))
    } finally { active -= source === 'wy' ? ids.length : 1 }
  }
  const { supplementQuality: probe } = load('core/music/qualitySupplement.ts', {
    '@/utils/musicSdk/wy/quality_detail': { getBatchMusicQualityInfo: ids => batch(ids, 'wy') },
    '@/utils/musicSdk/tx/quality_detail': { getBatchMusicQualityInfo: items => ({ promise: batch(items.map(i => i.id), 'tx') }) },
    '@/utils/musicSdk/kg/quality_detail': { getBatchMusicQualityInfo: ids => ({ promise: batch(ids, 'kg') }) },
  }, { Date: { now: () => now }, global: { app_event: { musicInfoUpdate: item => events.push(item) } } })
  gate = deferred()
  const a = song(1), b = song('1'), c = song(1), input = [a, a, b]
  const first = probe(input, 'wy'); input.splice(0)
  const second = probe([c, song(2)], 'wy')
  await tick(); assert.equal(calls.length, 1); assert.equal(calls[0].ids.length, 1)
  gate.resolve(); gate = null
  await Promise.all([first, second])
  assert.equal(calls.length, 2)
  for (const item of [a, b, c]) { assert(item.meta._qualitys.master); assert.equal(item.meta.qualitys.length, 1); assert.equal(events.filter(e => e === item).length, 1) }
  const cached = song(1); await probe([cached], 'wy'); assert(cached.meta._qualitys.master); assert.equal(calls.length, 2)
  await probe([cached], 'wy'); assert.equal(events.filter(e => e === cached).length, 1)
  empty = true; await probe([song(3)], 'wy'); const count = calls.length
  await probe([song(3)], 'wy'); assert.equal(calls.length, count)
  now += 5 * 60 * 1000; await probe([song(3)], 'wy'); assert.equal(calls.length, count + 1)
  empty = false; fail = true; await probe([song(4)], 'tx'); const failed = calls.length
  fail = false; const retried = song(4, 'tx'); await probe([retried], 'tx'); assert.equal(calls.length, failed + 1); assert(retried.meta._qualitys.master)
  await probe([song(4, 'kg')], 'kg'); assert.equal(calls.at(-1).source, 'kg')
  peak = 0; gate = deferred()
  const many = Array.from({ length: 4 }, (_, group) => probe(Array.from({ length: 65 }, (_, i) => song(100 + group * 65 + i)), 'wy'))
  const qq = probe(Array.from({ length: 35 }, (_, i) => song(500 + i, 'tx')), 'tx')
  // Shorter foreground QQ request runs before the queued 65-song WY groups.
  await tick(); assert.equal(active, 1); assert.equal(calls.at(-1).source, 'tx'); assert.equal(calls.at(-1).ids.length, 30)
  gate.resolve(); gate = null; await Promise.all([...many, qq])
  assert(peak <= 30); assert(calls.every(call => call.ids.length <= 30))
  const txCalls = calls.filter(call => call.source === 'tx' && call.ids[0] >= 500)
  assert.equal(txCalls.length, 2); assert.equal(txCalls[0].ids.length, 30)
  now += 5 * 60 * 1000
  await probe([song(9000)], 'wy')
  await probe(Array.from({ length: 1000 }, (_, i) => song(10000 + i)), 'wy')
  const full = calls.length; await probe([song(9000)], 'wy'); assert.equal(calls.length, full + 1)
  console.log('PASS quality: dedup, every instance, snapshot, inflight, TTL/empty/LRU, failure retry, source isolation, global <=30, batched tx/kg')
}
async function searchTests() {
  const fresh = () => ({ key: '', list: [], limit: 30, page: 0 })
  const state = { sources: ['all', 'wy', 'tx'], listInfos: { all: fresh(), wy: fresh(), tx: fresh() }, maxPages: {} }
  let requests = [], probes = [], probeGate
  // Exercise the real store accumulator and SDK format converter as well.
  const utilsText = fs.readFileSync(path.join(root, 'utils/index.ts'), 'utf8')
  const converterStart = utilsText.indexOf('export const toNewMusicInfo =')
  const converterEnd = utilsText.indexOf('\nexport ', converterStart + 1)
  const dedupStart = utilsText.indexOf('export const deduplicationList =')
  const dedupEnd = utilsText.indexOf('\nexport ', dedupStart + 1)
  const utils = load('utils/index.ts', {}, {}, utilsText.slice(converterStart, converterEnd) + utilsText.slice(dedupStart, dedupEnd))
  const actions = load('store/search/music/action.ts', {
    './state': { default: state }, '@/utils': utils,
    '@/utils/common': { sortInsert: (arr, item) => arr.push(item), similar: () => 1, arrPush: (arr, items) => arr.push(...items) },
  }).default
  const sdk = Object.fromEntries(['wy', 'tx'].map(source => [source, { musicSearch: { search(text, page) { const d = deferred(); requests.push({ source, text, page, ...d }); return d.promise } } }]))
  const { search, clearListInfo } = load('core/search/music.ts', {
    '@/store/search/music/state': { default: state }, '@/store/search/music/action': { default: actions }, '@/utils/musicSdk': { default: sdk },
    '@/core/music/qualitySupplement': { supplementQuality: async(list, source) => { probes.push({ list: [...list], source }); if (probeGate) await probeGate.promise } },
  })
  const reply = (request, list) => request.resolve({ list: list.map(item => ({ songmid: item.meta.songId, songId: item.meta.id, hash: item.meta.hash, source: item.source, name: item.name, singer: item.singer, types: [], _types: {} })), source: request.source, allPage: 10, total: 100, limit: 30 })
  let p = search('page', 1, 'wy'); reply(requests.at(-1), [song(1)]); await p
  p = search('page', 2, 'wy'); reply(requests.at(-1), [song(1), song(2), song(2)]); assert.equal((await p).length, 2); assert.equal(probes.at(-1).list.length, 1); assert.equal(probes.at(-1).list[0].id, 'wy_2')
  const before = probes.length; await search('page', 2, 'wy'); assert.equal(probes.length, before)
  p = search('aggregate', 1, 'all'); for (const req of requests.slice(-2)) reply(req, [song(10, req.source)]); await p
  const start = probes.length
  p = search('aggregate', 2, 'all'); for (const req of requests.slice(-2)) reply(req, [song(11, req.source)]); assert.equal((await p).length, 4); assert(probes.slice(start).every(probe => probe.list.length === 1 && probe.list[0].meta.songId === 11))
  // A -> B -> A: equal text/page cannot revive the oldest generation.
  const old = search('A', 1, 'wy'), oldReq = requests.at(-1)
  const middle = search('B', 1, 'wy'), midReq = requests.at(-1)
  const latest = search('A', 1, 'wy'), lastReq = requests.at(-1)
  reply(lastReq, [song(20)]); await latest
  reply(oldReq, [song(21)]); assert.equal((await old).length, 0)
  midReq.reject(Error('stale failure')); assert.equal((await middle).length, 0); assert.equal(state.listInfos.wy.list[0].id, 'wy_20')
  // Superseded while awaiting quality, including aggregate branch.
  for (const source of ['wy', 'all']) {
    probeGate = deferred(); const pending = search('slow', 1, source)
    for (const req of requests.slice(source === 'all' ? -2 : -1)) reply(req, [song(30, req.source)])
    await tick(); const empty = search('', 1, source); await empty
    probeGate.resolve(); probeGate = null; assert.equal((await pending).length, 0)
  }
  p = search('clear', 1, 'wy'); const clearReq = requests.at(-1); clearListInfo('wy'); reply(clearReq, [song(40)]); assert.equal((await p).length, 0)
  p = search('fail', 1, 'wy'); requests.at(-1).reject(Error('current failure')); await assert.rejects(p, /current failure/); assert.equal(state.listInfos.wy.list.length, 0)
  // Same-key in-flight calls must not return the preceding query's list as a cache hit.
  const one = search('same', 1, 'wy'), reqOne = requests.at(-1)
  const two = search('same', 1, 'wy'), reqTwo = requests.at(-1)
  reply(reqTwo, [song(50)]); await two; reqOne.reject(Error('old same key')); assert.equal((await one).length, 0)
  console.log('PASS search: single/all page deltas, cache skip, ABA, stale failures, quality-await invalidation, clear/empty invalidation, current failure')
}
async function modalTests() {
  process.env.NODE_ENV = 'test'
  const rendererPath = '/app/user-packages/node/lib/node_modules/react-test-renderer'
  const React = require(path.join(rendererPath, 'node_modules/react'))
  const renderer = require(rendererPath)
  const { act } = renderer
  const host = name => React.forwardRef((props, ref) => React.createElement(name, { ...props, ref }, props.children))
  let searches = [], probes = [], probeCurrent = [], probeGate, toggleGate, frames = [], dialogProps, visible = false
  const Dialog = React.forwardRef((props, ref) => {
    dialogProps = props
    const [shown, setShown] = React.useState(false)
    React.useImperativeHandle(ref, () => ({ setVisible(v) { visible = v; setShown(v); if (!v) props.onHide?.() } }))
    return React.createElement('Dialog', props, shown ? props.children : null)
  })
  const stubs = {
    react: React, 'react/jsx-runtime': require(path.join(rendererPath, 'node_modules/react/jsx-runtime')),
    'react-native': Object.fromEntries(['FlatList', 'ScrollView', 'TouchableOpacity', 'View'].map(n => [n, host(n)])),
    '@/components/common/Text': { default: host('Text') }, '@/components/QualityBadge': { default: host('QualityBadge') },
    '@/components/common/Dialog': { default: Dialog }, '@/components/common/Button': { default: host('Button') },
    '@/utils/tools': { createStyle: s => s }, '@/utils/pixelRatio': { scaleSizeH: n => n }, '@/store/theme/hook': { useTheme: () => ({}) },
    '@/components/common/Icon': { Icon: host('Icon') }, '@/utils/hooks': { useHorizontalMode: () => false, useUnmounted() { const ref = React.useRef(false); React.useEffect(() => () => { ref.current = true }, []); return ref } },
    '@/lang': { useI18n: () => key => key }, '@/components/SourceSelector': { useSourceListI18n: list => list.map(action => ({ action, label: action })) },
    '@/utils/musicSdk': { searchMusic() { const d = deferred(); searches.push(d); return d.promise } }, '@/utils': { toNewMusicInfo: s => s },
    './listAction': { handleShowMusicSourceDetail() {}, handleToggleSource: () => toggleGate.promise }, '@/theme': { BorderRadius: {}, BorderWidths: {} },
    '@/store/player/state': { default: { playMusicInfo: {} } }, '@/config/constant': { LIST_IDS: { PLAY_LATER: 'later' } },
    '@/core/player/tempPlayList': { addTempPlayList() {} }, '@/core/player/player': { playNext() {} },
    '@/core/music/qualitySupplement': { supplementQuality: async(list, source, isCurrent) => { assert.equal(typeof isCurrent, 'function'); probeCurrent.push(isCurrent); probes.push(list); if (probeGate) await probeGate.promise } },
  }
  const Modal = load('screens/Home/Views/Mylist/MusicList/MusicToggleModal.tsx', stubs, {
    requestAnimationFrame(cb) { frames.push(cb); return frames.length - 1 }, cancelAnimationFrame(id) { frames[id] = null },
  }).default
  const flushFrames = async() => { await act(async() => { const pending = frames; frames = []; pending.forEach(cb => cb?.()); await tick() }) }
  const ref = React.createRef(); let tree
  await act(async() => { tree = renderer.create(React.createElement(Modal, { ref })); await tick() })
  const show = async id => { await act(async() => { ref.current.show({ listId: 'test', musicInfo: song(id) }); await tick() }); await flushFrames(); await flushFrames() }
  const result = id => [{ source: 'wy', list: [song(id)] }]
  const resolve = async(d, value) => act(async() => { d.resolve(value); await tick() })
  const list = () => tree.root.findByType('FlatList').props.data
  await show(1); const old = searches.at(-1)
  await show(2); await resolve(searches.at(-1), result(2)); await flushFrames(); assert.equal(list()[0].id, 'wy_2')
  await resolve(old, result(1)); await flushFrames(); assert.equal(list()[0].id, 'wy_2'); assert.equal(probes.length, 1)
  await show(3); const staleFailure = searches.at(-1)
  await show(4); await resolve(searches.at(-1), result(4)); await flushFrames()
  await act(async() => { staleFailure.reject(Error('old')); await tick() }); assert.equal(list()[0].id, 'wy_4')
  probeGate = deferred(); await show(5); await resolve(searches.at(-1), result(5)); const wait = probeGate
  const obsoleteProbe = probeCurrent.at(-1); assert.equal(obsoleteProbe(), true)
  await show(6); assert.equal(obsoleteProbe(), false); probeGate = null; await resolve(searches.at(-1), result(6)); await flushFrames()
  await resolve(wait); await flushFrames(); assert.equal(list()[0].id, 'wy_6'); assert.equal(probeCurrent.at(-1)(), true)
  // Old async confirm must not close the newly opened selection.
  await act(async() => { tree.root.findByType('FlatList').props.renderItem({ item: song(6) }).props.onPlay(song(60)) })
  toggleGate = deferred(); const confirm = tree.root.findAllByType('Button').find(b => b.props.disabled === false)
  let confirming; await act(async() => { confirming = confirm.props.onPress(); await tick() })
  await show(7); await resolve(searches.at(-1), result(7)); await flushFrames(); await resolve(toggleGate, true); await confirming; assert.equal(visible, true)
  await show(8); const closed = searches.at(-1)
  assert.equal(probeCurrent.at(-1)(), false)
  await act(async() => { dialogProps.onHide(); await tick() }); await resolve(closed, result(8)); assert.equal(tree.root.findAllByType('FlatList').length, 0)
  await show(9); await act(async() => { searches.at(-1).reject(Error('current')); await tick() })
  assert(tree.root.findAllByType('Text').some(n => n.props.children === 'list_error'))
  await show(10); const unmounted = searches.at(-1); const count = probes.length
  await act(async() => { tree.unmount() }); await resolve(unmounted, result(10)); assert.equal(probes.length, count)
  console.log('PASS modal: reopen success/failure, quality-await race, old confirm, close, current failure, unmount')
}
;(async() => { await qualityTests(); await searchTests(); await modalTests(); console.log('PASS all offline performance/race regressions') })().catch(error => { console.error(error); process.exitCode = 1 })
