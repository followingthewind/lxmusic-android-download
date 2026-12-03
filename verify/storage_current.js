// Standalone production-storage fault tests. No hooks/history/common/daily imports.
// node verify/storage_current.js [alternate-storage.ts] (run from lxwork)
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const vm = require('node:vm')
const ts = require('../src/node_modules/typescript')
const source = path.resolve(process.argv[2] || path.join(__dirname, '../src/src/plugins/storage.ts'))
const compiled = ts.transpileModule(fs.readFileSync(source, 'utf8'), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020, esModuleInterop: true },
}).outputText
const prefix = '@___PART_A___'
const journal = '@___STORAGE_GC_V1___'
const one = { text: 'a'.repeat(600000) }
const two = { text: 'b'.repeat(600000) }
const tick = () => new Promise(resolve => setImmediate(resolve))
const deferred = () => {
  let release
  const promise = new Promise(resolve => { release = resolve })
  return { promise, resolve: release }
}
const harness = () => {
  const disk = new Map()
  const events = []
  const errors = []
  let intercept = async() => {}
  const invoke = async(op, args, action) => {
    events.push([op, ...args])
    await intercept(op, args, 'before')
    const result = action()
    await intercept(op, args, 'after')
    return result
  }
  const native = {
    getItem: key => invoke('getItem', [key], () => disk.get(key) ?? null),
    setItem: (key, value) => invoke('setItem', [key, value], () => { disk.set(key, value) }),
    multiGet: keys => invoke('multiGet', [[...keys]], () => keys.map(key => [key, disk.get(key) ?? null])),
    // Per-entry operations deliberately allow partial native batches.
    multiSet: async pairs => {
      for (const [key, value] of pairs) {
        await invoke(key.startsWith(prefix) ? 'chunkSet' : 'setItem', [key, value], () => { disk.set(key, value) })
      }
    },
    removeItem: key => invoke('removeItem', [key], () => { disk.delete(key) }),
    multiRemove: async keys => {
      await invoke('multiRemove', [[...keys]], () => {})
      for (const key of keys) await invoke('removeEntry', [key], () => { disk.delete(key) })
    },
    getAllKeys: () => invoke('getAllKeys', [], () => [...disk.keys()]),
    clear: () => invoke('clear', [], () => { disk.clear() }),
  }
  const load = () => {
    const module = { exports: {} }
    vm.runInNewContext(compiled, {
      module,
      exports: module.exports,
      require(name) {
        if (name === '@react-native-async-storage/async-storage') return native
        if (name === '@/utils/log') return { log: { error: (...args) => errors.push(args) } }
        throw Error(`Unexpected production dependency: ${name}`)
      },
    }, { filename: source })
    return module.exports
  }
  const h = { disk, events, errors, native, s: load(), restart() { h.s = load() } }
  h.inject = fn => { intercept = fn }
  h.resetFault = () => { intercept = async() => {} }
  h.failOnce = (op, phase, match = () => true) => {
    let fired = false
    h.inject(async(actual, args, at) => {
      if (!fired && actual === op && phase === at && match(args)) {
        fired = true
        throw Error(`injected ${op} ${phase}`)
      }
    })
    return () => assert.equal(fired, true, `fault ${op}/${phase} must execute`)
  }
  return h
}
// Normalize VM-created objects; all native storage and failures remain real harness I/O.
const plain = value => JSON.parse(JSON.stringify(value))
const equal = (actual, expected) => assert.deepEqual(plain(actual), expected)
const chunkNames = h => [...h.disk.keys()].filter(key => key.startsWith(prefix))
const rootParts = (h, key) => JSON.parse(h.disk.get(key).slice(prefix.length))
const recover = async h => { h.resetFault(); h.restart(); await h.s.saveData('recovery-trigger', true) }
const noGarbage = h => {
  const live = new Set()
  for (const [key, value] of h.disk) {
    if (key === journal) continue
    if (value.startsWith(prefix)) JSON.parse(value.slice(prefix.length)).forEach(part => live.add(part))
    else if (value.startsWith('@___PART___')) value.slice('@___PART___'.length).split(',').forEach(part => live.add(part))
  }
  for (const key of chunkNames(h)) assert(live.has(key), `orphan ${key}`)
}
const cases = []
const test = (name, run) => cases.push([name, run])

for (const initial of ['small', one]) {
  test(`root failure preserves ${typeof initial === 'string' ? 'inline' : 'chunked'} old value`, async h => {
    await h.s.saveData('root', initial)
    const old = h.disk.get('root')
    const fired = h.failOnce('setItem', 'before', ([key]) => key === 'root')
    await assert.rejects(h.s.saveData('root', two), /injected/)
    fired(); h.resetFault()
    assert.equal(h.disk.get('root'), old)
    equal(await h.s.getData('root'), initial)
    noGarbage(h)
  })
}

test('partial chunk write fails without overwriting old generation', async h => {
  await h.s.saveData('root', one)
  const old = h.disk.get('root')
  const fired = h.failOnce('chunkSet', 'after')
  await assert.rejects(h.s.saveData('root', two), /injected/)
  fired(); h.resetFault()
  assert.equal(h.disk.get('root'), old)
  equal(await h.s.getData('root'), one)
  assert.equal(chunkNames(h).length, 2)
  noGarbage(h)
})

test('last chunk acknowledgement lost leaves old root and reclaims staging', async h => {
  await h.s.saveData('root', one)
  let writes = 0
  h.inject(async(op, args, phase) => {
    if (op === 'chunkSet' && phase === 'after' && ++writes === 2) throw Error('chunk ack lost')
  })
  await assert.rejects(h.s.saveData('root', two), /chunk ack/)
  assert.equal(writes, 2)
  h.resetFault()
  equal(await h.s.getData('root'), one)
  assert.equal(chunkNames(h).length, 2)
  noGarbage(h)
})

test('committed root with lost acknowledgement stays readable and reclaims old chunks', async h => {
  await h.s.saveData('root', one)
  const oldParts = rootParts(h, 'root')
  const fired = h.failOnce('setItem', 'after', ([key]) => key === 'root')
  await assert.rejects(h.s.saveData('root', two), /injected/)
  fired(); h.resetFault()
  equal(await h.s.getData('root'), two)
  oldParts.forEach(key => assert.equal(h.disk.has(key), false))
  noGarbage(h)
})

for (const mode of ['root-ack', 'partial-stage', 'success']) {
  test(`cleanup failure + module restart recovers ${mode}`, async h => {
    await h.s.saveData('root', one)
    let faulted = false
    h.inject(async(op, args, phase) => {
      if (op === 'multiRemove') throw Error('cleanup blocked')
      if (!faulted && mode === 'root-ack' && op === 'setItem' && args[0] === 'root' && phase === 'after') {
        faulted = true; throw Error('root ack lost')
      }
      if (!faulted && mode === 'partial-stage' && op === 'chunkSet' && phase === 'after') {
        faulted = true; throw Error('partial staging')
      }
    })
    if (mode === 'success') await h.s.saveData('root', two)
    else await assert.rejects(h.s.saveData('root', two), /ack|staging/)
    equal(await h.s.getData('root'), mode === 'partial-stage' ? one : two)
    assert(h.disk.has(journal))
    assert(chunkNames(h).length > 2)
    await recover(h)
    equal(await h.s.getData('root'), mode === 'partial-stage' ? one : two)
    assert.equal(chunkNames(h).length, 2)
    noGarbage(h)
    await h.s.removeData('root')
    assert.equal(chunkNames(h).length, 0)
    assert.equal(h.disk.has(journal), false)
  })
}

test('partial cleanup and lost journal-prune ack remain retryable', async h => {
  await h.s.saveData('root', one)
  const fired = h.failOnce('removeEntry', 'after')
  await h.s.saveData('root', 'inline')
  fired()
  assert.equal(chunkNames(h).length, 1)
  assert(h.disk.has(journal))
  await recover(h)
  assert.equal(chunkNames(h).length, 0)
  await h.s.saveData('root', one)
  const prune = h.failOnce('removeItem', 'after', ([key]) => key === journal)
  await h.s.saveData('root', 'inline')
  prune()
  await recover(h)
  assert.equal(chunkNames(h).length, 0)
  equal(await h.s.getData('root'), 'inline')
})

test('journal failure prevents root/chunk mutation, including lost journal ack', async h => {
  await h.s.saveData('root', one)
  const old = h.disk.get('root')
  const oldParts = new Set(rootParts(h, 'root'))
  for (const phase of ['before', 'after']) {
    // Ignore best-effort pruning of the existing journal; fail the durable
    // registration of NEW staging keys, which must abort before mutation.
    const fired = h.failOnce('setItem', phase, ([key, value]) => key === journal && JSON.parse(value).some(part => !oldParts.has(part)))
    await assert.rejects(h.s.saveData('root', two), /injected/)
    fired(); h.resetFault()
    assert.equal(h.disk.get('root'), old)
    equal(await h.s.getData('root'), one)
  }
  await recover(h)
  noGarbage(h)
})

for (const op of ['getAllKeys', 'multiGet']) {
  test(`failed ${op} root scan defers deletion until restart`, async h => {
    await h.s.saveData('root', one)
    h.inject(async(actual, args, phase) => {
      if (phase === 'before' && actual === op && (op !== 'multiGet' || args[0].includes(journal))) throw Error('scan failed')
    })
    await h.s.saveData('root', 'inline')
    assert.equal(chunkNames(h).length, 2)
    assert(h.disk.has(journal))
    await recover(h)
    assert.equal(chunkNames(h).length, 0)
    equal(await h.s.getData('root'), 'inline')
  })
}

test('incomplete root scan never deletes candidates', async h => {
  await h.s.saveData('root', one)
  const original = h.native.multiGet
  h.native.multiGet = async keys => {
    const rows = await original(keys)
    return keys.includes(journal) ? rows.filter(([key]) => key !== 'root') : rows
  }
  await h.s.saveData('root', two)
  assert.equal(chunkNames(h).length, 4)
  equal(await h.s.getData('root'), two)
  h.native.multiGet = original
  await recover(h)
  assert.equal(chunkNames(h).length, 2)
})

test('shared current and legacy chunks survive until last referencing root is removed', async h => {
  await h.s.saveData('root', one)
  h.disk.set('alias', h.disk.get('root'))
  await h.s.saveData('root', two)
  equal(await h.s.getData('alias'), one)
  assert.equal(chunkNames(h).length, 4)
  await h.s.removeDataMultiple(['alias'])
  assert.equal(chunkNames(h).length, 2)
  h.disk.set('legacy-piece', '{"v":1}')
  h.disk.set('legacy-a', '@___PART___legacy-piece')
  h.disk.set('legacy-b', '@___PART___legacy-piece')
  await h.s.removeData('legacy-a')
  equal(await h.s.getData('legacy-b'), { v: 1 })
  await h.s.removeDataMultiple(['legacy-b'])
  assert.equal(h.disk.has('legacy-piece'), false)
  noGarbage(h)
})

test('candidate which is itself a live manifest is protected', async h => {
  h.disk.set('piece', '{"v":1}')
  h.disk.set('manifest', '@___PART___piece')
  h.disk.set('obsolete', '@___PART___manifest')
  await h.s.removeData('obsolete')
  equal(await h.s.getData('manifest'), { v: 1 })
  await h.s.removeData('manifest')
  assert.equal(h.disk.has('piece'), false)
  assert.equal(h.disk.has('manifest'), false)
})

test('legacy comma/array formats, comma in key, exact boundary and missing pieces', async h => {
  h.disk.set('p0', '{"v":'); h.disk.set('p1', '1}')
  h.disk.set('legacy', '@___PART___p0,p1')
  h.disk.set('fixed,0', '{"fixed":true}')
  h.disk.set('legacy,array', prefix + JSON.stringify(['fixed,0']))
  equal(await h.s.getDataMultiple(['legacy,array', 'absent', 'legacy', 'legacy']), [
    ['legacy,array', { fixed: true }], ['absent', null], ['legacy', { v: 1 }], ['legacy', { v: 1 }],
  ])
  await h.s.saveDataMultiple([['legacy', two], ['legacy,array', false]])
  assert.equal(h.disk.has('p0'), false)
  assert.equal(h.disk.has('fixed,0'), false)
  // JSON string is exactly two limits long: no extra empty tail chunk.
  const boundary = 'x'.repeat(999998)
  await h.s.saveData('boundary', boundary)
  assert.equal(rootParts(h, 'boundary').length, 2)
  equal(await h.s.getData('boundary'), boundary)
  h.disk.set('number-piece', '1')
  h.disk.set('broken', prefix + JSON.stringify(['number-piece', 'missing']))
  await assert.rejects(h.s.getData('broken'), /Missing storage chunk/)
  await assert.rejects(h.s.getDataMultiple(['legacy', 'broken']), /Missing storage chunk/)
  // Rejected reads must not poison the queue.
  await h.s.saveData('after-error', true)
  equal(await h.s.getData('after-error'), true)
})

test('queued writes capture inputs and preserve save/read/remove invocation order', async h => {
  const gate = deferred(); const entered = deferred()
  let held = false
  h.inject(async(op, args, phase) => {
    if (!held && op === 'chunkSet' && phase === 'before') {
      held = true; entered.resolve(); await gate.promise
    }
  })
  const mutable = { text: one.text }
  const p1 = h.s.saveData('same', mutable)
  mutable.text = 'mutated'
  const r1 = h.s.getData('same')
  const p2 = h.s.saveData('same', two)
  const r2 = h.s.getDataMultiple(['same'])
  const rm = h.s.removeData('same')
  const r3 = h.s.getData('same')
  await entered.promise
  let finished = false
  r1.then(() => { finished = true })
  await tick(); assert.equal(finished, false)
  gate.resolve()
  await p1; equal(await r1, one)
  await p2; equal(await r2, [['same', two]])
  await rm; assert.equal(await r3, null)
  assert.equal(chunkNames(h).length, 0)
})

for (const multiple of [false, true]) {
  test(`${multiple ? 'multi' : 'single'} reader holds old chunks until read completes`, async h => {
    await h.s.saveData('root', one)
    const oldParts = rootParts(h, 'root')
    const gate = deferred(); const entered = deferred()
    h.inject(async(op, args, phase) => {
      if (op === 'multiGet' && phase === 'before' && args[0].includes(oldParts[0]) && !args[0].includes(journal)) {
        entered.resolve(); await gate.promise
      }
    })
    const reading = multiple ? h.s.getDataMultiple(['root']) : h.s.getData('root')
    await entered.promise
    const writing = h.s.saveData('root', two)
    const removing = h.s.removeData('root')
    await tick()
    oldParts.forEach(key => assert(h.disk.has(key)))
    assert.equal(h.disk.get('root'), prefix + JSON.stringify(oldParts))
    gate.resolve()
    equal(await reading, multiple ? [['root', one]] : one)
    await writing; await removing
    assert.equal(chunkNames(h).length, 0)
  })
}

test('multi-key batch captures values/keys and queues before subsequent read/remove', async h => {
  const value = { text: one.text }
  const input = [['x', value], ['y', two]]
  const batch = h.s.saveDataMultiple(input)
  value.text = 'mutated'; input[1][0] = 'changed'
  const keys = ['y', 'x', 'x']
  const read = h.s.getDataMultiple(keys)
  keys[0] = 'changed'
  const removing = ['x', 'y']
  const remove = h.s.removeDataMultiple(removing)
  removing.length = 0
  await batch
  equal(await read, [['y', two], ['x', one], ['x', one]])
  await remove
  equal(await h.s.getDataMultiple(['x', 'y']), [['x', null], ['y', null]])
  assert.equal(chunkNames(h).length, 0)
  await h.s.saveDataMultiple([['dup', one], ['dup', two]])
  equal(await h.s.getData('dup'), two)
  noGarbage(h)
})

test('multi-key failure exposes per-root commits, never claims cross-key atomicity', async h => {
  await h.s.saveDataMultiple([['x', one], ['y', one], ['z', one]])
  const fired = h.failOnce('setItem', 'before', ([key]) => key === 'y')
  await assert.rejects(h.s.saveDataMultiple([['x', two], ['y', two], ['z', two]]), /injected/)
  fired(); h.resetFault()
  equal(await h.s.getDataMultiple(['x', 'y', 'z']), [['x', two], ['y', one], ['z', one]])
  noGarbage(h)
  // Serialization failure is caught before the first native write of the batch.
  const circular = {}; circular.self = circular
  await assert.rejects(h.s.saveDataMultiple([['x', one], ['bad', circular]]))
  equal(await h.s.getData('x'), two)
})

test('failed/ack-lost/partial removals preserve live roots and recover dead chunks', async h => {
  await h.s.saveDataMultiple([['x', one], ['y', two]])
  const failed = h.failOnce('removeItem', 'before', ([key]) => key === 'x')
  await assert.rejects(h.s.removeData('x'), /injected/)
  failed(); h.resetFault()
  equal(await h.s.getData('x'), one)
  const lost = h.failOnce('removeItem', 'after', ([key]) => key === 'x')
  await assert.rejects(h.s.removeData('x'), /injected/)
  lost(); h.resetFault()
  assert.equal(await h.s.getData('x'), null)
  equal(await h.s.getData('y'), two)
  await h.s.saveData('x', one)
  const partial = h.failOnce('removeEntry', 'after', ([key]) => key === 'x')
  await assert.rejects(h.s.removeDataMultiple(['x', 'y']), /injected/)
  partial(); h.resetFault()
  assert.equal(await h.s.getData('x'), null)
  equal(await h.s.getData('y'), two)
  noGarbage(h)
  await recover(h)
  noGarbage(h)
})

test('empty batches and queued clear/getAllKeys preserve ordering', async h => {
  await h.s.saveDataMultiple([])
  equal(await h.s.getDataMultiple([]), [])
  await h.s.removeDataMultiple([])
  const save = h.s.saveData('root', one)
  const keys = h.s.getAllKeys()
  const clear = h.s.clearAll()
  const read = h.s.getData('root')
  const after = h.s.saveData('after', true)
  await save
  assert((await keys).includes('root'))
  await clear; assert.equal(await read, null)
  await after; equal(await h.s.getAllKeys(), ['after'])
})

const main = async() => {
  let failed = 0
  for (const [name, run] of cases) {
    let timer
    try {
      await Promise.race([
        run(harness()),
        new Promise((resolve, reject) => { timer = setTimeout(() => reject(Error('case timed out')), 3000) }),
      ])
      console.log(`PASS ${name}`)
    } catch (error) {
      failed++
      console.error(`FAIL ${name}:`, error)
    } finally {
      clearTimeout(timer)
    }
  }
  console.log(`${cases.length - failed}/${cases.length} production storage cases passed`)
  if (failed) process.exitCode = 1
}
main().catch(error => { console.error(error); process.exitCode = 1 })
