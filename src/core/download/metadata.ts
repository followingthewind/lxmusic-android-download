import getWyInfo from '@/utils/musicSdk/wy/musicInfo'
import { httpFetch } from '@/utils/request'

export interface DownloadMetadata {
  album?: string
  albumArtist?: string
  trackNumber?: number
  trackTotal?: number
  discNumber?: number
  discTotal?: number
  date?: string
  genre?: string
  composer?: string
  lyricist?: string
  copyright?: string
  isrc?: string
}
const text = (value: unknown): string | undefined => typeof value === 'string' && value.trim() ? value.trim() : undefined
const positive = (value: unknown): number | undefined => {
  const number = typeof value === 'string' && /^\d+$/.test(value) ? Number(value) : value
  return typeof number === 'number' && Number.isSafeInteger(number) && number > 0 ? number : undefined
}
/** Explicit metadata only; never infer album artist, track order or genre. */
const normalize = (raw: Record<string, unknown>): DownloadMetadata => ({
  album: text(raw.albumName),
  albumArtist: text(raw.albumArtist),
  trackNumber: positive(raw.trackNumber),
  trackTotal: positive(raw.trackTotal),
  discNumber: positive(raw.discNumber),
  discTotal: positive(raw.discTotal),
  date: text(raw.date),
  genre: text(raw.genre),
  composer: text(raw.composer),
  lyricist: text(raw.lyricist),
  copyright: text(raw.copyright),
  isrc: text(raw.isrc),
})
const cache = new Map<string, { until: number, data: DownloadMetadata }>()
const flights = new Map<string, Promise<DownloadMetadata>>()
const waiting = new Map<string, Promise<DownloadMetadata>>()
// Reuse the QQ detail endpoint and body already used by tx/musicInfo; preserve
// its raw track_info instead of discarding metadata in the SDK's list converter.
const getTxInfo = (id: string | number) => {
  const request = httpFetch('https://u.y.qq.com/cgi-bin/musicu.fcg', {
    method: 'post',
    headers: { 'User-Agent': 'Mozilla/5.0 (compatible; MSIE 9.0; Windows NT 6.1; WOW64; Trident/5.0)' },
    body: {
      comm: { ct: '19', cv: '1859', uin: '0' },
      req: { module: 'music.pf_song_detail_svr', method: 'get_song_detail_yqq', param: { song_type: 0, song_mid: id } },
    },
  })
  return {
    cancelHttp: () => { request.cancelHttp() },
    promise: request.promise.then(({ body }: any) => {
      if (body?.code !== 0 || body.req?.code !== 0) throw new Error('Song detail request failed')
      return body.req.data?.track_info
    }),
  }
}
// Raw, cancelable detail APIs preserve fields normalized away by list adapters.
export const getDownloadMetadata = async(info: LX.Music.MusicInfoOnline, current: () => boolean = () => true): Promise<DownloadMetadata> => {
  const base = normalize(info.meta as unknown as Record<string, unknown>)
  const id = info.meta.songId
  if (!current() || !['wy', 'tx'].includes(info.source) || !/^[A-Za-z0-9]+$/.test(String(id)) || (info.source === 'wy' && !/^\d+$/.test(String(id)))) return base
  const key = `${info.source}:${id}`
  const hit = cache.get(key)
  if (hit && hit.until > Date.now()) {
    cache.delete(key); cache.set(key, hit)
    return { ...base, ...hit.data }
  }
  if (hit) cache.delete(key)
  // One bounded detail request at a time, including requests whose cancel has
  // not settled. Embedding is serial; unrelated songs fall back to list data.
  let work = flights.get(key)
  if (!work && flights.size) return base
  if (!work) {
    const request = info.source === 'wy' ? getWyInfo(id) : getTxInfo(id)
    work = request.promise.then((raw: any): DownloadMetadata => {
      const identity: unknown = info.source === 'wy' ? raw?.id : raw?.mid
      if (String(identity) !== String(id)) throw new Error('Song detail identity mismatch')
      if (info.source === 'tx') {
        const result: DownloadMetadata = {}
        const album = text(raw.album?.name)
        if (album) result.album = album
        const track = positive(raw.index_album)
        if (track) result.trackNumber = track
        const disc = positive(raw.index_cd)
        if (disc) result.discNumber = disc
        const date = text(raw.time_public)
        if (date && /^\d{4}-\d{2}-\d{2}$/.test(date)) result.date = date
        return result
      }
      const result: DownloadMetadata = {}
      const album = text(raw.al?.name)
      if (album) result.album = album
      const track = positive(raw.no)
      if (track) result.trackNumber = track
      const disc = positive(raw.cd)
      if (disc) result.discNumber = disc
      if (typeof raw.publishTime === 'number' && raw.publishTime > 0 && Number.isFinite(raw.publishTime)) {
        const date = new Date(raw.publishTime as number)
        if (Number.isFinite(date.getTime())) result.date = date.toISOString().slice(0, 10)
      }
      // Song artists (ar) are not album artists. No guessed artist/genre/credits.
      return result
    }).finally(() => { if (flights.get(key) === work) flights.delete(key) })
    flights.set(key, work)
    // A caller may stop waiting while the native cancellation remains pending.
    void work.catch(() => {})
    let timer: ReturnType<typeof setTimeout> | undefined
    let timedOut = false
    try {
      const bounded = Promise.race([work, new Promise<DownloadMetadata>((resolve) => {
        timer = setTimeout(() => {
          timedOut = true
          try { request.cancelHttp() } catch (_) { /* Fallback remains safe. */ }
          resolve({})
        }, 5000)
      })])
      waiting.set(key, bounded)
      const result = await bounded
      if (!timedOut && current()) {
        cache.set(key, { until: Date.now() + 30 * 60000, data: result })
        while (cache.size > 128) cache.delete(cache.keys().next().value!)
        return { ...base, ...result }
      }
      return base
    } catch { return base } finally {
      waiting.delete(key)
      if (timer != null) clearTimeout(timer)
    }
  }
  // Share the original bounded wait, never extend it or wait for a canceled
  // physical request that outlived its timeout. Preserve each caller's fallback.
  const shared = waiting.get(key)
  if (!shared) return base
  try {
    const result = await shared
    return current() ? { ...base, ...result } : base
  } catch { return base }
}
