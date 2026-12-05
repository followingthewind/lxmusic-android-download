import musicSdk from '@/utils/musicSdk'
import { toNewMusicInfo } from '@/utils'
import { getData, saveData } from '@/plugins/storage'
import { getListMusics } from '@/core/list'
import { LIST_IDS } from '@/config/constant'
import listState from '@/store/list/state'
import { hasDislike } from '@/core/dislikeList'
import { supplementQuality } from '@/core/music/qualitySupplement'
import { getListenHistory, getTrackKey } from './history'
import { buildPreferences, getPreferenceLabels, hashNumber, scoreCandidates, selectDiverse, type Candidate, type BehaviorSeed } from './engine'
import { createSceneProfile, getSongTagProfile, mergeTagProfiles, SCENE_IDS, type DailyScene } from './tags'
import { getRecommendationExposures } from './exposure'

export type { DailyScene } from './tags'

export type DailyRecommendationSource = 'kw' | 'kg' | 'tx' | 'wy' | 'mg' | 'all'
export type Platform = Exclude<DailyRecommendationSource, 'all'>
export interface DailyRecommendationOptions { platforms?: Platform[], scene?: DailyScene, onCacheResolved?: (hit: boolean) => void }
export interface DailyRecommendationResult {
  /** UI-only provenance; never use an animation delay for cached results. */
  fromCache?: boolean
  platforms: Platform[]
  scene: DailyScene
  date: string
  source: DailyRecommendationSource
  list: LX.Music.MusicInfoOnline[]
  personalized: boolean
  artists: string[]
  tags: string[]
  failedSources: Platform[]
}
const platforms: Platform[] = ['kw', 'kg', 'tx', 'wy', 'mg']
const boards: Record<Platform, string[]> = {
  kw: ['16', '17'],
  kg: ['8888', '6666'],
  tx: ['26', '27'],
  wy: ['3778678', '3779629'],
  mg: ['27186466', '27553319'],
}
const CACHE = 'daily_personalized_cache_v2'
const sceneSearch: Record<Exclude<DailyScene, 'all'>, string> = {
  calm: '安静轻音乐', focus: '学习纯音乐', workout: '运动健身', night: '夜晚轻音乐', commute: '通勤驾驶',
}
// Canonical SDK order makes duplicate/reordered selections share one identity.
// Empty or wholly invalid selections use the legacy all-platform default.
export const normalizeDailyPlatforms = (selected?: Platform[]): Platform[] => {
  const normalized = platforms.filter(platform => Array.isArray(selected) && selected.includes(platform))
  return normalized.length ? normalized : [...platforms]
}
const requestKey = (source: DailyRecommendationSource, selected: Platform[], scene: DailyScene) => `${source}:${selected.join(',')}:${scene}`
const cacheKey = (result: DailyRecommendationResult) => `${result.date}:${requestKey(result.source, result.platforms, result.scene)}`
let writeQueue: Promise<void> = Promise.resolve()
let nonce = 0
interface RecommendationFlight {
  consumers: Set<() => boolean>
  promise: Promise<DailyRecommendationResult>
  cacheState?: boolean
  cacheListeners: Set<(hit: boolean) => void>
}
const flights = new Map<string, RecommendationFlight>()
const dateKey = () => {
  const date = new Date()
  return `${date.getFullYear()}-${date.getMonth() + 1}-${date.getDate()}`
}
const clone = <T>(value: T): T => JSON.parse(JSON.stringify(value)) as T
const assertCurrent = (current: () => boolean) => { if (!current()) throw new Error('Daily recommendation request expired') }
// Across scene switches and refreshes, timed-out SDK work still owns its slot
// until it really settles. The legacy SDK cannot abort all internal retries.
const NETWORK_LIMIT = 4
const PLATFORM_LIMIT = 2
let networkActive = 0
const platformActive = new Map<Platform, number>()
const networkQueue: Array<{ platform?: Platform, current: () => boolean, cancel: () => void, start: () => void }> = []
// Callers expose validity predicates rather than an abort event. One shared
// watchdog prunes canceled waiting work even when all platform slots are held.
let queueWatch: ReturnType<typeof setTimeout> | undefined
const pumpNetwork = () => {
  for (const task of [...networkQueue]) if (!task.current()) task.cancel()
  while (networkQueue.length) {
    if (networkActive >= NETWORK_LIMIT) break
    const index = networkQueue.findIndex(task => !task.platform || (platformActive.get(task.platform) ?? 0) < PLATFORM_LIMIT)
    if (index === -1) break
    networkQueue.splice(index, 1)[0].start()
  }
  if (!networkQueue.length) {
    if (queueWatch != null) clearTimeout(queueWatch)
    queueWatch = undefined
  } else if (queueWatch == null) {
    queueWatch = setTimeout(() => {
      queueWatch = undefined
      pumpNetwork()
    }, 100)
  }
}
// Queue waiting is bounded independently. A platform's budget starts on its first
// admission, not when all platforms are enqueued; recheck it at every admission.
const bounded = async<T>(run: () => Promise<T>, ms = 15000, current: () => boolean = () => true, platform?: Platform, remaining: () => number = () => ms): Promise<T> => new Promise<T>((resolve, reject) => {
  let timer: ReturnType<typeof setTimeout>
  const task = {
    platform,
    current,
    cancel: () => {
      const index = networkQueue.indexOf(task)
      if (index === -1) return
      networkQueue.splice(index, 1)
      clearTimeout(timer)
      reject(new Error('Daily request canceled'))
    },
    start: () => {
      clearTimeout(timer)
      if (!current()) { reject(new Error('Daily request canceled')); return }
      const timeout = Math.min(ms, remaining())
      if (timeout <= 0) { reject(new Error('Daily platform timeout')); return }
      networkActive++
      if (platform) platformActive.set(platform, (platformActive.get(platform) ?? 0) + 1)
      timer = setTimeout(() => { reject(new Error('Daily source timeout')) }, timeout)
      void Promise.resolve().then(async() => {
        assertCurrent(current)
        return run()
      }).then(resolve, reject).finally(() => {
        clearTimeout(timer)
        networkActive--
        if (platform) platformActive.set(platform, platformActive.get(platform)! - 1)
        pumpNetwork()
      })
    },
  }
  timer = setTimeout(() => {
    const index = networkQueue.indexOf(task)
    if (index !== -1) networkQueue.splice(index, 1)
    reject(new Error('Daily queue timeout'))
    pumpNetwork()
  }, 35000)
  networkQueue.push(task)
  pumpNetwork()
})
const readCache = async() => {
  const saved = await getData<DailyRecommendationResult[]>(CACHE).catch(() => null)
  if (!Array.isArray(saved)) return []
  return saved.filter(item => {
    if (!item || typeof item.date !== 'string' || ![...platforms, 'all'].includes(item.source) ||
      !['all', ...SCENE_IDS].includes(item.scene) || !Array.isArray(item.platforms) || !item.platforms.length ||
      item.platforms.join(',') !== normalizeDailyPlatforms(item.platforms).join(',') ||
      (item.source !== 'all' && (item.platforms.length !== 1 || item.platforms[0] !== item.source)) ||
      !Array.isArray(item.failedSources) || !item.failedSources.every(source => item.platforms.includes(source)) ||
      !Array.isArray(item.artists) || !Array.isArray(item.tags) || typeof item.personalized !== 'boolean') return false
    return Array.isArray(item.list) && item.list.length > 0 && item.list.length <= 30 &&
      item.list.every(song => song?.id && song.name && song.meta && item.platforms.includes(song.source as Platform))
  }).slice(-36)
}
const commitCache = async(result: DailyRecommendationResult, current: () => boolean) => {
  const task = writeQueue.then(async() => {
    assertCurrent(current)
    const previous = await readCache()
    assertCurrent(current)
    const next = [...previous.filter(item => cacheKey(item) !== cacheKey(result)), clone(result)]
    await saveData(CACHE, next.slice(-36))
    if (!current()) await saveData(CACHE, previous)
  })
  writeQueue = task.catch(() => {})
  await task.catch(error => { console.log('daily cache write failed', error) })
  assertCurrent(current)
}

/** Local behavioral personalization; no external taste/metadata service. */
export const getDailyRecommendations = async(source: DailyRecommendationSource, force = false, isCurrent: () => boolean = () => true, options: DailyRecommendationOptions = {}): Promise<DailyRecommendationResult> => {
  if (![...platforms, 'all'].includes(source)) throw new Error('Unsupported daily source')
  const requested: Platform[] = source === 'all' ? normalizeDailyPlatforms(options.platforms) : [source]
  const scene: DailyScene = options.scene ?? 'all'
  if (!['all', ...SCENE_IDS].includes(scene)) throw new Error('Unsupported daily scene')
  const date = dateKey()
  const key = `${date}:${requestKey(source, requested, scene)}`
  const caller = () => isCurrent() && date === dateKey()
  assertCurrent(caller)
  let active = flights.get(key)
  if (!active || force) {
    const entry: RecommendationFlight = { consumers: new Set([caller]), promise: Promise.resolve(undefined as never), cacheListeners: new Set() }
    flights.set(key, entry)
    const current = () => flights.get(key) === entry && date === dateKey() && [...entry.consumers].some(check => check())
    entry.promise = (async() => {
      const cache = await readCache()
      assertCurrent(current)
      const previous = cache.find(item => cacheKey(item) === key)
      const finish = async(result: DailyRecommendationResult) => {
        result.list = result.list.filter(song => !hasDislike(song))
        await Promise.all(requested.map(async platform => {
          const songs = result.list.filter(song => song.source === platform)
          if (songs.length) await supplementQuality(songs, platform, current).catch(() => {})
        }))
        assertCurrent(current)
        return result
      }
      // Notify every live consumer before quality/network work. Cache readers
      // must not be mislabeled as a new recommendation generation.
      entry.cacheState = !!previous && !force && previous.list.every(song => !hasDislike(song))
      for (const listener of entry.cacheListeners) listener(entry.cacheState)
      if (entry.cacheState && previous) return finish({ ...clone(previous), fromCache: true })
      const ids = [LIST_IDS.LOVE, ...listState.userList.map(list => list.id)]
      const [history, lists] = await Promise.all([
        getListenHistory(),
        Promise.all(ids.map(async id => getListMusics(id).catch(() => []))),
      ])
      const seeds: BehaviorSeed[] = []
      lists.forEach((songs, index) => {
        for (const musicInfo of songs) seeds.push({ musicInfo, weight: ids[index] === LIST_IDS.LOVE ? 6 : 3 })
      })
      assertCurrent(current)
      const preferences = buildPreferences(history, seeds)
      const artists = [...preferences.artistWeights.values()].sort((a, b) => b.weight - a.weight).slice(0, 3)
      const candidates: Candidate[] = []
      const failedSources: Platform[] = []
      const add = (raw: LX.Music.MusicInfoOnline[], platform: Platform, route: Candidate['route']) => {
        raw.slice(0, 150).forEach((info, order) => {
          const musicInfo = toNewMusicInfo(info) as LX.Music.MusicInfoOnline
          if (musicInfo.source !== platform || !musicInfo.id || !musicInfo.name || !musicInfo.meta || hasDislike(musicInfo)) return
          const profile = getSongTagProfile(musicInfo)
          // Language alone cannot establish scene relevance. Preserve explicit metadata,
          // using search-route evidence only when style/mood/scene tags are unavailable.
          const hasSceneTags = [profile.styles, profile.moods, profile.scenes].some(tags => Object.keys(tags).length)
          if (route === 'tag' && !hasSceneTags) mergeTagProfiles(profile, createSceneProfile(scene))
          candidates.push({ musicInfo, route, order, profile })
        })
      }
      const tasks = requested.map(platform => {
        let deadline: number | undefined
        const remaining = () => {
          deadline ??= Date.now() + 35000
          return deadline - Date.now()
        }
        const routes: Array<{ route: Candidate['route'], run: () => Promise<{ list: LX.Music.MusicInfoOnline[] }> }> = []
        if (scene !== 'all') routes.push({ route: 'tag', run: async() => musicSdk[platform].musicSearch.search(sceneSearch[scene], 1, 24) })
        for (const artist of artists) routes.push({ route: 'artist', run: async() => musicSdk[platform].musicSearch.search(artist.name, 1, 24) })
        for (const board of boards[platform]) routes.push({ route: 'hot', run: async() => musicSdk[platform].leaderboard.getList(board, 1) })
        return routes.map(({ route, run }) => ({ platform, route, run, remaining }))
      })
      // Round-wise enqueueing gives every platform a turn before its next task.
      // Promise.all preserves route order regardless of SDK completion order;
      // stable platform sorting below retains the original platform-first merge.
      const pending: Array<Promise<{ list: LX.Music.MusicInfoOnline[], platform: Platform, route: Candidate['route'] }>> = []
      for (let round = 0; round < Math.max(...tasks.map(list => list.length)); round++) {
        for (const list of tasks) {
          const task = list[round]
          if (!task) continue
          pending.push(bounded(task.run, 10000, current, task.platform, task.remaining)
            .then(result => ({ ...result, platform: task.platform, route: task.route }))
            .catch(() => ({ list: [], platform: task.platform, route: task.route })))
        }
      }
      const results = await Promise.all(pending)
      assertCurrent(current)
      results.sort((a, b) => requested.indexOf(a.platform) - requested.indexOf(b.platform))
      for (const result of results) {
        try { add(result.list, result.platform, result.route) } catch {}
      }
      for (const platform of requested) {
        if (!candidates.some(c => c.musicInfo.source === platform)) failedSources.push(platform)
      }
      assertCurrent(current)
      const exposures = await getRecommendationExposures()
      assertCurrent(current)
      const seed = hashNumber(`${key}:${force ? `${Date.now()}:${++nonce}` : 'daily'}`)
      const scored = scoreCandidates(candidates, preferences, { seed, exposures, scene, previousKeys: force ? new Set(previous?.list.map(getTrackKey)) : undefined })
      const selected = selectDiverse(scored, 30, seed, source === 'all' ? requested : [])
      if (!selected.length) throw new Error('No daily recommendation candidates')
      const result: DailyRecommendationResult = {
        date,
        source,
        platforms: [...requested],
        scene,
        list: selected.map(item => clone(item.musicInfo)),
        personalized: preferences.seedCount > 0 && selected.some(item => item.route !== 'hot' || item.artists.some(a => preferences.artistWeights.has(a))),
        artists: artists.map(artist => artist.name),
        tags: getPreferenceLabels(preferences),
        failedSources,
      }
      await finish(result)
      await commitCache(result, current)
      return result
    })()
    active = entry
  } else active.consumers.add(caller)
  const flight = active
  const cacheListener = (hit: boolean) => {
    if (!caller()) return
    try { options.onCacheResolved?.(hit) } catch (error) { console.log('daily cache observer failed', error) }
  }
  flight.cacheListeners.add(cacheListener)
  if (flight.cacheState != null) cacheListener(flight.cacheState)
  try {
    const result = await flight.promise
    assertCurrent(caller)
    if (flights.get(key) !== flight) throw new Error('Daily recommendation superseded')
    return clone(result)
  } finally {
    flight.cacheListeners.delete(cacheListener)
    flight.consumers.delete(caller)
    if (!flight.consumers.size && flights.get(key) === flight) flights.delete(key)
  }
}
