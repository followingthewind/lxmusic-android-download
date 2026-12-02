import { getBatchMusicQualityInfo as wyQuality } from '@/utils/musicSdk/wy/quality_detail'
import { getBatchMusicQualityInfo as txQuality } from '@/utils/musicSdk/tx/quality_detail'
import { getBatchMusicQualityInfo as kgQuality } from '@/utils/musicSdk/kg/quality_detail'

type HighQuality = 'hires' | 'master' | 'atmos' | 'atmos_plus'
const HIGH_QUALITYS: HighQuality[] = ['master', 'atmos_plus', 'atmos', 'hires']

interface QualityInfo { _types: Record<string, { size: string }> }
const CACHE_TTL = 5 * 60 * 1000
const CACHE_LIMIT = 1000
const BATCH_SIZE = 30
const cache = new Map<string, { expires: number, info: QualityInfo }>()
interface InflightQuality {
  promise: Promise<QualityInfo | undefined>
  consumers: Set<() => boolean>
}
const inflight = new Map<string, InflightQuality>()
// 所有调用共享批次队列。网易批量接口内部逐曲并发，故同时仅运行一个批次。
let queue: Promise<void> = Promise.resolve()

const requestBatch = async(ids: Array<string | number>, source: LX.OnlineSource): Promise<Record<string, QualityInfo>> => {
  if (source === 'wy') return (wyQuality as any)(ids)
  if (source === 'tx') return (txQuality as any)(ids.map(id => ({ id }))).promise
  return (kgQuality as any)(ids).promise
}

const applyQuality = (item: LX.Music.MusicInfoOnline, info: QualityInfo | undefined) => {
  if (!info) return
  const meta = item.meta as any
  meta._qualitys ??= {}
  meta.qualitys ??= []
  let changed = false
  for (const q of HIGH_QUALITYS) {
    const sizeInfo = info._types[q]
    if (!sizeInfo) continue
    if (!meta._qualitys[q]) {
      meta._qualitys[q] = { ...sizeInfo }
      changed = true
    }
    if (!meta.qualitys.some((entry: { type: string }) => entry.type === q)) {
      meta.qualitys.push({ type: q, size: sizeInfo.size })
      changed = true
    }
  }
  if (changed) global.app_event.musicInfoUpdate(item)
}

/**
 * 补探测列表音质；相同歌曲共享请求，但为每个传入实例回填。
 * isCurrent 失效时停止未开始的请求和回填；其他有效调用仍可复用共享请求。
 */
export const supplementQuality = async(list: LX.Music.MusicInfoOnline[], source: LX.OnlineSource, isCurrent: () => boolean = () => true): Promise<void> => {
  if (!isCurrent()) return
  if (source !== 'wy' && source !== 'tx' && source !== 'kg') return
  const groups = new Map<string, { id: string | number, items: Set<LX.Music.MusicInfoOnline> }>()
  for (const item of list) {
    const meta = item.meta as any
    const id = source === 'wy' ? meta?.songId : source === 'tx' ? meta?.id : meta?.hash
    if (id == null || id === '') continue
    const key = `${source}:${String(id)}`
    let group = groups.get(key)
    if (!group) groups.set(key, group = { id, items: new Set() })
    group.items.add(item)
  }
  const now = Date.now()
  for (const [key, entry] of cache) {
    if (entry.expires <= now) cache.delete(key)
  }
  const missing: Array<{ key: string, id: string | number }> = []
  const pending: Array<Promise<void>> = []
  for (const [key, group] of groups) {
    const cached = cache.get(key)
    if (cached) {
      // LRU 淘汰；命中不延长 TTL。
      cache.delete(key)
      cache.set(key, cached)
      for (const item of group.items) {
        if (!isCurrent()) break
        applyQuality(item, cached.info)
      }
      continue
    }
    if (!inflight.has(key)) missing.push({ key, id: group.id })
  }
  for (let index = 0; index < missing.length; index += BATCH_SIZE) {
    const batch = missing.slice(index, index + BATCH_SIZE)
    const task = queue.then(async() => {
      try {
        // A shared request survives only while at least one consumer is current.
        const active = batch.filter(({ key }) => [...inflight.get(key)!.consumers].some(current => current()))
        if (!active.length) return undefined
        const map = await requestBatch(active.map(entry => entry.id), source)
        for (const { key, id } of active) {
          if (![...inflight.get(key)!.consumers].some(current => current())) continue
          // 成功但无音质同样缓存；请求失败则留给下次重试。
          if (!map[id]) continue
          const info = { _types: { ...map[id]._types } }
          cache.set(key, { expires: Date.now() + CACHE_TTL, info })
          while (cache.size > CACHE_LIMIT) cache.delete(cache.keys().next().value!)
        }
        return map
      } catch (err) {
        console.log('supplementQuality failed', err)
        return undefined
      }
    })
    queue = task.then(() => {})
    for (const { key, id } of batch) {
      const result = task.then(map => map?.[id] ? { _types: { ...map[id]._types } } : undefined)
        .finally(() => { inflight.delete(key) })
      inflight.set(key, { promise: result, consumers: new Set() })
    }
  }
  for (const [key, group] of groups) {
    const task = inflight.get(key)
    if (task) {
      task.consumers.add(isCurrent)
      pending.push(task.promise.then(info => {
        for (const item of group.items) {
          if (!isCurrent()) break
          applyQuality(item, info)
        }
      }))
    }
  }
  await Promise.all(pending)
}
