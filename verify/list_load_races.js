// Offline: node lxwork/verify/list_load_races.js (no network, no build).
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const vm = require('node:vm')
const ts = require('../src/node_modules/typescript')
const tick = () => new Promise(resolve => setImmediate(resolve))
const deferred = () => {
  let resolve, reject
  const promise = new Promise((a, b) => { resolve = a; reject = b })
  return { promise, resolve, reject }
}
function harness(name, { size = 40, total = 95 } = {}) {
  const calls = [], probes = []
  const qualityPending = new WeakMap(), qualityReady = new WeakSet()
  let active = 0, peak = 0
  const sdk = async(id, page) => {
    const gate = deferred()
    const call = { id, page, gate, version: calls.length + 1 }
    calls.push(call)
    active++; peak = Math.max(peak, active)
    try {
      await gate.promise
      const length = Math.max(0, Math.min(size, total - (page - 1) * size))
      return { id, source: 'wy', page, limit: size, total, maxPage: Math.ceil(total / size), key: null, info: {},
        list: Array.from({ length }, (_, i) => ({ id: (page - 1) * size + i, version: call.version })) }
    } finally { active-- }
  }
  const stubs = {
    [`@/store/${name}/state`]: { __esModule: true, default: {} },
    [`@/store/${name}/action`]: { __esModule: true, default: {} },
    '@/utils': { deduplicationList: list => [...new Map(list.map(m => [m.id, m])).values()], toNewMusicInfo: m => ({ ...m }) },
    '@/utils/musicSdk': { __esModule: true, default: { wy: { leaderboard: { getList: sdk }, songList: { getListDetail: sdk } } } },
    '@/core/music/qualitySupplement': { supplementQuality: (list, source, isCurrent = () => true) => {
      // Match the real supplement's in-flight sharing/cache without holding the SDK queue.
      if (!list.length || list.every(m => qualityReady.has(m))) return Promise.resolve()
      if (qualityPending.has(list)) return qualityPending.get(list)
      const gate = deferred(); gate.list = [...list]; probes.push(gate)
      const pending = gate.promise.then(() => {
        if (isCurrent()) list.forEach(m => { m.qualityReady = true; qualityReady.add(m) })
      }).finally(() => { qualityPending.delete(list) })
      qualityPending.set(list, pending)
      return pending
    } },
  }
  const file = path.resolve(__dirname, `../src/src/core/${name}.ts`)
  const code = ts.transpileModule(fs.readFileSync(file, 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 }, fileName: file,
  }).outputText
  const exports = {}
  vm.runInNewContext(code, { exports, console: { log() {} }, require(key) {
    assert(key in stubs, `Unexpected import: ${key}`)
    return stubs[key]
  } }, { filename: file })
  return {
    calls, probes, get peak() { return peak },
    page: (page, refresh = false, id = 'test') => name === 'leaderboard'
      ? exports.getListDetail(`wy__${id}`, page, refresh) : exports.getListDetail(id, 'wy', page, refresh),
    all: (refresh = false) => name === 'leaderboard'
      ? exports.getListDetailAll('wy__test', refresh) : exports.getListDetailAll('wy', 'test', refresh),
    async release(index) {
      calls[index].gate.resolve(); await tick()
      assert(probes.length, 'SDK response should reach quality probe')
      probes.forEach(p => p.resolve()); await tick()
    },
    async drain(promise) {
      let done = false, error, value
      promise.then(v => { done = true; value = v }, e => { done = true; error = e })
      for (let step = 0; step < 40 && !done; step++) {
        await tick(); calls.forEach(c => c.gate.resolve()); probes.forEach(p => p.resolve())
      }
      assert(done, 'Load did not settle')
      if (error) throw error
      return value
    },
  }
}
const ids = result => Array.from(result.list, m => m.id)
const range = (start, length) => Array.from({ length }, (_, i) => start + i)
async function tests(name) {
  {
    const h = harness(name)
    let settled = false
    const first = h.page(1).then(r => { settled = true; return r })
    const duplicate = h.page(1)
    await tick(); assert.equal(h.calls.length, 1)
    h.calls[0].gate.resolve(); await tick()
    assert.equal(settled, false, 'Current local page must wait while quality probe is blocked')
    assert.deepEqual(Array.from(h.probes[0].list, m => m.id), range(0, 30))
    assert.equal(h.probes.length, 1, 'Same-page pending calls share quality probe')
    assert.equal(h.calls.length, 1)
    h.probes[0].resolve()
    const [a, b] = await Promise.all([first, duplicate])
    assert.strictEqual(a, b); assert.deepEqual(ids(a), range(0, 30))
    await tick(); assert(a.list.every(m => m.qualityReady))
    assert.strictEqual(await h.page(1), a); assert.equal(h.calls.length, 1)
    console.log(`PASS ${name}: duplicate page shares SDK load and waits for quality`)
  }
  {
    const h = harness(name, { size: 65, total: 95 })
    const first = h.page(1), second = h.page(2)
    await tick(); await h.release(0)
    assert.deepEqual(ids(await first), range(0, 30))
    assert.deepEqual(ids(await second), range(30, 30))
    assert.equal(h.calls.length, 1, 'Queued page must recheck pages produced by first load')
    console.log(`PASS ${name}: different pages recheck cache inside queue`)
  }
  {
    const h = harness(name)
    // Page 3 arrives first: populate preceding local pages instead of relabelling source page 1.
    const third = h.page(3), second = h.page(2), first = h.page(1)
    const results = await h.drain(Promise.all([first, second, third]))
    results.forEach((r, i) => assert.deepEqual(ids(r), range(i * 30, 30)))
    assert.deepEqual(h.calls.map(c => c.page), [1, 2, 3]); assert.equal(h.peak, 1)
    const last = await h.drain(h.page(4)); assert.deepEqual(ids(last), range(90, 5))
    await tick(); h.probes.forEach(p => p.resolve()); await tick()
    assert(last.list.every(m => m.qualityReady))
    const all = await h.all(); assert.deepEqual(Array.from(all, m => m.id), range(0, 95))
    assert.equal(h.calls.length, 3)
    console.log(`PASS ${name}: out-of-order pages preserve remainder and upstream cursor; all uses cache`)
  }
  {
    const h = harness(name)
    const old = h.all(); const oldRejected = assert.rejects(old, /List cache expired/)
    const queued = h.page(2); const queuedRejected = assert.rejects(queued, /List cache expired/)
    await tick()
    const fresh = h.page(1, true), duplicate = h.page(1)
    await tick(); assert.equal(h.calls.length, 1, 'Refresh must wait for old generation load')
    h.calls[0].gate.resolve()
    await tick(); await oldRejected; await queuedRejected
    assert.equal(h.calls.length, 2); assert.equal(h.calls[1].page, 1)
    const [a, b] = await h.drain(Promise.all([fresh, duplicate]))
    assert.strictEqual(a, b); h.probes.forEach(p => p.resolve()); await tick(); assert(a.list.every(m => m.version === 2 && m.qualityReady))
    assert.strictEqual(await h.page(1), a)
    assert.equal(h.calls.length, 2); assert.equal(h.peak, 1)
    console.log(`PASS ${name}: refresh during sdk rejects old all/queued loads and isolates new cache`)
  }
  {
    const h = harness(name)
    const a = h.all(), b = h.all(), page = h.page(2)
    const [one, two, local] = await h.drain(Promise.all([a, b, page]))
    assert.deepEqual(Array.from(one, m => m.id), range(0, 95))
    assert.deepEqual(Array.from(two, m => m.id), range(0, 95))
    assert.deepEqual(ids(local), range(30, 30))
    assert.deepEqual(h.calls.map(c => c.page), [1, 2, 3]); assert.equal(h.peak, 1)
    const refreshed = await h.drain(h.all(true))
    assert.deepEqual(Array.from(refreshed, m => m.id), range(0, 95))
    assert.equal(h.calls.length, 6); assert(refreshed.every(m => m.version >= 4))
    console.log(`PASS ${name}: concurrent all/page merge loads; all(refresh) starts a fresh generation`)
  }
  {
    const h = harness(name)
    const first = h.page(1), duplicate = h.page(1), next = h.page(2)
    const failed = [assert.rejects(first, /offline failure/), assert.rejects(duplicate, /offline failure/)]
    await tick()
    h.calls[0].gate.reject(new Error('offline failure'))
    await Promise.all(failed)
    const result = await h.drain(next)
    assert.deepEqual(ids(result), range(30, 30))
    assert.deepEqual(h.calls.map(c => c.page), [1, 1, 2]); assert.equal(h.peak, 1)
    assert.deepEqual(ids(await h.drain(h.page(1))), range(0, 30))
    console.log(`PASS ${name}: sdk failure releases queue and retries uncommitted cursor`)
  }
  {
    const h = harness(name, { size: 35, total: 35 })
    const first = h.page(1)
    await tick(); h.calls[0].gate.resolve(); await tick()
    assert.deepEqual(h.probes.map(p => p.list.length), [30], 'Only requested local page is probed')
    h.probes[0].reject(Error('offline failure'))
    const a = await first
    assert.deepEqual(ids(a), range(0, 30)); assert(a.list.every(m => !m.qualityReady))
    let retryDone = false, secondDone = false
    const retry = h.page(1).then(r => { retryDone = true; return r })
    const second = h.page(2).then(r => { secondDone = true; return r })
    await tick()
    assert.equal(retryDone, false); assert.equal(secondDone, false)
    assert.deepEqual(h.probes.map(p => p.list.length), [30, 30, 5])
    assert.equal(h.calls.length, 1, 'Quality failure must not invalidate list cache')
    h.probes[2].resolve()
    const b = await second
    assert.equal(retryDone, false, 'Second local page can finish independently')
    assert.deepEqual(ids(b), range(30, 5)); assert(b.list.every(m => m.qualityReady))
    h.probes[1].resolve(); assert.strictEqual(await retry, a)
    assert(a.list.every(m => m.qualityReady)); assert.notStrictEqual(a.list, b.list)
    assert.strictEqual(await h.page(1), a); assert.strictEqual(await h.page(2), b)
    assert.equal(h.probes.length, 3)
    console.log(`PASS ${name}: 30/5 waits, failure permits display, cached retry shares rows, pages complete independently`)
  }
  {
    const h = harness(name, { size: 35, total: 35 })
    const oldLoad = h.page(1)
    const oldRejected = assert.rejects(oldLoad, /List cache expired/)
    await tick(); h.calls[0].gate.resolve(); await tick()
    const oldRows = h.probes[0].list
    const freshLoad = h.page(1, true)
    await tick(); assert.equal(h.calls.length, 2, 'Quality must not hold SDK queue')
    h.calls[1].gate.resolve(); await tick()
    let freshDone = false
    freshLoad.then(() => { freshDone = true })
    await tick()
    assert.equal(freshDone, false)
    h.probes.forEach(p => p.resolve()); await tick()
    await oldRejected
    const fresh = await freshLoad
    assert(oldRows.every(m => !m.qualityReady), 'Expired generation must not be filled')
    assert(fresh.list.every(m => m.qualityReady && m.version === 2))
    assert.strictEqual(await h.page(1), fresh)
    console.log(`PASS ${name}: refresh during probe returns fresh rows and suppresses expired fill`)
  }
  {
    const h = harness(name, { size: 30, total: 95 })
    let firstDone = false, secondDone = false
    const first = h.page(1).then(r => { firstDone = true; return r })
    const second = h.page(2).then(r => { secondDone = true; return r })
    const third = h.page(3)
    await tick(); assert.equal(h.calls.length, 1)
    h.calls[0].gate.resolve(); await tick()
    assert.equal(h.calls.length, 2, 'SDK queue advances while page 1 quality is blocked')
    assert.equal(firstDone, false)
    assert.equal(secondDone, false)
    assert.equal(h.peak, 1, 'Same-list upstream SDK requests remain serial')
    h.calls[1].gate.resolve(); await tick()
    assert.equal(h.calls.length, 3, 'Next SDK request also starts before quality completion')
    assert.equal(h.peak, 1)
    const results = await h.drain(Promise.all([first, second, third]))
    results.forEach((r, i) => assert.deepEqual(ids(r), range(i * 30, 30)))
    assert(results.every(r => r.list.every(m => m.qualityReady)))
    console.log(`PASS ${name}: blocked quality releases SDK queue while same-list upstream stays serial`)
  }
  {
    const h = harness(name, { size: 10, total: 35 })
    const [first, second] = await h.drain(Promise.all([h.page(1), h.page(2)]))
    assert.deepEqual(ids(first), range(0, 30)); assert.deepEqual(ids(second), range(30, 5))
    assert.deepEqual(h.calls.map(c => c.page), [1, 2, 3, 4]); assert.equal(h.peak, 1)
    console.log(`PASS ${name}: small upstream pages accumulate before local page commit`)
  }
  {
    const h = harness(name, { total: 0 })
    assert.deepEqual(ids(await h.drain(h.page(1))), [])
    assert.equal((await h.all()).length, 0); assert.equal(h.calls.length, 1)
    console.log(`PASS ${name}: empty list completes and caches without looping`)
  }
  {
    const h = harness(name)
    const a = h.page(1, false, 'a'), b = h.page(1, false, 'b')
    await tick(); assert.equal(h.calls.length, 2); assert.equal(h.peak, 2)
    await h.drain(Promise.all([a, b]))
    console.log(`PASS ${name}: unrelated lists load independently`)
  }
}
;(async() => {
  await tests('leaderboard')
  await tests('songlist')
  console.log('PASS all offline list loading race scenarios')
})().catch(error => { console.error(error); process.exitCode = 1 })
