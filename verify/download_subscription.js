// Real download store/hooks/UI; native rendering and unrelated services are stubbed.
process.env.NODE_ENV = 'development'
const assert = require('assert/strict')
const path = require('path')
const Module = require('module')
require('./hooks')
const SRC = path.resolve(__dirname, '../src/src')
const RTR = '/app/user-packages/node/lib/node_modules/react-test-renderer'
const React = require(path.join(RTR, 'node_modules/react'))
const renderer = require(RTR)
const { act } = renderer
const flush = () => Promise.resolve()
let flatRenders = 0
const rowRenders = new Map()
const theme = { 'c-font-label': '#888', 'c-primary': '#080' }
const t = key => key
const calls = []
const host = name => ({ children, ...props }) => React.createElement(name, props, children)
const stubs = {
  react: React,
  'react/jsx-runtime': require(path.join(RTR, 'node_modules/react/jsx-runtime')),
  'react-native': {
    View: host('View'), TouchableOpacity: host('TouchableOpacity'),
    FlatList: props => {
      flatRenders++
      return React.createElement('FlatList', { data: props.data }, props.data.length
        ? props.data.map((item, index) => React.createElement(React.Fragment, { key: props.keyExtractor(item) }, props.renderItem({ item, index })))
        : props.ListEmptyComponent)
    },
  },
  '@/store/theme/hook': { useTheme: () => theme },
  '@/lang': { useI18n: () => t },
  '@/components/common/Text': { __esModule: true, default: ({ children, ...props }) => {
    if (typeof children === 'string' && children.startsWith('song:')) rowRenders.set(children, (rowRenders.get(children) || 0) + 1)
    return React.createElement('Text', props, children)
  } },
  '@/components/common/Icon': { Icon: host('Icon') },
  '@/utils/tools': { createStyle: x => x, confirmDialog: async() => true },
  '@/utils/common': { sizeFormate: x => `${x}B` },
  '@/core/download': Object.fromEntries(['clearCompleted', 'pause', 'remove', 'start'].map(name => [name, (...args) => { calls.push([name, ...args]) }])),
}
const originalLoad = Module._load
Module._load = function(request, parent, isMain) {
  if (Object.hasOwn(stubs, request)) return stubs[request]
  return originalLoad.call(this, request, parent, isMain)
}
const store = require(path.join(SRC, 'store/download/state'))
const action = require(path.join(SRC, 'store/download/action')).default
const hooks = require(path.join(SRC, 'store/download/hook'))
const Download = require(path.join(SRC, 'screens/Home/Views/Download')).default
const task = (id, status = 'run') => ({
  id, status, isComplate: false, statusText: 'downloading', progress: 0, speed: '', downloaded: 0, total: 100,
  metadata: { musicInfo: { id, name: `song:${id}`, singer: 'singer', meta: { picUrl: 'before', nested: ['old'] } }, url: null, quality: '320k', ext: 'mp3', fileName: `${id}.mp3`, filePath: `/${id}.mp3` },
})
const check = (name, fn) => { fn(); console.log(`PASS ${name}`) }
async function main() {
  const a = task('a'), b = task('b', 'completed')
  b.processing = true
  action.setList([a, b])
  await flush()
  const ids = store.getStructureSnapshot(), old = store.getSnapshot(), count = store.getCountSnapshot()
  check('stable frozen snapshots, detached nested metadata, processing counts as active', () => {
    assert.equal(store.getSnapshot(), old)
    assert.equal(store.getStructureSnapshot(), ids)
    assert.equal(store.getCountSnapshot(), count)
    assert.deepEqual(count, { total: 2, completed: 0, active: 2 })
    for (const value of [old, ids, count, old[0], old[0].metadata, old[0].metadata.musicInfo.meta.nested]) assert(Object.isFrozen(value))
  })
  const notices = { legacy: 0, structure: 0, count: 0, a: 0, b: 0, missing: 0 }
  const unsubs = [
    store.subscribe(() => notices.legacy++), store.subscribeStructure(() => notices.structure++),
    store.subscribeCount(() => notices.count++),
    ...['a', 'b', 'missing'].map(id => store.subscribeTask(id, () => notices[id]++)),
  ]
  a.progress = 20
  a.metadata.musicInfo.meta.picUrl = 'after'
  a.metadata.musicInfo.meta.nested.push('new')
  action.updateTask(a)
  a.progress = 40
  action.updateTask(a)
  check('synchronous snapshots; old snapshots immutable; unrelated references stable', () => {
    assert.equal(store.getTaskSnapshot('a').progress, 40)
    assert.equal(old[0].progress, 0)
    assert.equal(old[0].metadata.musicInfo.meta.picUrl, 'before')
    assert.deepEqual(old[0].metadata.musicInfo.meta.nested, ['old'])
    assert.equal(store.getTaskSnapshot('b'), old[1])
    assert.equal(store.getStructureSnapshot(), ids)
    assert.equal(store.getCountSnapshot(), count)
    assert.notEqual(store.getSnapshot(), old)
    assert.equal(store.getSnapshot()[1], old[1])
    assert.equal(notices.a, 0)
  })
  await flush()
  check('one notification per touched channel per microtask, no unrelated listeners', () => {
    assert.deepEqual(notices, { legacy: 1, structure: 0, count: 0, a: 1, b: 0, missing: 0 })
  })
  b.processing = false
  action.updateTask(b)
  await flush()
  check('processing transition updates incremental completed count', () => {
    assert.deepEqual(store.getCountSnapshot(), { total: 2, completed: 1, active: 1 })
    assert.equal(notices.count, 1)
  })
  const replacement = task('a')
  replacement.metadata.musicInfo.name = 'song:replacement'
  action.setList([replacement, b])
  await flush()
  const version = store.getVersion()
  action.updateTask(a)
  check('same-ID replacement preserves structure and rejects stale identity', () => {
    assert.equal(store.getStructureSnapshot(), ids)
    assert.equal(store.getTaskSnapshot('a').metadata.musicInfo.name, 'song:replacement')
    assert.equal(store.getVersion(), version)
  })
  action.removeTasks(['a'])
  assert.equal(store.getTaskSnapshot('a'), undefined)
  action.addTasks([a], 'top')
  await flush()
  check('delete/re-add delivers latest identity, no cached stale task', () => {
    assert.equal(store.getTaskSnapshot('a').progress, 40)
    assert.deepEqual(store.getStructureSnapshot(), ['a', 'b'])
    action.updateTask(replacement)
    assert.equal(store.getTaskSnapshot('a').progress, 40)
  })
  for (const location of ['top', 'bottom']) {
    const fresh = task('a')
    fresh.progress = 71
    action.addTasks([fresh], location)
    assert.equal(store.default.list.filter(item => item.id === 'a').length, 1)
    assert.equal(store.getTaskSnapshot('a').progress, 71)
    action.updateTask(a)
    assert.equal(store.getTaskSnapshot('a').progress, 71)
  }
  action.setList([a, b])
  console.log('PASS same-ID add replaces identity at either insertion location')
  action.clearCompleted()
  assert.deepEqual(store.getStructureSnapshot(), ['a'])
  a.status = 'completed'
  a.processing = true
  action.refresh()
  action.clearCompleted()
  assert.equal(store.getCountSnapshot().active, 1)
  assert.equal(store.getStructureSnapshot().length, 1)
  unsubs.forEach(fn => fn())
  await flush()
  let reentrant = 0
  const off = store.subscribeTask('a', () => {
    reentrant++
    if (reentrant === 1) { a.progress++; action.updateTask(a) }
  })
  action.updateTask(a)
  await flush(); await flush()
  assert.equal(reentrant, 2)
  off()
  check('reentrant writes are not lost; unsubscription works', () => {
    action.updateTask(a)
    assert.equal(reentrant, 2)
  })
  await flush()

  // Guards fail on traversal even if wall-clock benchmarks happen to look fast.
  let guarded = false, allowed
  const large = Array.from({ length: 30000 }, (_, index) => new Proxy(task(`large:${index}`), {
    get(target, key) {
      if (guarded && target.id !== allowed) throw Error(`Read unrelated task ${target.id}`)
      return target[key]
    },
    ownKeys(target) {
      if (guarded && target.id !== allowed) throw Error('Cloned unrelated task')
      return Reflect.ownKeys(target)
    },
  }))
  action.setList(large)
  await flush()
  const target = large[15000]
  allowed = target.id
  let targetNotices = 0, unrelatedNotices = 0
  const largeUnsubs = large.map(item => store.subscribeTask(item.id, () => {
    if (item === target) targetNotices++
    else unrelatedNotices++
  }))
  const stableIds = store.getStructureSnapshot(), stableCount = store.getCountSnapshot()
  const originalList = store.default.list
  store.default.list = new Proxy(originalList, { get() { throw Error('Progress accessed the full list') } })
  const arrayMethods = ['map', 'filter', 'forEach', 'reduce', 'slice', 'includes', 'find', 'findIndex', 'some', 'every', Symbol.iterator]
  const mapMethods = ['keys', 'values', 'entries', 'forEach', Symbol.iterator]
  const originals = []
  for (const [proto, methods] of [[Array.prototype, arrayMethods], [Map.prototype, mapMethods]]) {
    for (const method of methods) {
      const original = proto[method]
      originals.push([proto, method, original])
      proto[method] = function(...args) {
        if ((Array.isArray(this) ? this.length : this.size) > 1000) throw Error(`Forbidden large-list traversal: ${String(method)}`)
        return original.apply(this, args)
      }
    }
  }
  guarded = true
  const startTime = performance.now()
  try {
    for (let i = 0; i < 2000; i++) {
      target.progress = i
      action.updateTask(target)
      assert.equal(store.getTaskSnapshot(allowed).progress, i)
      assert.equal(store.getStructureSnapshot(), stableIds)
      assert.equal(store.getCountSnapshot(), stableCount)
    }
    await flush()
  } finally {
    guarded = false
    // Cannot iterate originals until Array iteration has been restored.
    for (let i = 0; i < originals.length; i++) {
      const entry = originals[i]
      entry[0][entry[1]] = entry[2]
    }
    store.default.list = originalList
  }
  assert.equal(targetNotices, 1)
  assert.equal(unrelatedNotices, 0)
  largeUnsubs.forEach(unsubscribe => unsubscribe())
  console.log(`PASS 30,000 tasks/subscriptions / 2,000 progress writes + notification flush, traversal forbidden (${(performance.now() - startTime).toFixed(1)}ms)`)

  const x = task('x'), y = task('y')
  action.setList([x, y])
  await flush()
  let tree, legacyTree, legacyRenders = 0
  const Legacy = () => { legacyRenders++; return React.createElement('Legacy', { list: hooks.useDownloadList() }) }
  await act(async() => {
    tree = renderer.create(React.createElement(Download))
    legacyTree = renderer.create(React.createElement(Legacy))
  })
  const initialFlat = flatRenders, initialX = rowRenders.get('song:x'), initialY = rowRenders.get('song:y')
  const initialLegacy = legacyRenders
  await act(async() => {
    x.progress = 42; x.statusText = 'progress:42'; action.updateTask(x)
    x.progress = 43; x.statusText = 'progress:43'; action.updateTask(x)
    await flush()
  })
  check('actual Download UI: progress rerenders only touched row; legacy hook remains live', () => {
    assert.equal(flatRenders, initialFlat)
    assert.equal(rowRenders.get('song:x'), initialX + 1)
    assert.equal(rowRenders.get('song:y'), initialY)
    assert.equal(legacyRenders, initialLegacy + 1)
    assert.equal(legacyTree.root.findByType('Legacy').props.list[0].progress, 43)
    assert(JSON.stringify(tree.toJSON()).includes('progress:43'))
  })
  await act(async() => {
    x.status = 'completed'; x.processing = true; action.updateTask(x); await flush()
  })
  assert(!JSON.stringify(tree.toJSON()).includes('download_clear_completed'))
  await act(async() => { x.processing = false; action.updateTask(x); await flush() })
  assert(JSON.stringify(tree.toJSON()).includes('download_clear_completed'))
  const newer = task('x')
  newer.metadata.musicInfo.name = 'song:new-name'
  newer.metadata.quality = 'flac'
  await act(async() => { action.setList([newer, y]); await flush() })
  check('actual UI: processing toolbar, same-ID metadata replacement', () => {
    assert(JSON.stringify(tree.toJSON()).includes('song:new-name'))
    assert(JSON.stringify(tree.toJSON()).includes('download_quality_flac'))
    assert(!JSON.stringify(tree.toJSON()).includes('download_clear_completed'))
  })
  // Exercise callbacks attached to the latest row snapshot.
  const play = tree.root.findAllByType('TouchableOpacity').find(button => button.findAllByType('Icon').some(icon => icon.props.name === 'pause'))
  await act(async() => { play.props.onPress() })
  assert.deepEqual(calls.pop(), ['pause', ['x']])
  await act(async() => { action.removeTasks(['x']); await flush() })
  assert(!JSON.stringify(tree.toJSON()).includes('song:new-name'))
  await act(async() => { action.addTasks([newer], 'top'); await flush() })
  assert(JSON.stringify(tree.toJSON()).includes('song:new-name'))
  await act(async() => { tree.unmount(); legacyTree.unmount() })
  let selectedTree, selectedRenders = 0
  const Selected = ({ id }) => {
    selectedRenders++
    return React.createElement('Selected', { task: hooks.useDownloadTask(id) })
  }
  await act(async() => { selectedTree = renderer.create(React.createElement(Selected, { id: 'x' })) })
  await act(async() => { selectedTree.update(React.createElement(Selected, { id: 'y' })) })
  const beforeSwitch = selectedRenders
  await act(async() => { newer.progress++; action.updateTask(newer); await flush() })
  assert.equal(selectedRenders, beforeSwitch)
  await act(async() => { y.progress = 99; action.updateTask(y); await flush() })
  assert.equal(selectedTree.root.findByType('Selected').props.task.progress, 99)
  await act(async() => { selectedTree.unmount() })
  console.log('PASS actual UI deletion/re-add, latest callbacks and cleanup')
  console.log('ALL DOWNLOAD SUBSCRIPTION CHECKS PASSED')
}
main().catch(error => { console.error(error); process.exitCode = 1 })
