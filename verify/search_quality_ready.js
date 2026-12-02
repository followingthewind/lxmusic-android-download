// Offline integration: real search/store/converter/quality worker + mounted search UI.
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const vm = require('node:vm')
const ts = require('../src/node_modules/typescript')
const root = path.resolve(__dirname, '../src/src')
const tick = () => new Promise(resolve => setImmediate(resolve))
const deferred = () => { let resolve, reject; const promise = new Promise((a, b) => { resolve = a; reject = b }); return { promise, resolve, reject } }
function load(file, stubs, globals = {}, content) {
  const exports = {}
  const code = ts.transpileModule(content ?? fs.readFileSync(path.join(root, file), 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020, jsx: ts.JsxEmit.ReactJSX }, fileName: file,
  }).outputText
  vm.runInNewContext(code, {
    exports, require(name) { if (!(name in stubs)) throw Error('Unstubbed import: ' + name); return stubs[name] },
    console, global: { app_event: { musicInfoUpdate() {} } }, ...globals,
  }, { filename: file })
  return exports
}
function fixture() {
  const fresh = () => ({ key: '', list: [], limit: 30, page: 0, maxPage: 0 })
  const state = { sources: ['all', 'wy', 'tx'], source: 'wy', searchText: '', listInfos: { all: fresh(), wy: fresh(), tx: fresh() }, maxPages: {} }
  const utilsText = fs.readFileSync(path.join(root, 'utils/index.ts'), 'utf8')
  const extract = name => { const start = utilsText.indexOf(`export const ${name} =`); return utilsText.slice(start, utilsText.indexOf('\nexport ', start + 1)) }
  const utils = load('utils/index.ts', {}, {}, extract('toNewMusicInfo') + extract('deduplicationList'))
  const actions = load('store/search/music/action.ts', {
    './state': { default: state }, '@/utils': utils,
    '@/utils/common': { sortInsert: (a, b) => a.push(b), similar: () => 1, arrPush: (a, b) => a.push(...b) },
  }).default
  const requests = [], probes = [], events = []
  const sdk = Object.fromEntries(['wy', 'tx'].map(source => [source, { musicSearch: { search(text, page) { const d = deferred(); requests.push({ text, page, source, ...d }); return d.promise } } }]))
  const batch = (ids, source) => { const d = deferred(); probes.push({ ids, source, ...d }); return d.promise }
  const quality = load('core/music/qualitySupplement.ts', {
    '@/utils/musicSdk/wy/quality_detail': { getBatchMusicQualityInfo: ids => batch(ids, 'wy') },
    '@/utils/musicSdk/tx/quality_detail': { getBatchMusicQualityInfo: items => ({ promise: batch(items.map(i => i.id), 'tx') }) },
    '@/utils/musicSdk/kg/quality_detail': { getBatchMusicQualityInfo: ids => ({ promise: batch(ids, 'kg') }) },
  }, { global: { app_event: { musicInfoUpdate: item => events.push(item) } } })
  const core = load('core/search/music.ts', {
    '@/store/search/music/state': { default: state }, '@/store/search/music/action': { default: actions },
    '@/utils/musicSdk': { default: sdk }, '@/core/music/qualitySupplement': quality,
  })
  const reply = (request, ids, maxPage = 5) => request.resolve({ source: request.source, allPage: maxPage, limit: 30, total: 150,
    list: ids.map(id => ({ songmid: id, songId: id, source: request.source, name: String(id), singer: 'test', types: [], _types: {} })),
  })
  const finishProbe = probe => probe.resolve(Object.fromEntries(probe.ids.map(id => [id, { _types: { master: { size: '100MB' } } }])))
  return { state, requests, probes, core, reply, finishProbe, events }
}
async function coreTests() {
  const f = fixture()
  const { core, requests, probes, state, reply, finishProbe } = f
  let pending = core.search('ready', 1, 'wy')
  reply(requests.at(-1), [1]); await tick()
  assert.equal(state.listInfos.wy.list.length, 1)
  assert(!state.listInfos.wy.list[0].meta._qualitys.master)
  let resolved = false
  const cached = core.getCachedList('ready', 'wy').then(list => { resolved = true; return list })
  await tick(); assert.equal(resolved, false)
  finishProbe(probes.at(-1)); const first = await pending
  assert.strictEqual(await cached, first); assert(first[0].meta._qualitys.master)
  pending = core.search('ready', 2, 'wy'); reply(requests.at(-1), [1, 2, 2]); await tick()
  assert.deepEqual(Array.from(probes.at(-1).ids), [2])
  resolved = false
  const pageCache = core.getCachedList('ready', 'wy').then(list => { resolved = true; return list })
  await tick(); assert.equal(resolved, false)
  finishProbe(probes.at(-1)); await pending
  assert.equal((await pageCache).length, 2)
  const count = requests.length
  assert.equal((await core.getCachedList('ready', 'wy')).length, 2)
  assert.equal(requests.length, count)
  pending = core.search('all-ready', 1, 'all')
  for (const req of requests.slice(-2)) reply(req, [10])
  await tick(); resolved = false
  const allCache = core.getCachedList('all-ready', 'all').then(list => { resolved = true; return list })
  await tick(); assert.equal(resolved, false)
  finishProbe(probes.at(-1)); await tick(); finishProbe(probes.at(-1))
  await pending; assert((await allCache).every(song => song.meta._qualitys.master))
  pending = core.search('stale', 1, 'wy'); reply(requests.at(-1), [20]); await tick()
  const stale = core.getCachedList('stale', 'wy')
  await core.search('', 1, 'wy'); finishProbe(probes.at(-1))
  assert.equal(await stale, undefined); assert.equal((await pending).length, 0)
  assert.equal(await core.getCachedList('missing', 'wy'), undefined)
  pending = core.search('error', 1, 'wy')
  const failedCache = core.getCachedList('error', 'wy')
  const checks = [assert.rejects(pending, /current/), assert.rejects(failedCache, /current/)]
  requests.at(-1).reject(Error('current')); await Promise.all(checks)
  assert.equal(await core.getCachedList('error', 'wy'), undefined)
  console.log('PASS core ready: delayed single/all cache, cumulative page 2, only-new probe, stale/empty/error readiness')
}
async function uiTests() {
  process.env.NODE_ENV = 'test'
  const rendererPath = '/app/user-packages/node/lib/node_modules/react-test-renderer'
  const React = require(path.join(rendererPath, 'node_modules/react'))
  const renderer = require(rendererPath)
  const { act } = renderer
  const f = fixture()
  const { core, requests, probes, reply, finishProbe } = f
  let frames = [], props, writes = [], statuses = []
  const OnlineList = React.forwardRef((p, ref) => {
    props = p
    React.useImperativeHandle(ref, () => ({
      setList(list, more, all) { writes.push({ list: [...list], more, all }); assert(list.every(song => song.meta._qualitys.master), 'unready song displayed') },
      setStatus(status) { statuses.push(status) },
    }))
    return React.createElement('OnlineList')
  })
  const MusicList = load('screens/Home/Views/Search/MusicList.tsx', {
    react: React, 'react/jsx-runtime': require(path.join(rendererPath, 'node_modules/react/jsx-runtime')),
    '@/components/OnlineList': { default: OnlineList }, '@/core/search/music': core,
    '@/store/search/music/state': { default: f.state },
  }, { requestAnimationFrame(cb) { frames.push(cb); return frames.length }, cancelAnimationFrame() {} }).default
  const run = async cb => act(async() => { cb(); await tick() })
  const flush = async() => run(() => { const pending = frames; frames = []; pending.forEach(cb => cb()) })
  const ref = React.createRef(); let tree
  await run(() => { tree = renderer.create(React.createElement(MusicList, { ref })) })
  const start = async(text, source = 'wy') => { let p; await run(() => { p = ref.current.loadList(text, source) }); return { promise: p } }
  await start('A'); await run(() => reply(requests.at(-1), [1]))
  await start('A'); assert.equal(requests.length, 1)
  await flush(); assert(writes.every(w => !w.list.length))
  await run(() => finishProbe(probes.at(-1))); await flush()
  assert.equal(writes.at(-1).list[0].id, 'wy_1')
  await run(() => props.onLoadMore()); await run(() => reply(requests.at(-1), [1, 2]))
  const beforePageProbe = writes.length
  await flush(); assert.equal(writes.length, beforePageProbe)
  await run(() => finishProbe(probes.at(-1))); await flush()
  assert.equal(writes.at(-1).list.length, 2); assert.equal(writes.at(-1).more, true)
  // Cache reentry retains the accumulated position and updates refresh/load-more target.
  await start('A'); await flush(); assert.equal(writes.at(-1).list.length, 2)
  await run(() => props.onRefresh()); assert.equal(requests.at(-1).text, 'A'); assert.equal(requests.at(-1).page, 1)
  await run(() => reply(requests.at(-1), [3])); await run(() => finishProbe(probes.at(-1)))
  // A refresh has scheduled RAF; a new source invalidates that frame.
  await start('B', 'tx'); const lastWrite = writes.length
  await flush(); assert.equal(writes.length, lastWrite)
  await run(() => reply(requests.at(-1), [4])); await run(() => finishProbe(probes.at(-1))); await flush()
  assert.equal(writes.at(-1).list[0].id, 'tx_4')
  await start('A'); await flush()
  const cachedCount = requests.length
  await start('B', 'tx'); await flush()
  assert.equal(requests.length, cachedCount); assert.equal(writes.at(-1).list[0].id, 'tx_4')
  await run(() => props.onRefresh()); assert.equal(requests.at(-1).text, 'B'); assert.equal(requests.at(-1).source, 'tx')
  await run(() => reply(requests.at(-1), [4])); await flush()
  await run(() => props.onLoadMore()); assert.equal(requests.at(-1).source, 'tx'); assert.equal(requests.at(-1).page, 2)
  const oldMore = requests.at(-1)
  await start('C'); await run(() => reply(requests.at(-1), [5])); await run(() => finishProbe(probes.at(-1))); await flush()
  const beforeError = statuses.length
  await run(() => oldMore.reject(Error('old page failure')))
  assert.equal(statuses.length, beforeError); assert.equal(writes.at(-1).list[0].id, 'wy_5')
  // Load-more during first-page quality must wait, keeping prior-page probes current.
  await start('overlap'); await run(() => reply(requests.at(-1), [70]))
  const overlap = probes.at(-1), overlapCount = requests.length
  await run(() => props.onLoadMore()); assert.equal(requests.length, overlapCount)
  await run(() => finishProbe(overlap)); assert.equal(requests.at(-1).page, 2)
  await run(() => reply(requests.at(-1), [70, 71])); assert.deepEqual(Array.from(probes.at(-1).ids), [71])
  await run(() => finishProbe(probes.at(-1))); await flush(); assert.equal(writes.at(-1).list.length, 2)
  await start('failure'); await run(() => requests.at(-1).reject(Error('current'))); assert.equal(statuses.at(-1), 'error')
  // Superseding an active quality task suppresses writes and further quality batches.
  await start('many'); await run(() => reply(requests.at(-1), Array.from({ length: 65 }, (_, i) => 100 + i)))
  const active = probes.at(-1), probeCount = probes.length
  await start('new'); await run(() => reply(requests.at(-1), [999]))
  await run(() => finishProbe(active)); assert.equal(probes.length, probeCount + 1)
  assert.deepEqual(Array.from(probes.at(-1).ids), [999])
  await run(() => finishProbe(probes.at(-1))); await flush(); assert.equal(writes.at(-1).list[0].id, 'wy_999')
  await start('unmount'); await run(() => reply(requests.at(-1), [1000])); const unmountProbe = probes.at(-1)
  await run(() => tree.unmount()); const beforeUnmount = writes.length + statuses.length
  await run(() => finishProbe(unmountProbe)); await flush(); assert.equal(writes.length + statuses.length, beforeUnmount)
  console.log('PASS mounted search UI + real core/worker: cache reentry, delayed pages, refresh, source/RAF races, stale/current errors, obsolete batches, unmount')
}
;(async() => { await coreTests(); await uiTests() })().catch(error => { console.error(error); process.exitCode = 1 })
