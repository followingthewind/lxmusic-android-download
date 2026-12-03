// Offline current-version regression; no daily recommendation dependencies.
const fs = require('node:fs')
const vm = require('node:vm')
const path = require('node:path')
const assert = require('node:assert/strict')
const ts = require('../src/node_modules/typescript')
const tick = () => new Promise(resolve => setImmediate(resolve))
const deferred = () => { let resolve, reject; const promise = new Promise((a, b) => { resolve = a; reject = b }); return { promise, resolve, reject } }
const song = id => ({ id, meta: { songId: id } })
const info = { _types: { master: { size: '2MB' } } }
function harness() {
  const calls = [], events = []
  let now = 0
  const stubs = Object.fromEntries(['wy', 'tx', 'kg'].map(source => [`@/utils/musicSdk/${source}/quality_detail`, {
    getBatchMusicQualityInfo(ids) {
      const gate = deferred()
      calls.push({ ids: Array.from(ids), ...gate })
      return source === 'wy' ? gate.promise : { promise: gate.promise }
    },
  }]))
  const file = path.resolve(__dirname, '../src/src/core/music/qualitySupplement.ts')
  const exports = {}
  const code = ts.transpileModule(fs.readFileSync(file, 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 } }).outputText
  vm.runInNewContext(code, { exports, require: name => stubs[name], console: { log() {} }, Date: { now: () => now }, global: { app_event: { musicInfoUpdate: item => events.push(item) } } })
  return { probe: exports.supplementQuality, calls, events, advance: ms => { now += ms } }
}
async function omittedIdentity() {
  const { probe, calls } = harness()
  const blocker = probe([song('blocker')], 'wy'); await tick()
  let live = true
  const old = probe([song('A'), song('B')], 'wy', () => live)
  const keepB = probe([song('B')], 'wy'); live = false
  calls[0].resolve({}); await blocker; await tick()
  assert.deepEqual(calls[1].ids, ['B'])
  const a = song('A'), a2 = song('A')
  const fresh = probe([a], 'wy')
  calls[1].resolve({ B: info }); await Promise.all([old, keepB]); await tick()
  assert.equal(calls.length, 3); assert.deepEqual(calls[2].ids, ['A'])
  const joined = probe([a2], 'wy')
  calls[2].resolve({ A: info }); await Promise.all([fresh, joined])
  assert.equal(calls.length, 3); assert(a.meta._qualitys.master); assert(a2.meta._qualitys.master)
  console.log('PASS omitted ID gets fresh batch; old finally preserves replacement; later consumer joins')
}
async function priority() {
  const { probe, calls } = harness()
  const blocker = probe([song('blocker')], 'wy'); await tick()
  const large = probe(Array.from({ length: 90 }, (_, i) => song(String(i))), 'wy')
  const foreground = probe([song('60')], 'wy')
  const short = probe([song('short')], 'wy')
  calls[0].resolve({}); await blocker; await tick()
  assert.equal(calls[1].ids[0], '60', 'Joined single song promotes its queued shared batch')
  calls[1].resolve({ 60: info }); await foreground; await tick()
  assert.deepEqual(calls[2].ids, ['short'])
  calls[2].resolve({}); await short; await tick()
  assert.equal(calls[3].ids[0], '0')
  calls[3].resolve({}); await tick()
  assert.equal(calls[4].ids[0], '30')
  calls[4].resolve({}); await large
  console.log('PASS shared priority promotion, short request priority, FIFO ties')
}
async function cancellationAndCache() {
  const { probe, calls, events, advance } = harness()
  const blocker = probe([song('blocker')], 'wy'); await tick()
  let live = true
  const cancelled = song('cancelled')
  const old = probe([cancelled], 'wy', () => live); live = false
  calls[0].resolve({}); await Promise.all([blocker, old]); assert.equal(calls.length, 1)
  live = true
  const stale = song('shared'), current = song('shared')
  const first = probe([stale], 'wy', () => live); await tick()
  const second = probe([current], 'wy'); live = false
  calls[1].resolve({ shared: info }); await Promise.all([first, second])
  assert.equal(stale.meta._qualitys, undefined); assert(current.meta._qualitys.master)
  assert.equal(events.length, 1)
  const hit = song('shared'); await probe([hit], 'wy'); assert(hit.meta._qualitys.master); assert.equal(calls.length, 2)
  advance(5 * 60 * 1000)
  const expired = probe([song('shared')], 'wy'); await tick(); assert.equal(calls.length, 3)
  calls[2].reject(Error('offline')); await expired
  const retry = probe([song('shared')], 'wy'); await tick(); assert.equal(calls.length, 4)
  calls[3].resolve({ shared: { _types: {} } }); await retry
  await probe([song('shared')], 'wy'); assert.equal(calls.length, 4)
  advance(5 * 60 * 1000)
  const emptyExpired = probe([song('shared')], 'wy'); await tick(); assert.equal(calls.length, 5)
  calls[4].resolve({}); await emptyExpired
  const missingRetry = probe([song('shared')], 'wy'); await tick(); assert.equal(calls.length, 6)
  calls[5].resolve({ shared: info }); await missingRetry
  live = true
  const abandoned = song('abandoned')
  const abandonedRequest = probe([abandoned], 'wy', () => live); await tick()
  live = false
  calls[6].resolve({ abandoned: info }); await abandonedRequest
  assert.equal(abandoned.meta._qualitys, undefined)
  const revived = song('abandoned'), revivedRequest = probe([revived], 'wy'); await tick()
  assert.equal(calls.length, 8, 'Response with no live consumers must not populate cache')
  calls[7].resolve({ abandoned: info }); await revivedRequest; assert(revived.meta._qualitys.master)
  console.log('PASS cancelled queued consumer skipped; live consumer survives; stale fill suppressed; TTL/empty cache; failure/missing result retry')
}
;(async() => { await omittedIdentity(); await priority(); await cancellationAndCache(); console.log('PASS quality_current') })().catch(error => { console.error(error); process.exitCode = 1 })
