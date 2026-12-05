import { getData, saveData } from '@/plugins/storage'
import { getTrackKey } from './history'

export interface ExposureRecord { key: string, shownAt: number }
const STORAGE_KEY = 'daily_personalized_exposures_v1'
const TTL = 14 * 86400000
const LIMIT = 400
let writeQueue: Promise<void> = Promise.resolve()

export const getRecommendationExposures = async(): Promise<Record<string, number>> => {
  const saved = await getData<ExposureRecord[]>(STORAGE_KEY)
  const now = Date.now()
  const records = new Map<string, number>()
  if (Array.isArray(saved)) {
    for (const item of saved) {
      if (typeof item?.key !== 'string' || !item.key || !Number.isFinite(item.shownAt) || item.shownAt > now || now - item.shownAt >= TTL) continue
      records.set(item.key, Math.max(records.get(item.key) ?? 0, item.shownAt))
    }
  }
  return Object.fromEntries([...records].sort((a, b) => b[1] - a[1]).slice(0, LIMIT))
}

/** Call only after the UI actually shows these songs. Fetching/caching is not exposure. */
export const recordExposure = async(list: LX.Music.MusicInfoOnline[]): Promise<void> => {
  const write = writeQueue.then(async() => {
    const records = await getRecommendationExposures()
    const now = Date.now()
    for (const song of list) {
      if (song?.id && song.name) records[getTrackKey(song)] = now
    }
    await saveData(STORAGE_KEY, Object.entries(records).map(([key, shownAt]) => ({ key, shownAt }))
      .sort((a, b) => b.shownAt - a.shownAt).slice(0, LIMIT))
  })
  // Recover the queue without hiding this operation's failure from its caller.
  writeQueue = write.catch(() => {})
  return write
}
export const recordRecommendationExposures = recordExposure
