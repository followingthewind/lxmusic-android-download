import AsyncStorage from '@react-native-async-storage/async-storage'
import { log } from '@/utils/log'

const partKeyArrPrefix = '@___PART_A___'
const partKeyPrefixRxp = /^@___PART___/
const partKeyArrPrefixRxp = /^@___PART_A___/
const keySplit = ','
const limit = 500000

// Readers hold the same queue slot until all their chunks have been consumed.
// This protects calls through this module; direct native storage users bypass it.
let operations: Promise<unknown> = Promise.resolve()
const serialize = async <T>(run: () => Promise<T>): Promise<T> => {
  const result = operations.then(run)
  operations = result.catch(() => {})
  return result
}
let revision = 0
const chunkKeys = (value: string | null): string[] => {
  if (!value) return []
  if (partKeyPrefixRxp.test(value)) return value.replace(partKeyPrefixRxp, '').split(keySplit)
  if (partKeyArrPrefixRxp.test(value)) {
    const keys: unknown = JSON.parse(value.replace(partKeyArrPrefixRxp, ''))
    if (!Array.isArray(keys) || keys.some(key => typeof key !== 'string')) throw new SyntaxError('Invalid storage chunk keys')
    return keys as string[]
  }
  return []
}
// Persist candidates BEFORE staging or changing a root. A rejected native call
// may already have committed; cleanup must inspect the actual roots, not its ack.
const garbageKey = '@___STORAGE_GC_V1___'
const rememberChunks = async(keys: string[]) => {
  const saved = await AsyncStorage.getItem(garbageKey)
  const candidates = new Set<string>(saved ? JSON.parse(saved) as string[] : [])
  for (const key of keys) candidates.add(key)
  if (candidates.size) await AsyncStorage.setItem(garbageKey, JSON.stringify([...candidates]))
}
const collectChunks = async() => {
  try {
    const saved = await AsyncStorage.getItem(garbageKey)
    if (!saved) return
    const candidates = JSON.parse(saved) as string[]
    const keys = await AsyncStorage.getAllKeys()
    const values = await AsyncStorage.multiGet(keys)
    const scanned = new Set(values.map(([key]) => key))
    if (values.length !== keys.length || keys.some(key => !scanned.has(key))) {
      throw new Error('Incomplete storage root scan')
    }
    const referenced = new Set<string>()
    const roots = new Set<string>()
    for (const [key, value] of values) {
      if (key === garbageKey) continue
      const chunks = chunkKeys(value)
      if (chunks.length) roots.add(key)
      for (const chunk of chunks) referenced.add(chunk)
    }
    // Legacy roots can share chunks (even keys which are themselves manifests).
    // Never infer ownership from a chunk name.
    const unused = candidates.filter(key => key !== garbageKey && !referenced.has(key) && !roots.has(key))
    if (unused.length) await AsyncStorage.multiRemove(unused)
    const removed = new Set(unused)
    const retained = candidates.filter(key => !removed.has(key))
    // Keep live candidates: their root might have committed with a lost ack.
    if (retained.length) await AsyncStorage.setItem(garbageKey, JSON.stringify(retained))
    else await AsyncStorage.removeItem(garbageKey)
  } catch (e: any) {
    // Failed scans delete nothing; failed cleanup keeps the durable retry record.
    log.error('storage cleanup failed:', e.message)
  }
}

const buildData = (key: string, value: any, datas: Array<[string, string]>) => {
  let valueStr = JSON.stringify(value)
  if (valueStr.length <= limit) {
    datas.push([key, valueStr])
    return
  }

  const partKeys = []
  const generation = `${Date.now().toString(36)}-${++revision}-${Math.random().toString(36).slice(2)}`
  for (let i = 0; i * limit < valueStr.length; i++) {
    let partKey = `${partKeyArrPrefix}${key}:${generation}:${i}`
    partKeys.push(partKey)
    datas.push([partKey, valueStr.substring(i * limit, (i + 1) * limit)])
  }
  datas.push([key, partKeyArrPrefix + JSON.stringify(partKeys)])
}

// Read both the pre-1.4 comma format and the array format, including old fixed
// chunk names. Missing pieces must reject, never silently parse truncated JSON.
const handleGetData = async<T>(partKeys: string): Promise<T> => {
  const keys = chunkKeys(partKeys)
  const datas = new Map(await AsyncStorage.multiGet(keys))
  const parts = keys.map(key => {
    const part = datas.get(key)
    if (part == null) throw new SyntaxError('Missing storage chunk')
    return part
  })
  return JSON.parse(parts.join(''))
}

// Called only while holding the queue; each root is an independent commit.
const savePrepared = async(datas: Array<[string, string]>) => {
  const [key, value] = datas[datas.length - 1]
  const oldChunks = chunkKeys(await AsyncStorage.getItem(key))
  const chunks = datas.slice(0, -1)
  await collectChunks()
  await rememberChunks([...oldChunks, ...chunks.map(([chunk]) => chunk)])
  try {
    if (chunks.length) await AsyncStorage.multiSet(chunks)
    await AsyncStorage.setItem(key, value)
  } finally {
    await collectChunks()
  }
}

export const saveData = async(key: string, value: any) => {
  // Capture the value at invocation, before waiting for other operations.
  const datas: Array<[string, string]> = []
  buildData(key, value, datas)
  return serialize(async() => {
    try {
      await savePrepared(datas)
    } catch (e: any) {
      log.error('storage error[saveData]:', key, e.message)
      throw e
    }
  })
}

export const getData = async<T = unknown>(key: string): Promise<T | null> => serialize(async() => {
  let value: string | null
  try {
    value = await AsyncStorage.getItem(key)
  } catch (e: any) {
    // error reading value
    log.error('storage error[getData]:', key, e.message)
    throw e
  }
  if (value && (partKeyPrefixRxp.test(value) || partKeyArrPrefixRxp.test(value))) {
    return handleGetData<T>(value)
  } else if (value == null) return value
  return JSON.parse(value)
})

export const removeData = async(key: string) => serialize(async() => {
  try {
    const chunks = chunkKeys(await AsyncStorage.getItem(key))
    await collectChunks()
    await rememberChunks(chunks)
    try { await AsyncStorage.removeItem(key) } finally { await collectChunks() }
  } catch (e: any) {
    log.error('storage error[removeData]:', key, e.message)
    throw e
  }
})

export const getAllKeys = async() => serialize(async() => {
  let keys
  try {
    keys = await AsyncStorage.getAllKeys()
  } catch (e: any) {
    // read key error
    log.error('storage error[getAllKeys]:', e.message)
    throw e
  }

  return keys
})


export const getDataMultiple = async<T extends readonly string[]>(keys: T) => {
  const requested = [...keys]
  return serialize(async() => {
    try {
      const datas = new Map(await AsyncStorage.multiGet(requested))
      const results: Array<[string, unknown]> = []
      // Await each chunk read before leaving the queue, including error paths.
      for (const key of requested) {
        const value = datas.get(key) ?? null
        results.push([key, value && (partKeyPrefixRxp.test(value) || partKeyArrPrefixRxp.test(value))
          ? await handleGetData(value)
          : value == null ? null : JSON.parse(value) as unknown])
      }
      return results as { [K in keyof T]: [T[K], unknown] }
    } catch (e: any) {
      log.error('storage error[getDataMultiple]:', e.message)
      throw e
    }
  })
}

export const saveDataMultiple = async(datas: Array<[string, any]>) => {
  // Snapshot all inputs before queueing or mutating native storage.
  const prepared = datas.map(([key, value]) => {
    const entries: Array<[string, string]> = []
    buildData(key, value, entries)
    return entries
  })
  return serialize(async() => {
    try {
      // Fail fast, with per-root durability, not a cross-key transaction.
      for (const entries of prepared) await savePrepared(entries)
    } catch (e: any) {
      log.error('storage error[saveDataMultiple]:', e.message)
      throw e
    }
  })
}


// Short URL strings are unchunked. Compare and remove within one queue slot
// so a late player error cannot delete a newer URL saved by another consumer.
export const removeMatchingStrings = async(keys: string[], expected: string) => serialize(async() => {
  const encoded = JSON.stringify(expected)
  const entries = await AsyncStorage.multiGet(keys)
  const matches = entries.filter(([, value]) => value === encoded).map(([key]) => key)
  if (matches.length) await AsyncStorage.multiRemove(matches)
})

export const removeDataMultiple = async(keys: string[]) => {
  const requested = [...keys]
  return serialize(async() => {
    if (!requested.length) return
    try {
      const datas = await AsyncStorage.multiGet(requested)
      await collectChunks()
      await rememberChunks(datas.flatMap(([, value]) => chunkKeys(value)))
      try { await AsyncStorage.multiRemove(requested) } finally { await collectChunks() }
    } catch (e: any) {
      log.error('storage error[removeDataMultiple]:', e.message)
      throw e
    }
  })
}

export const clearAll = async() => serialize(async() => {
  try {
    await AsyncStorage.clear()
  } catch (e: any) {
    // clear error
    log.error('storage error[clearAll]:', e.message)
    throw e
  }
})

export { useAsyncStorage } from '@react-native-async-storage/async-storage'
