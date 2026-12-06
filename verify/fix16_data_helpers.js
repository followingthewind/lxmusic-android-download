// Offline seams only: transpile the production modules, replace native I/O/SDK.
'use strict'
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const vm = require('node:vm')
const dependencyRoot = process.env.LX_TEST_DEPENDENCIES || path.resolve(__dirname, '..')
const ts = require(require.resolve('typescript', { paths: [dependencyRoot] }))
const root = process.env.LX_SOURCE_ROOT || path.resolve(__dirname, '../src')
const before = process.argv.includes('--before') ? path.resolve(__dirname, '../backup-before-fix16-review-data/src/src') : null
const tick = () => new Promise(resolve => setImmediate(resolve))
const deferred = () => { let resolve, reject; const promise = new Promise((a, b) => { resolve = a; reject = b }); return { promise, resolve, reject } }
const plain = value => JSON.parse(JSON.stringify(value))
const song = (id, source = 'wy') => ({ id: `${source}_${id}`, source, name: id, singer: 'fix16', meta: { songId: id, id, hash: id, albumName: '', _qualitys: { flac: {} }, qualitys: [] } })
function load(relative, stubs = {}, globals = {}) {
  const candidate = before && path.join(before, relative)
  const file = candidate && fs.existsSync(candidate) ? candidate : path.join(root, relative)
  const module = { exports: {} }
  const code = ts.transpileModule(fs.readFileSync(file, 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 }, fileName: file,
  }).outputText
  vm.runInNewContext(code, {
    module, exports: module.exports, console: { log() {}, error() {} },
    require(name) { assert(name in stubs, `Unstubbed ${relative} dependency: ${name}`); return stubs[name] },
    ...globals,
  }, { filename: file })
  return module.exports
}
function storageHarness() {
  const disk = new Map(), errors = [], operations = []
  let intercept = async() => {}
  const invoke = async(op, args, action) => {
    operations.push([op, ...args])
    await intercept(op, args, 'before')
    const result = action()
    await intercept(op, args, 'after')
    return result
  }
  const native = {
    getItem: key => invoke('getItem', [key], () => disk.get(key) ?? null),
    setItem: (key, value) => invoke('setItem', [key, value], () => { disk.set(key, value) }),
    getAllKeys: () => invoke('getAllKeys', [], () => [...disk.keys()]),
    multiGet: keys => invoke('multiGet', [[...keys]], () => keys.map(key => [key, disk.get(key) ?? null])),
    multiSet: async pairs => { for (const [key, value] of pairs) await invoke('setItem', [key, value], () => { disk.set(key, value) }) },
    removeItem: key => invoke('removeItem', [key], () => { disk.delete(key) }),
    multiRemove: async keys => { for (const key of keys) await invoke('removeItem', [key], () => { disk.delete(key) }) },
    clear: () => invoke('clear', [], () => { disk.clear() }),
  }
  const create = () => load('plugins/storage.ts', {
    '@react-native-async-storage/async-storage': { __esModule: true, default: native },
    '@/utils/log': { log: { error: (...args) => errors.push(args) } },
  })
  return { disk, errors, operations, api: create(), restart: create, inject: fn => { intercept = fn } }
}
function dataHarness() {
  const storage = storageHarness()
  const constants = load('config/constant.ts')
  const timers = []
  const common = load('utils/common.ts', {}, { setTimeout: fn => { timers.push(fn); return timers.length }, clearTimeout() {} })
  const data = load('utils/data.ts', { '@/plugins/storage': storage.api, '@/config/constant': constants, './common': common })
  return { storage, constants, common, data, timers }
}
function listHarness() {
  const h = dataHarness(), appUpdates = [], actionEvents = [], stateEvents = []
  const global = { app_event: { myListMusicUpdate: ids => appUpdates.push([...ids]) }, state_event: { mylistUpdated: () => stateEvents.push('updated'), mylistToggled: () => stateEvents.push('toggled') } }
  const state = load('store/list/state.ts', { '@/config/constant': h.constants }).default
  const actions = load('store/list/action.ts', { './state': { default: state } }, { global }).default
  const manager = load('utils/listManage.ts', { '@/utils/data': h.data, '@/utils/common': h.common, '@/config/constant': h.constants })
  const core = load('core/list.ts', {
    '@/config/constant': h.constants, '@/store/list/action': { default: actions }, '@/store/list/state': { default: state },
    '@/store/setting/state': { default: { setting: {} } }, '@/utils': { fixNewMusicInfoQuality: x => x },
    '@/utils/data': h.data, '@/utils/listManage': manager,
  }, { global })
  const eventBase = load('event/Event.ts', {}, { setImmediate })
  const { createListEventHub } = load('event/listEvent.ts', {
    './Event': eventBase, '@/utils/data': h.data, '@/utils/listManage': manager, '@/config/constant': h.constants,
    '@/core/list': core, '@/store/list/state': { default: state },
  }, { global })
  global.list_event = createListEventHub()
  for (const name of ['list_data_overwrite', 'list_remove', 'list_music_add', 'list_music_overwrite', 'list_music_clear', 'list_music_remove', 'list_music_update', 'list_music_update_position']) {
    global.list_event.on(name, (...args) => actionEvents.push([name, ...args]))
  }
  const seed = async(id, items, warm = false) => {
    manager.setUserLists([...manager.userLists, { id, name: id }])
    core.setUserList(manager.userLists)
    await h.data.saveUserList(manager.userLists)
    await h.data.saveListMusics([{ id, musics: items }])
    if (warm) manager.setMusicList(id, items)
  }
  const holdRead = id => {
    const entered = deferred(), release = deferred()
    let held = false
    h.storage.inject(async(op, args, phase) => {
      if (!held && op === 'getItem' && args[0] === h.constants.storageDataPrefix.list + id && phase === 'after') {
        held = true; entered.resolve(); await release.promise
      }
    })
    return { entered: entered.promise, release: release.resolve }
  }
  return { ...h, manager, core, state, appUpdates, actionEvents, stateEvents, seed, holdRead }
}
function qualityHarness() {
  const calls = [], events = []
  const stubs = Object.fromEntries(['wy', 'tx', 'kg'].map(source => [`@/utils/musicSdk/${source}/quality_detail`, {
    getBatchMusicQualityInfo(ids) {
      const gate = deferred()
      calls.push({ source, ids: Array.from(ids).map(id => typeof id === 'object' ? id.id : id), ...gate })
      return source === 'wy' ? gate.promise : { promise: gate.promise }
    },
  }]))
  const api = load('core/music/qualitySupplement.ts', stubs, { global: { app_event: { musicInfoUpdate: item => events.push(item) } } })
  return { ...api, calls, events }
}
async function run(cases) {
  let failed = 0
  for (const [name, test] of cases) {
    let timer
    try {
      await Promise.race([
        test(),
        new Promise((resolve, reject) => { timer = setTimeout(() => reject(Error('case timed out (10000ms)')), 10000) }),
      ])
      console.log('PASS ' + name)
    } catch (error) { failed++; console.error('FAIL ' + name + '\n' + error.stack) }
    finally { clearTimeout(timer) }
  }
  console.log(`${cases.length - failed}/${cases.length} ${before ? 'pre-fix baseline' : 'fixed production'} cases passed`)
  if (failed) process.exitCode = 1
}
module.exports = { assert, tick, deferred, plain, song, load, dataHarness, listHarness, qualityHarness, run }
