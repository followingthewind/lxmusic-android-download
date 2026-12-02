// Offline actual React component tests: node lxwork/verify/mylist_quality_ready.js
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const vm = require('node:vm')
const { EventEmitter } = require('node:events')
const ts = require('../src/node_modules/typescript')
process.env.NODE_ENV = 'test'
const rendererPath = '/app/user-packages/node/lib/node_modules/react-test-renderer'
const React = require(path.join(rendererPath, 'node_modules/react'))
const { create, act } = require(rendererPath)
const tick = () => new Promise(resolve => setImmediate(resolve))
const deferred = () => {
  let resolve, reject
  const promise = new Promise((_resolve, _reject) => { resolve = _resolve; reject = _reject })
  return { promise, resolve, reject }
}
const file = path.resolve(__dirname, '../src/src/screens/Home/Views/Mylist/MusicList/List.tsx')
const code = ts.transpileModule(fs.readFileSync(file, 'utf8'), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020, jsx: ts.JsxEmit.ReactJSX },
  fileName: file,
}).outputText
const song = (id, source = 'wy') => ({ id, source, meta: { _qualitys: { '320k': {} } } })

async function harness({ previousPending = false, jump = false } = {}) {
  const reads = []; const probes = []; const scrolls = []; const saves = []; const plays = []; const logs = []; const frames = []
  const previous = deferred()
  const state = { activeListId: 'A' }
  const player = { playMusicInfo: { listId: 'A' }, playInfo: { playIndex: 3 } }
  const events = { state_event: new EventEmitter(), app_event: new EventEmitter(), lx: { homePagerIdle: true, jumpMyListPosition: jump } }
  const FlatList = React.forwardRef((props, ref) => {
    React.useImperativeHandle(ref, () => ({
      scrollToIndex: value => scrolls.push(['index', JSON.parse(JSON.stringify(value))]),
      scrollToOffset: value => scrolls.push(['offset', JSON.parse(JSON.stringify(value))]),
    }))
    return React.createElement('FlatList', props, props.data.map((item, index) => React.cloneElement(props.renderItem({ item, index }), { key: props.keyExtractor(item) })))
  })
  const stubs = {
    react: React,
    'react/jsx-runtime': require(path.join(rendererPath, 'node_modules/react/jsx-runtime')),
    'react-native': { FlatList },
    '@/core/player/player': { playList: (...args) => { plays.push(args) } },
    '@/store/list/state': { default: state },
    '@/store/player/state': { default: player },
    '@/utils/data': {
      getListPrevSelectId: () => previous.promise,
      getListPosition: async id => id === 'A' ? 123 : 456,
      saveListPosition: async(...args) => { saves.push(args) },
    },
    '@/core/list': {
      getListMusics: id => { const gate = deferred(); reads.push({ id, ...gate }); return gate.promise },
      setActiveList: id => { state.activeListId = id; events.state_event.emit('mylistToggled', id) },
    },
    './ListItem': { default: props => React.createElement('Row', { ...props, qualityAtRender: Object.keys(props.item.meta._qualitys) }), ITEM_HEIGHT: 56 },
    '@/utils/tools': { createStyle: value => value, getRowInfo: () => ({ rowNum: 2 }) },
    '@/store/player/hook': { usePlayMusicInfo: () => player.playMusicInfo, usePlayInfo: () => player.playInfo },
    '@/store/list/hook': { useActiveListId: () => state.activeListId },
    '@/store/setting/hook': { useSettingValue: () => false },
    '@/core/music/qualitySupplement': {
      supplementQuality: async(list, source, isCurrent) => {
        const gate = deferred()
        probes.push({ list, source, isCurrent, ...gate })
        await gate.promise
        if (isCurrent()) list.forEach(item => { item.meta._qualitys.master = {} })
      },
    },
  }
  const exports = {}
  vm.runInNewContext(code, {
    exports,
    global: events,
    console: { log: (...args) => logs.push(args) },
    requestAnimationFrame: callback => { frames.push(callback); return frames.length },
    require: key => { assert(key in stubs, `Unexpected import ${key}`); return stubs[key] },
  }, { filename: file })
  const ref = React.createRef()
  let tree; let selects = 0
  await act(async() => {
    tree = create(React.createElement(exports.default, { ref, onShowMenu() {}, onMuiltSelectMode() { selects++ }, onSelectAll() {} }))
    if (!previousPending) previous.resolve('A')
    await tick()
  })
  return {
    reads,
    probes,
    scrolls,
    saves,
    plays,
    logs,
    frames,
    previous,
    player,
    state,
    events,
    ref,
    get selects() { return selects },
    rows: () => tree.root.findAllByType('Row'),
    ids: () => Array.from(tree.root.findByType('FlatList').props.data, item => item.id),
    scrollHandler: () => tree.root.findByType('FlatList').props.onScroll,
    hidden: () => tree.root.findByType('FlatList').props.accessibilityElementsHidden,
    async run(fn) { await act(async() => { fn(); await tick() }) },
    async read(index, list) { await this.run(() => reads[index].resolve(list)) },
    async probe(index, fail = false) { await this.run(() => fail ? probes[index].reject(Error('probe failure')) : probes[index].resolve()) },
    async frame() { await this.run(() => { const batch = frames.splice(0); batch.forEach(callback => callback()) }) },
    async flush() { for (let i = 0; i < 4 && frames.length; i++) await this.frame() },
    async toggle(id) { await this.run(() => { state.activeListId = id; events.state_event.emit('mylistToggled', id) }) },
    async update() { await this.run(() => events.app_event.emit('myListMusicUpdate', [state.activeListId])) },
    async unmount() { await this.run(() => tree.unmount()) },
  }
}

async function tests() {
  {
    const h = await harness()
    const list = Array.from({ length: 65 }, (_, i) => song(`wy-${i}`)).concat([song('tx', 'tx'), song('kg', 'kg'), song('local', 'local')])
    await h.read(0, list)
    assert.deepEqual(h.ids(), [])
    assert.deepEqual(h.probes.map(p => [p.source, p.list.length]), [['wy', 65], ['tx', 1], ['kg', 1]])
    await h.probe(0); await h.probe(1); await h.flush()
    assert.deepEqual(h.ids(), [], 'No partial batch before final source completes')
    await h.probe(2)
    assert.deepEqual(h.ids(), [], 'Commit waits for RAF')
    await h.flush()
    assert.equal(h.ids().length, 68)
    assert(h.rows().slice(0, 67).every(row => row.props.qualityAtRender.includes('master')))
    assert.deepEqual(h.scrolls, [['offset', { offset: 123, animated: false }]])
    const scroll = h.scrollHandler()
    await h.run(() => { scroll({ nativeEvent: { contentOffset: { y: 100 } } }); scroll({ nativeEvent: { contentOffset: { y: 200 } } }) })
    assert.deepEqual(h.saves, [['A', 200]])
    await h.run(() => h.ref.current.setIsMultiSelectMode(true))
    await h.run(() => h.rows()[0].props.onPress(list[0], 0)); await h.flush()
    assert.equal(h.ref.current.getSelectedList()[0].id, 'wy-0')
    await h.run(() => h.ref.current.setSelectMode('range'))
    await h.run(() => h.rows()[2].props.onPress(list[2], 2)); await h.flush()
    assert.equal(h.ref.current.getSelectedList().length, 3)
    await h.run(() => h.ref.current.selectAll(true))
    assert.equal(h.ref.current.getSelectedList().length, 68)
    await h.run(() => h.ref.current.setIsMultiSelectMode(false))
    await h.run(() => h.rows()[2].props.onPress(list[2], 2)); await h.flush()
    assert.deepEqual(h.plays, [['A', 2]])
    await h.run(() => h.ref.current.scrollToInfo(list[4]))
    assert.equal(h.scrolls.at(-1)[1].index, 2)
    await h.run(() => h.ref.current.scrollToTop())
    assert.equal(h.scrolls.at(-1)[1].offset, 0)
    await h.toggle('B'); await h.read(1, [song('B')]); await h.flush()
    assert.deepEqual(h.ids(), [], 'Switch never shows unprobed new batch')
    await h.probe(3); await h.flush()
    assert.deepEqual(h.ids(), ['B']); assert.equal(h.scrolls.at(-1)[1].offset, 456)
    await h.unmount()
    console.log('PASS initial full mixed batch (65+1+1), switch, selection, playback, search location and scroll restore/save')
  }
  {
    const h = await harness()
    await h.read(0, [song('old')]); await h.probe(0); await h.flush()
    const staleScroll = h.scrollHandler()
    const stalePress = h.rows()[0].props.onPress
    await h.run(() => stalePress(song('old'), 0))
    await h.update(); await h.read(1, [song('new')]); await h.flush()
    assert.deepEqual(h.ids(), ['old'], 'Keep previous layout while preparing event batch')
    assert(h.hidden(), 'Pending updates must not expose partial labels on existing shared row objects')
    assert.deepEqual(h.plays, [], 'Queued old row press is cancelled')
    await h.run(() => staleScroll({ nativeEvent: { contentOffset: { y: 99 } } }))
    assert.deepEqual(h.saves, [])
    await h.probe(1); await h.flush()
    assert.deepEqual(h.ids(), ['new']); assert(h.rows()[0].props.qualityAtRender.includes('master'))
    assert(!h.hidden(), 'Show completed batch after every quality probe settles')
    await h.run(() => staleScroll({ nativeEvent: { contentOffset: { y: 88 } } }))
    assert.deepEqual(h.saves, [], 'Old scroll closure remains invalid after completion')
    assert.equal(h.scrolls.length, 1, 'Ordinary event keeps scroll position')
    await h.unmount()
    console.log('PASS event waits with old layout hidden until all labels ready, cancels queued press and stale scroll callbacks')
  }
  for (const phase of ['read', 'probe', 'commit RAF', 'scroll RAF']) {
    const h = await harness()
    if (phase !== 'read') await h.read(0, [song('initial')])
    if (phase.includes('RAF')) await h.probe(0)
    if (phase === 'scroll RAF') await h.frame()
    await h.update(); await h.read(1, [song('event')]); await h.probe(h.probes.length - 1)
    if (phase === 'read') await h.read(0, [song('initial')])
    if (phase === 'probe') await h.probe(0)
    await h.flush()
    assert.deepEqual(h.ids(), ['event'], `Event supersedes initial ${phase}`)
    assert.equal(h.scrolls.length, 1, 'Event preserves pending initial restoration')
    assert.equal(h.scrolls[0][1].offset, 123)
    await h.unmount()
    console.log(`PASS event overrides initial ${phase} and restores position once`)
  }
  for (const phase of ['read', 'probe', 'commit RAF', 'scroll RAF']) {
    const h = await harness()
    if (phase !== 'read') await h.read(0, [song('A-old')])
    if (phase.includes('RAF')) await h.probe(0)
    if (phase === 'scroll RAF') await h.frame()
    const oldScroll = h.scrollHandler()
    await h.toggle('B'); await h.toggle('A')
    await h.read(2, [song('A-fresh')]); await h.probe(h.probes.length - 1)
    await h.read(1, [song('B-old')])
    if (phase === 'read') await h.read(0, [song('A-old')])
    if (phase === 'probe') {
      assert.equal(h.probes[0].isCurrent(), false)
      await h.probe(0)
      assert(!h.probes[0].list[0].meta._qualitys.master)
    }
    await h.flush()
    assert.deepEqual(h.ids(), ['A-fresh'])
    assert.equal(h.scrolls.length, 1)
    await h.run(() => oldScroll({ nativeEvent: { contentOffset: { y: 33 } } }))
    assert.deepEqual(h.saves, [])
    await h.unmount()
    console.log(`PASS A-B-A rejects stale ${phase}, fill and scroll closure despite matching ID`)
  }
  {
    const h = await harness()
    await h.read(0, [song('ready')]); await h.probe(0); await h.flush()
    await h.update(); await h.read(1, [song('event-old')])
    await h.update(); await h.read(2, [song('event-new')]); await h.probe(2)
    await h.probe(1); await h.flush()
    assert.deepEqual(h.ids(), ['event-new'])
    await h.run(() => h.events.app_event.emit('jumpListPosition'))
    await h.toggle('B'); await h.flush()
    assert.equal(h.scrolls.length, 1, 'Stale jump RAF cannot act on the switched list')
    await h.read(3, [song('B-local', 'local')]); await h.flush()
    assert.equal(h.scrolls.at(-1)[0], 'offset')
    await h.unmount()
    console.log('PASS latest event wins over older event probe; switch invalidates queued playback jump')
  }
  {
    const h = await harness({ previousPending: true })
    await h.toggle('B'); await h.run(() => h.previous.resolve('A'))
    assert.deepEqual(h.reads.map(r => r.id), ['B'])
    await h.read(0, [song('local', 'local')]); await h.flush()
    assert.deepEqual(h.ids(), ['local']); assert.equal(h.probes.length, 0)
    await h.unmount()
    console.log('PASS late previous-list lookup cannot override switch; local skips probes')
  }
  {
    const h = await harness()
    await h.read(0, [song('wy'), song('tx', 'tx')])
    await h.probe(0, true); await h.flush()
    assert.deepEqual(h.ids(), [], 'Failure still waits for remaining source')
    await h.probe(1); await h.flush()
    assert.deepEqual(h.ids(), ['wy', 'tx'])
    assert.deepEqual(h.rows()[0].props.qualityAtRender, ['320k'])
    assert(h.rows()[1].props.qualityAtRender.includes('master'))
    assert(h.logs.some(args => args[0] === 'mylist quality failed'))
    await h.update(); await h.run(() => h.reads[1].reject(Error('read failure'))); await h.flush()
    assert.deepEqual(h.ids(), ['wy', 'tx'])
    await h.update(); await h.read(2, []); await h.flush()
    assert.deepEqual(h.ids(), [])
    assert.equal(h.probes.length, 2)
    await h.unmount()
    console.log('PASS rejected quality records failure and displays existing tags; read failure recovers; empty batch finishes')
  }
  {
    const h = await harness({ jump: true })
    await h.read(0, [song('playing')])
    await h.run(() => h.events.app_event.emit('jumpListPosition')); await h.flush()
    assert.equal(h.scrolls.length, 0)
    await h.probe(0); await h.flush()
    assert.deepEqual(h.scrolls, [['index', { index: 1, viewPosition: 0.3, animated: false }]])
    h.player.playMusicInfo.listId = 'B'
    await h.run(() => h.events.app_event.emit('jumpListPosition')); await h.flush()
    await h.read(1, [song('B')]); await h.probe(1); await h.flush()
    assert.equal(h.state.activeListId, 'B'); assert.equal(h.scrolls.at(-1)[0], 'index')
    await h.unmount()
    console.log('PASS pending playback jump waits for quality; jump switches list and locates row')
  }
  for (const phase of ['previous', 'read', 'probe', 'commit RAF', 'scroll RAF', 'jump RAF']) {
    const h = await harness({ previousPending: phase === 'previous' })
    if (['probe', 'commit RAF', 'scroll RAF'].includes(phase)) await h.read(0, [song('late')])
    if (phase.includes('RAF') && phase !== 'jump RAF') await h.probe(0)
    if (phase === 'scroll RAF') await h.frame()
    if (phase === 'jump RAF') await h.run(() => h.events.app_event.emit('jumpListPosition'))
    await h.unmount()
    if (phase === 'previous') await h.run(() => h.previous.resolve('B'))
    if (phase === 'read') await h.read(0, [song('late')])
    if (phase === 'probe') { assert.equal(h.probes[0].isCurrent(), false); await h.probe(0) }
    await h.flush()
    assert.equal(h.scrolls.length, 0)
    assert.equal(h.reads.length, phase === 'previous' ? 0 : 1)
    assert.equal(h.events.state_event.listenerCount('mylistToggled'), 0)
    assert.equal(h.events.app_event.listenerCount('myListMusicUpdate'), 0)
    assert.equal(h.events.app_event.listenerCount('jumpListPosition'), 0)
    console.log(`PASS unmount cancels ${phase} and removes listeners`)
  }
}
tests().catch(error => { console.error(error); process.exitCode = 1 })
