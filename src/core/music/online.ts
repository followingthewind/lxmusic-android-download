import {
  saveLyric,
  saveMusicUrl,
  clearMusicUrlIfMatches,
  getMusicUrl as getStoreMusicUrl,
} from '@/utils/data'
import { updateListMusics } from '@/core/list'
import settingState from '@/store/setting/state'
import { supplementQuality } from './qualitySupplement'

import {
  buildLyricInfo,
  getPlayQuality,
  handleGetOnlineLyricInfo,
  handleGetOnlineMusicUrl,
  handleGetOnlinePicUrl,
  getCachedLyricInfo,
} from './utils'

/* export const setMusicUrl = ({ musicInfo, type, url }: {
  musicInfo: LX.Music.MusicInfo
  type: LX.Quality
  url: string
}) => {
  saveMusicUrl(musicInfo, type, url)
}

export const setPic = (datas: {
  listId: string
  musicInfo: LX.Music.MusicInfo
  url: string
}) => {
  datas.musicInfo.img = datas.url
  updateMusicInfo({
    listId: datas.listId,
    id: datas.musicInfo.songmid,
    data: { img: datas.url },
    musicInfo: datas.musicInfo,
  })
}
 */


type UrlResult = Awaited<ReturnType<typeof handleGetOnlineMusicUrl>>
interface UrlConsumer {
  isCanceled: () => boolean
  onToggleSource: (musicInfo?: LX.Music.MusicInfoOnline) => void
}
interface UrlRequest { isRefresh: boolean, allowToggleSource: boolean, consumers: Set<UrlConsumer>, promise: Promise<UrlResult> }
const urlRequests = new Map<string, UrlRequest>()
// Canceled SDK promises still occupy a slot until the real request settles.
// This also bounds requests when users cancel different songs repeatedly.
const MAX_URL_REQUESTS = 3
let activeUrlRequests = 0
const urlWaiters: Array<() => void> = []
const acquireUrlSlot = async() => {
  if (activeUrlRequests < MAX_URL_REQUESTS) { activeUrlRequests++; return }
  await new Promise<void>(resolve => { urlWaiters.push(resolve) })
}
const releaseUrlSlot = () => {
  const next = urlWaiters.shift()
  if (next) next()
  else activeUrlRequests--
}

// A failed native load can still be returned by the script's own URL cache.
const failedUrls = new Map<string, number>()
const isFailed = (key: string) => {
  const until = failedUrls.get(key)
  if (!until) return false
  if (until > Date.now()) return true
  failedUrls.delete(key)
  return false
}
export const getMusicUrl = async({ musicInfo, quality, isRefresh, failedUrl, allowToggleSource = true, onToggleSource = () => {}, isCanceled = () => false }: {
  musicInfo: LX.Music.MusicInfoOnline
  quality?: LX.Quality
  failedUrl?: string
  isRefresh: boolean
  allowToggleSource?: boolean
  onToggleSource?: (musicInfo?: LX.Music.MusicInfoOnline) => void
  // Optional: existing playback callers retain their normal promise contract.
  isCanceled?: () => boolean
}): Promise<string> => {
  const apiId = settingState.setting['common.apiSource']
  const canceled = () => isCanceled() || settingState.setting['common.apiSource'] !== apiId
  if (canceled()) throw new Error('music URL canceled')
  const failureKey = (url: string) => JSON.stringify([apiId, url])
  const isRejected = (url: string) => isFailed(failureKey(url))
  if (failedUrl) {
    failedUrls.set(failureKey(failedUrl), Date.now() + 60_000)
    if (failedUrls.size > 64) failedUrls.delete(failedUrls.keys().next().value!)
    await clearMusicUrlIfMatches(musicInfo, apiId, failedUrl).catch(() => {})
    if (canceled()) throw new Error('music URL canceled')
  }
  const preferred = quality ?? settingState.setting['player.playQuality']
  if (quality == null && !['128k', '192k', '320k'].includes(preferred)) {
    await supplementQuality([musicInfo], musicInfo.source, () => !canceled())
    if (canceled()) throw new Error('music URL canceled')
  }
  const targetQuality = quality ?? getPlayQuality(preferred, musicInfo)
  const cachedUrl = await getStoreMusicUrl(musicInfo, targetQuality, apiId)
  if (canceled()) throw new Error('music URL canceled')
  if (cachedUrl && !isRefresh && !isRejected(cachedUrl)) return cachedUrl

  const key = JSON.stringify([apiId, musicInfo.source, musicInfo.id, preferred, targetQuality, quality != null])
  const consumer: UrlConsumer = { isCanceled: canceled, onToggleSource }
  while (true) {
    if (canceled()) throw new Error('music URL canceled')
    const previous = urlRequests.get(key)
    if (previous) {
      // An abandoned request must drain before a fresh request can start. Do not
      // attach a new download to a canceled response or let it update the cache.
      if (![...previous.consumers].some(item => !item.isCanceled())) {
        await previous.promise.catch(() => {})
        continue
      }
      // Policy is represented by callbacks on a shared request; source toggling
      // is allowed only by the creator, so a different policy waits for it.
      if (previous.allowToggleSource !== allowToggleSource || previous.isRefresh !== isRefresh) {
        await previous.promise.catch(() => {})
        continue
      }
      previous.consumers.add(consumer)
      try {
        const result = await previous.promise
        if (canceled()) throw new Error('music URL canceled')
        return result.url
      } finally { previous.consumers.delete(consumer) }
    }
    const request: UrlRequest = {
      consumers: new Set([consumer]), allowToggleSource, isRefresh, promise: null!,
    }
    // Publish before any asynchronous work so all callers share the same SDK job.
    urlRequests.set(key, request)
    request.promise = (async() => {
      await acquireUrlSlot()
      try {
        const isCurrent = () => [...request.consumers].some(item => !item.isCanceled())
        if (!isCurrent()) throw new Error('music URL canceled')
        const result = await handleGetOnlineMusicUrl({
          musicInfo,
          quality: preferred,
          exact: quality != null,
          isCurrent,
          isRejected,
          isRefresh,
          allowToggleSource,
          onToggleSource: info => {
            for (const item of request.consumers) if (!item.isCanceled()) item.onToggleSource(info)
          },
        })
        if (isCurrent()) {
          if (result.musicInfo.id !== musicInfo.id && !result.isFromCache) await saveMusicUrl(result.musicInfo, result.quality, result.url, apiId)
          if (isCurrent()) await saveMusicUrl(musicInfo, result.quality, result.url, apiId)
        }
        return result
      } finally {
        if (urlRequests.get(key) === request) urlRequests.delete(key)
        releaseUrlSlot()
      }
    })()
    try {
      const result = await request.promise
      if (canceled()) throw new Error('music URL canceled')
      return result.url
    } finally { request.consumers.delete(consumer) }
  }
}

export const getPicUrl = async({ musicInfo, listId, isRefresh, allowToggleSource = true, onToggleSource = () => {} }: {
  musicInfo: LX.Music.MusicInfoOnline
  listId?: string | null
  isRefresh: boolean
  allowToggleSource?: boolean
  onToggleSource?: (musicInfo?: LX.Music.MusicInfoOnline) => void
}): Promise<string> => {
  if (musicInfo.meta.picUrl && !isRefresh) return musicInfo.meta.picUrl
  return handleGetOnlinePicUrl({ musicInfo, onToggleSource, isRefresh, allowToggleSource }).then(({ url, musicInfo: targetMusicInfo, isFromCache }) => {
    // picRequest = null
    if (listId) {
      musicInfo.meta.picUrl = url
      void updateListMusics([{ id: listId, musicInfo }])
    }
    // savePic({ musicInfo, url, listId })
    return url
  })
}
export const getLyricInfo = async({ musicInfo, isRefresh, allowToggleSource = true, onToggleSource = () => {} }: {
  musicInfo: LX.Music.MusicInfoOnline
  isRefresh: boolean
  allowToggleSource?: boolean
  onToggleSource?: (musicInfo?: LX.Music.MusicInfoOnline) => void
}): Promise<LX.Player.LyricInfo> => {
  if (!isRefresh) {
    const lyricInfo = await getCachedLyricInfo(musicInfo)
    if (lyricInfo) return buildLyricInfo(lyricInfo)
  }

  // lrcRequest = music[musicInfo.source].getLyric(musicInfo)
  return handleGetOnlineLyricInfo({ musicInfo, onToggleSource, isRefresh, allowToggleSource }).then(async({ lyricInfo, musicInfo: targetMusicInfo, isFromCache }) => {
    // lrcRequest = null
    if (isFromCache) return buildLyricInfo(lyricInfo)
    if (targetMusicInfo.id == musicInfo.id) void saveLyric(musicInfo, lyricInfo)
    else void saveLyric(targetMusicInfo, lyricInfo)

    return buildLyricInfo(lyricInfo)
  })
}
