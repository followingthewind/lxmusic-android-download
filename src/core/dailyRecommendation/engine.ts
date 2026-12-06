import { getTrackKey, normalizeText } from './history'
import { createSceneProfile, type DailyScene, createEmptyTagProfile, getDimensionMatch, getSongTagProfile, getTagLabel, getTopWeightedTags, type SongTagProfile, type TagDimension } from './tags'

export interface BehaviorSeed { musicInfo: LX.Music.MusicInfo, weight: number }
export interface ListenRecord {
  musicInfo: LX.Music.MusicInfo
  playCount: number
  lastPlayedAt: number
  skipCount?: number
  completedCount?: number
  listenedSeconds?: number
}
export interface Preferences {
  artistWeights: Map<string, { name: string, weight: number }>
  negativeArtists: Map<string, number>
  negativeTracks: Map<string, number>
  knownKeys: Set<string>
  recentKeys: Set<string>
  tagWeights: SongTagProfile
  seedCount: number
}
export interface Candidate {
  musicInfo: LX.Music.MusicInfoOnline
  route: 'artist' | 'tag' | 'hot'
  order: number
  profile: SongTagProfile
}
export interface ScoredCandidate extends Candidate { key: string, artists: string[], album: string, score: number }
const DAY = 86400000
const dimensions: TagDimension[] = ['styles', 'languages', 'moods', 'scenes']
export const hashNumber = (text: string) => {
  let hash = 2166136261
  for (let i = 0; i < text.length; i++) hash = Math.imul(hash ^ text.charCodeAt(i), 16777619)
  return hash >>> 0
}
export const seededValue = (seed: number, key: string) => hashNumber(`${seed}:${key}`) / 4294967295
export const splitArtists = (singer: string) => (singer ?? '').split(/[,，、;&；|/]/).map(s => s.trim()).filter(Boolean)
const artistKeys = (singer: string) => [...new Set(splitArtists(singer).map(normalizeText).filter(Boolean))]
const ignored = new Set(['群星', '未知', '未知艺术家', 'variousartists', 'unknown', 'unknownartist'])
const count = (n: number | undefined) => Number.isFinite(n) ? Math.max(0, n!) : 0

export const buildPreferences = (history: ListenRecord[], seeds: BehaviorSeed[] = [], now = Date.now()): Preferences => {
  const preferences: Preferences = {
    artistWeights: new Map(),
    negativeArtists: new Map(),
    negativeTracks: new Map(),
    knownKeys: new Set(),
    recentKeys: new Set(),
    tagWeights: createEmptyTagProfile(),
    seedCount: 0,
  }
  const addSeed = ({ musicInfo, weight }: BehaviorSeed) => {
    if (!musicInfo?.name) return
    preferences.knownKeys.add(getTrackKey(musicInfo))
    if (weight <= 0 || !Number.isFinite(weight)) return
    preferences.seedCount++
    for (const name of splitArtists(musicInfo.singer)) {
      const key = normalizeText(name)
      if (!key || ignored.has(key)) continue
      const prev = preferences.artistWeights.get(key)
      preferences.artistWeights.set(key, { name, weight: (prev?.weight ?? 0) + weight })
    }
    const profile = getSongTagProfile(musicInfo)
    for (const dim of dimensions) {
      for (const [tag, value] of Object.entries(profile[dim])) {
        preferences.tagWeights[dim][tag] = (preferences.tagWeights[dim][tag] ?? 0) + value * weight
      }
    }
  }
  for (const item of history) {
    if (!item?.musicInfo?.name) continue
    const key = getTrackKey(item.musicInfo)
    const age = Math.max(0, now - (Number.isFinite(item.lastPlayedAt) ? item.lastPlayedAt : 0)) / DAY
    const decay = 0.25 + 0.75 * Math.exp(-age / 45)
    const plays = count(item.playCount)
    const skips = count(item.skipCount)
    const completed = count(item.completedCount)
    // Legacy counts remain usable; enriched records require actual listening evidence.
    const enriched = item.completedCount != null || item.listenedSeconds != null
    const effective = enriched
      ? Math.max(completed, Math.min(Math.max(0, plays), count(item.listenedSeconds) / 30))
      : Math.max(0, plays - skips)
    const skipRatio = skips / Math.max(1, plays, skips + completed)
    const weight = Math.min(5, Math.log2(1 + effective) * 1.5) * decay * (1 - Math.min(0.95, skipRatio))
    addSeed({ musicInfo: item.musicInfo, weight })
    if (effective > 0 && age < 7) preferences.recentKeys.add(key)
    const negative = Math.min(5, Math.log2(1 + skips) * skipRatio) * decay
    if (negative) {
      preferences.negativeTracks.set(key, negative)
      for (const artist of artistKeys(item.musicInfo.singer)) {
        preferences.negativeArtists.set(artist, (preferences.negativeArtists.get(artist) ?? 0) + negative)
      }
    }
  }
  seeds.forEach(addSeed)
  return preferences
}

export const scoreCandidates = (candidates: Candidate[], preferences: Preferences, options: {
  seed: number
  exposures: Record<string, number>
  previousKeys?: Set<string>
  now?: number
  scene?: DailyScene
}): ScoredCandidate[] => {
  const now = options.now ?? Date.now()
  const maxArtist = Math.max(1, ...[...preferences.artistWeights.values()].map(a => a.weight))
  const sceneProfile = createSceneProfile(options.scene ?? 'all')
  const unique = new Map<string, ScoredCandidate>()
  for (const candidate of candidates) {
    const song = candidate.musicInfo
    if (!song?.id || !song.name || !song.meta) continue
    const key = getTrackKey(song)
    const artists = artistKeys(song.singer).filter(a => !ignored.has(a))
    const affinity = Math.max(0, ...artists.map(a => (preferences.artistWeights.get(a)?.weight ?? 0) / maxArtist))
    const negative = Math.max(0, ...artists.map(a => preferences.negativeArtists.get(a) ?? 0))
    const tagScore = dimensions.reduce((sum, dim) => sum + getDimensionMatch(preferences.tagWeights[dim], candidate.profile[dim]) * (dim === 'styles' ? 2.4 : 0.8), 0)
    const sceneScore = dimensions.reduce((sum, dim) => sum + getDimensionMatch(sceneProfile[dim], candidate.profile[dim]) *
      (dim === 'scenes' ? 6 : dim === 'moods' ? 2 : 1), 0)
    const hasSceneTags = [candidate.profile.styles, candidate.profile.moods, candidate.profile.scenes].some(tags => Object.keys(tags).length)
    // Unknown search hits receive a small route bonus, never fabricated genre/mood tags.
    // Explicit but unrelated metadata must not be overridden by the search query.
    const searchSceneScore = options.scene && options.scene !== 'all' && candidate.route === 'tag' && !hasSceneTags ? 1 : 0
    const shown = options.exposures[key]
    const age = shown == null ? Infinity : Math.max(0, now - shown) / DAY
    const exposurePenalty = age < 1 ? 5 : age < 7 ? 3.5 : age < 14 ? 1.5 : 0
    const score = affinity * 3.2 + tagScore + sceneScore + searchSceneScore + 0.4 / (1 + candidate.order / 8) +
      seededValue(options.seed, `${song.source}:${key}`) * 1.2 -
      exposurePenalty - Math.min(3, negative) * 0.8 - (preferences.negativeTracks.get(key) ?? 0) * 1.5 -
      (preferences.recentKeys.has(key) ? 2.5 : preferences.knownKeys.has(key) ? 1 : 0) -
      (options.previousKeys?.has(key) ? 8 : 0)
    const album = normalizeText(song.meta.albumName ?? '')
    const scored = { ...candidate, key, artists, album, score }
    // Best route wins for duplicate search/board hits on the same platform.
    const dedupKey = `${song.source}:${key}`
    if (!unique.has(dedupKey) || unique.get(dedupKey)!.score < score) unique.set(dedupKey, scored)
  }
  return [...unique.values()].sort((a, b) => b.score - a.score || a.musicInfo.id.localeCompare(b.musicInfo.id))
}

/** Round-robin all sources, preferring <=2 per artist; relax artists only when needed.
 * Album cap stays at 2, including compilation albums across different artists. */
export const selectDiverse = (scored: ScoredCandidate[], limit: number, seed: number, fairSources: LX.OnlineSource[] = []) => {
  const selected: ScoredCandidate[] = []
  const keys = new Set<string>()
  const artists = new Map<string, number>()
  const albums = new Map<string, number>()
  const sources = [...fairSources].sort((a, b) => hashNumber(`${seed}:${a}`) - hashNumber(`${seed}:${b}`))
  const counts = new Map<string, number>()
  for (const cap of [2, 3, limit]) {
    while (selected.length < limit) {
      const eligible = scored.filter(c => !keys.has(c.key) && c.artists.every(a => (artists.get(a) ?? 0) < cap) && (!c.album || (albums.get(c.album) ?? 0) < 2))
      if (!eligible.length) break
      const available = sources.filter(source => eligible.some(c => c.musicInfo.source === source))
      available.sort((a, b) => (counts.get(a) ?? 0) - (counts.get(b) ?? 0))
      const source = available[0]
      const pool = source ? eligible.filter(c => c.musicInfo.source === source) : eligible
      // Every fifth selection explores an unfamiliar artist, when available in this source.
      const exploration = selected.length % 5 === 4 ? pool.filter(c => c.route === 'hot' && !c.artists.some(a => artists.has(a))) : []
      const item = (exploration.length ? exploration : pool)[0]
      selected.push(item)
      keys.add(item.key)
      for (const a of item.artists) artists.set(a, (artists.get(a) ?? 0) + 1)
      if (item.album) albums.set(item.album, (albums.get(item.album) ?? 0) + 1)
      counts.set(item.musicInfo.source, (counts.get(item.musicInfo.source) ?? 0) + 1)
    }
  }
  return selected
}
export const getPreferenceLabels = (preferences: Preferences) => dimensions.flatMap(dim =>
  getTopWeightedTags(preferences.tagWeights[dim], dim === 'styles' ? 2 : 1).map(tag => getTagLabel(dim, tag)),
).slice(0, 4)
