'use strict'
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const vm = require('node:vm')
const ts = require(require.resolve('typescript', { paths: [process.env.LX_TEST_DEPENDENCIES || path.resolve(__dirname, '..')] }))
const root = path.resolve(__dirname, '../src')
const tick = () => new Promise(resolve => setImmediate(resolve))
const deferred = () => { let resolve, reject; const promise = new Promise((a, b) => { resolve = a; reject = b }); return { promise, resolve, reject } }
function load(file, stubs, globals = {}, content) {
  const exports = {}
  const code = ts.transpileModule(content ?? fs.readFileSync(path.join(root, file), 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 }, fileName: file }).outputText
  vm.runInNewContext(code, { exports, require(name) { assert(name in stubs, `Unstubbed ${file} -> ${name}`); return stubs[name] }, console, setTimeout, clearTimeout, ...globals }, { filename: file })
  return exports
}
function fixture(coreGlobals = {}) {
  const fresh = () => ({ key: '', list: [], limit: 30, page: 0, maxPage: 0 })
  const state = { sources: ['all', 'wy', 'tx'], source: 'wy', searchText: '', listInfos: { all: fresh(), wy: fresh(), tx: fresh() }, maxPages: {} }
  const text = fs.readFileSync(path.join(root, 'utils/index.ts'), 'utf8')
  const extract = name => { const start = text.indexOf(`export const ${name} =`); return text.slice(start, text.indexOf('\nexport ', start + 1)) }
  const utils = load('utils/index.ts', {}, {}, text.slice(text.indexOf('const musicTagFields'), text.indexOf('export const toNewMusicInfo')) + extract('toNewMusicInfo') + extract('deduplicationList'))
  const actions = load('store/search/music/action.ts', { './state': { default: state }, '@/utils': utils, '@/utils/common': { sortInsert: (a, b) => a.push(b), similar: () => 1, arrPush: (a, b) => a.push(...b) } }).default
  const requests = [], probes = []
  const sdk = Object.fromEntries(['wy', 'tx'].map(source => [source, { musicSearch: { search(text, page) { const d = deferred(); requests.push({ text, page, source, ...d }); return d.promise } } }]))
  const batch = (ids, source) => { const d = deferred(); probes.push({ ids, source, ...d }); return d.promise }
  const quality = load('core/music/qualitySupplement.ts', {
    '@/utils/musicSdk/wy/quality_detail': { getBatchMusicQualityInfo: ids => batch(ids, 'wy') },
    '@/utils/musicSdk/tx/quality_detail': { getBatchMusicQualityInfo: items => ({ promise: batch(items.map(i => i.id), 'tx') }) },
    '@/utils/musicSdk/kg/quality_detail': { getBatchMusicQualityInfo: ids => ({ promise: batch(ids, 'kg') }) },
  }, { global: { app_event: { musicInfoUpdate() {} } } })
  const core = load('core/search/music.ts', { '@/store/search/music/state': { default: state }, '@/store/search/music/action': { default: actions }, '@/utils/musicSdk': { default: sdk }, '@/core/music/qualitySupplement': quality }, coreGlobals)
  const reply = (r, ids) => r.resolve({ source: r.source, allPage: 5, limit: 30, total: 150, list: ids.map(id => ({ songmid: id, songId: id, source: r.source, name: String(id), singer: 'test', types: [], _types: {} })) })
  const finish = p => p.resolve(Object.fromEntries(p.ids.map(id => [id, { _types: { master: { size: '100MB' } } }])))
  return { core, state, requests, probes, reply, finish }
}
;(async() => {
  const f = fixture(); let p = f.core.search('ready', 1, 'wy'); f.reply(f.requests[0], [1]); await tick(); f.finish(f.probes.at(-1)); await p
  p = f.core.search('ready', 1, 'wy', true); f.reply(f.requests.at(-1), [2]); await tick(); f.finish(f.probes.at(-1)); await p
  assert.equal(f.requests.length, 2); console.log('PASS explicit refresh bypasses successful cache')
  const empty = fixture(); p = empty.core.search('empty', 1, 'wy'); empty.reply(empty.requests[0], []); await p
  p = empty.core.search('empty', 1, 'wy'); empty.reply(empty.requests[1], []); await p
  assert.equal(empty.requests.length, 2); console.log('PASS empty results are retried and not cached')
  const all = fixture(); p = all.core.search('all-fail', 1, 'all'); all.requests.forEach(r => r.reject(Error('offline'))); await assert.rejects(p, /all music sources failed/); console.log('PASS all-source failure rejects for UI error state')
  const partial = fixture(); p = partial.core.search('partial', 1, 'all'); partial.reply(partial.requests[0], [9]); partial.requests[1].reject(Error('offline')); await tick(); partial.finish(partial.probes[0]); assert.equal((await p).length, 1); console.log('PASS partial source failure preserves successful results')
  const timers = []; const timed = fixture({ setTimeout: fn => { timers.push(fn); return timers.length }, clearTimeout() {} }); p = timed.core.search('timeout', 1, 'all'); timed.reply(timed.requests[0], [12]); timers[1](); await tick(); timed.finish(timed.probes[0]); assert.equal((await p).length, 1); console.log('PASS one stalled source times out while partial results survive')
  const wy = load('utils/musicSdk/wy/musicSearch.js', { '../../index': { sizeFormate: x => String(x), formatPlayTime: String, pickMusicTagMetadata: () => ({}) }, './utils/index': { eapiRequest() { throw Error('network must not run') } } }).default
  for (const shape of ['new', 'old']) {
    const song = { id: '1', name: 'Track', ar: [{ name: 'Artist' }], al: { id: 2, name: 'Album', picUrl: '' }, dt: 60000, privilege: { maxbr: 128000 } }
    const raw = shape === 'new' ? { baseInfo: song } : { baseInfo: { simpleSongData: song } }
    assert.equal(wy.handleResult([raw])[0].name, 'Track')
  }
  assert.equal(wy.handleResult([{ baseInfo: { id: '2', name: 'Incomplete' } }, {}]).length, 1)
  console.log('PASS upstream response shapes, legacy compatibility, malformed-row tolerance')
})().catch(error => { console.error(error); process.exitCode = 1 })
