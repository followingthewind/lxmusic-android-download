// Offline: node lxwork/verify/list_quality.js (no network, no build).
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const vm = require('node:vm')
const ts = require('../src/node_modules/typescript')
const { EventEmitter } = require('node:events')
process.env.NODE_ENV = 'test'
const rendererPath = '/app/user-packages/node/lib/node_modules/react-test-renderer'
const React = require(path.join(rendererPath, 'node_modules/react'))
const renderer = require(rendererPath)
const { act } = renderer
const tick = () => new Promise(resolve => setImmediate(resolve))
const deferred = () => {
  let resolve, reject
  const promise = new Promise((a, b) => { resolve = a; reject = b })
  return { promise, resolve, reject }
}
const quality = { _types: { master: { size: '100MB' } } }
const song = id => ({ id: `wy_${id}`, source: 'wy', meta: { songId: id, _qualitys: {}, qualitys: [] } })
function harness(name) {
  const calls = [], sdkCalls = [], events = [], logs = []
  const bus = new EventEmitter()
  bus.musicInfoUpdate = item => { events.push(item); bus.emit('musicInfoUpdate', item) }
  const globals = { app_event: bus, lx: { qualityList: { wy: ['master'] } } }
  function load(relative, stubs) {
    const file = path.resolve(__dirname, '../src/src', relative)
    const code = ts.transpileModule(fs.readFileSync(file, 'utf8'), {
      compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 }, fileName: file,
    }).outputText
    const exports = {}
    vm.runInNewContext(code, {
      exports, global: globals, console: { log: (...args) => logs.push(args) },
      require(key) { assert(key in stubs, `Unexpected import: ${key}`); return stubs[key] },
    }, { filename: file })
    return exports
  }
  const supplement = load('core/music/qualitySupplement.ts', {
    '@/utils/musicSdk/wy/quality_detail': { getBatchMusicQualityInfo(ids) {
      const gate = deferred(); calls.push({ ids: [...ids], ...gate }); return gate.promise
    } },
    '@/utils/musicSdk/tx/quality_detail': {}, '@/utils/musicSdk/kg/quality_detail': {},
  })
  const sdk = async(id, page) => {
    sdkCalls.push({ id, page })
    return { source: 'wy', list: Array.from({ length: 35 }, (_, i) => song(i + 1)), total: 35, limit: 35 }
  }
  const core = load(`core/${name}.ts`, {
    [`@/store/${name}/state`]: { default: {} }, [`@/store/${name}/action`]: { default: {} },
    '@/utils': { deduplicationList: list => [...new Map(list.map(m => [m.id, m])).values()], toNewMusicInfo: m => m },
    '@/utils/musicSdk': { default: { wy: { leaderboard: { getList: sdk }, songList: { getListDetail: sdk } } } },
    '@/core/music/qualitySupplement': supplement,
  })
  const hook = load('utils/hooks/useQualityTag.ts', { react: React, '@/lang': { useI18n: () => key => key } }).useQualityTag
  return {
    calls, sdkCalls, events, logs, bus, hook, probe: supplement.supplementQuality,
    page: (page, refresh = false) => name === 'leaderboard'
      ? core.getListDetail('wy__test', page, refresh) : core.getListDetail('test', 'wy', page, refresh),
    resolve(index) { const c = calls[index]; c.resolve(Object.fromEntries(c.ids.map(id => [id, quality]))) },
  }
}
async function waiting(promise) {
  let done = false
  promise.then(() => { done = true }, () => { done = true })
  await tick()
  assert.equal(done, false, 'List must wait for current local page quality')
}
async function listTests(name) {
  {
    const h = harness(name)
    const firstLoad = h.page(1), duplicate = h.page(1)
    await waiting(firstLoad); await waiting(duplicate)
    assert.equal(h.sdkCalls.length, 1); assert.equal(h.calls.length, 1)
    assert.deepEqual(h.calls[0].ids, Array.from({ length: 30 }, (_, i) => i + 1))
    h.resolve(0)
    const [first, same] = await Promise.all([firstLoad, duplicate])
    assert.strictEqual(first, same); assert.equal(first.list.length, 30)
    assert(first.list.every(m => m.meta._qualitys.master && m.meta.qualitys.some(q => q.type === 'master')))
    assert.equal(h.events.length, 30, 'Shared probes emit once per original row')
    assert.strictEqual(h.events[0], first.list[0])
    assert.equal(h.calls.length, 1, 'Unrequested second page must not be probed')
    assert.strictEqual(await h.page(1), first); assert.equal(h.calls.length, 1)
    const secondLoad = h.page(2)
    await waiting(secondLoad)
    assert.equal(h.sdkCalls.length, 1); assert.equal(h.calls.length, 2)
    assert.deepEqual(h.calls[1].ids, [31, 32, 33, 34, 35])
    h.resolve(1)
    const second = await secondLoad
    assert.equal(second.list.length, 5); assert.notStrictEqual(second.list, first.list)
    assert(second.list.every(m => m.meta._qualitys.master))
    assert.strictEqual(await h.page(2), second); assert.equal(h.calls.length, 2)
    let tree
    const Row = ({ item }) => React.createElement('tag', null, h.hook(item).text)
    await act(async() => { tree = renderer.create(React.createElement(Row, { item: second.list[0] })) })
    assert.deepEqual(tree.toJSON().children, ['download_quality_master'])
    await act(async() => tree.unmount())
    assert.equal(h.bus.listenerCount('musicInfoUpdate'), 0)
    console.log(`PASS ${name}: waits for 30/5 ready rows, page-only probes, duplicate shared request/events, cache reuse, ready tag on mount`)
  }
  {
    const h = harness(name)
    const old = h.page(1), oldRejected = assert.rejects(old, /List cache expired/)
    await waiting(old)
    const oldSecond = h.page(2), secondRejected = assert.rejects(oldSecond, /List cache expired/)
    await waiting(oldSecond)
    const fresh = h.page(1, true)
    await waiting(fresh)
    assert.equal(h.sdkCalls.length, 2, 'Blocked quality must release SDK queue')
    assert.equal(h.calls.length, 1, 'Fresh generation shares live request')
    h.resolve(0)
    const result = await fresh
    await Promise.all([oldRejected, secondRejected])
    assert(result.list.every(m => m.meta._qualitys.master))
    assert.equal(h.calls.length, 1, 'Expired queued second page must not probe')
    assert.equal(h.events.length, 30); assert(h.events.every(m => result.list.includes(m)))
    const next = h.page(2)
    await waiting(next); assert.deepEqual(h.calls[1].ids, [31, 32, 33, 34, 35])
    h.resolve(1); assert((await next).list.every(m => m.meta._qualitys.master))
    console.log(`PASS ${name}: refresh rejects old waiters, shares live quality, suppresses old events, retries canceled page`)
  }
  {
    const h = harness(name)
    const load = h.page(1)
    await waiting(load)
    h.calls[0].reject(Error('offline failure'))
    const first = await load
    assert.equal(first.list.length, 30); assert(first.list.every(m => !m.meta._qualitys.master))
    assert.equal(h.events.length, 0); assert(h.logs.length)
    let renders = 0, tree
    const Row = ({ item }) => { renders++; return React.createElement('tag', null, h.hook(item).text) }
    await act(async() => { tree = renderer.create(React.createElement(Row, { item: first.list[0] })) })
    assert.equal(tree.toJSON().children, null)
    const before = renders
    const retry = h.page(1)
    await waiting(retry); assert.equal(h.calls.length, 2); assert.equal(h.sdkCalls.length, 1)
    await act(async() => { h.resolve(1); await retry })
    assert(renders > before, 'Original mounted row must rerender from musicInfoUpdate')
    assert.deepEqual(tree.toJSON().children, ['download_quality_master'])
    assert.strictEqual(h.events[0], first.list[0], 'Event must carry original row instance')
    assert.equal(h.events.length, 30, 'Retry emits once per original row')
    await act(async() => tree.unmount())
    assert.equal(h.bus.listenerCount('musicInfoUpdate'), 0)
    assert.strictEqual(await retry, first); assert(first.list.every(m => m.meta._qualitys.master))
    assert.strictEqual(await h.page(1), first); assert.equal(h.calls.length, 2)
    console.log(`PASS ${name}: failure allows display, cached retry waits and fills original rows`)
  }
}
async function cancellationTests() {
  const h = harness('leaderboard')
  let current = true
  const rows = Array.from({ length: 65 }, (_, i) => song(100 + i))
  const pending = h.probe(rows, 'wy', () => current)
  await tick(); assert.equal(h.calls.length, 1); assert.equal(h.calls[0].ids.length, 30)
  current = false; h.resolve(0); await pending
  assert.equal(h.calls.length, 1, 'Expired 65-song call must stop both unstarted batches')
  assert(rows.every(m => !m.meta._qualitys.master)); assert.equal(h.events.length, 0)
  // An expired response must not seed the quality cache for a future generation.
  const retry = song(100), retried = h.probe([retry], 'wy')
  await tick(); assert.equal(h.calls.length, 2)
  h.resolve(1); await retried; assert(retry.meta._qualitys.master)
  // Cached quality also respects cancellation; old two-argument API remains valid.
  const stale = song(100); await h.probe([stale], 'wy', () => false)
  assert(!stale.meta._qualitys.master)
  const live = song(100); await h.probe([live], 'wy'); assert(live.meta._qualitys.master)
  // Snapshot remains valid when caller clears its input array.
  const item = song(900), input = [item], snapshot = h.probe(input, 'wy'); input.splice(0)
  await tick(); h.resolve(2); await snapshot; assert(item.meta._qualitys.master)
  console.log('PASS supplement: canceled queued batches, expired response not cached, cached cancel guard, legacy API, snapshot')
}
;(async() => {
  await listTests('leaderboard'); await listTests('songlist'); await cancellationTests()
  console.log('PASS all offline list quality regressions (leaderboard and songlist awaited)')
})().catch(error => { console.error(error); process.exitCode = 1 })
