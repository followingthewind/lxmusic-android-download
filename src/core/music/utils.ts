import musicSdk, { findMusic } from '@/utils/musicSdk'
import {
  // getOtherSource as getOtherSourceFromStore,
  // saveOtherSource as saveOtherSourceFromStore,
  getMusicUrl as getStoreMusicUrl,
  getPlayerLyric as getStoreLyric,
} from '@/utils/data'
import { langS2T, toNewMusicInfo, toOldMusicInfo } from '@/utils'
import { assertApiSupport } from '@/utils/tools'
import settingState from '@/store/setting/state'
import { requestMsg } from '@/utils/message'
import BackgroundTimer from 'react-native-background-timer'
import { apis } from '@/utils/musicSdk/api-source'
import {
  QUALITY_RANK as RANK_RAW,
  filterAvailable,
  pickPlayQuality,
  pickBatchQuality,
} from './quality'


const getOtherSourcePromises = new Map()
export const existTimeExp = /\[\d{1,2}:.*\d{1,4}\]/
const otherSourceCache = new Map<LX.Music.MusicInfo | LX.Download.ListItem, LX.Music.MusicInfoOnline[]>()

export const getOtherSource = async(musicInfo: LX.Music.MusicInfo | LX.Download.ListItem, isRefresh = false): Promise<LX.Music.MusicInfoOnline[]> => {
  // if (!isRefresh) {
  //   const cachedInfo = await getOtherSourceFromStore(musicInfo.id)
  //   if (cachedInfo.length) return cachedInfo
  // }
  if (!isRefresh && otherSourceCache.has(musicInfo)) return otherSourceCache.get(musicInfo)!
  let key: string
  let searchMusicInfo: {
    name: string
    singer: string
    source: string
    albumName: string
    interval: string
  }
  if ('progress' in musicInfo) {
    key = `local_${musicInfo.id}`
    searchMusicInfo = {
      name: musicInfo.metadata.musicInfo.name,
      singer: musicInfo.metadata.musicInfo.singer,
      source: musicInfo.metadata.musicInfo.source,
      albumName: musicInfo.metadata.musicInfo.meta.albumName,
      interval: musicInfo.metadata.musicInfo.interval ?? '',
    }
  } else {
    key = `${musicInfo.source}_${musicInfo.id}`
    searchMusicInfo = {
      name: musicInfo.name,
      singer: musicInfo.singer,
      source: musicInfo.source,
      albumName: musicInfo.meta.albumName,
      interval: musicInfo.interval ?? '',
    }
  }
  if (getOtherSourcePromises.has(key)) return getOtherSourcePromises.get(key)

  const promise = new Promise<LX.Music.MusicInfoOnline[]>((resolve, reject) => {
    let timeout: null | number = BackgroundTimer.setTimeout(() => {
      timeout = null
      reject(new Error('find music timeout'))
    }, 12_000)
    findMusic(searchMusicInfo).then((otherSource) => {
      if (otherSourceCache.size > 10) otherSourceCache.clear()
      const source = otherSource.map(toNewMusicInfo) as LX.Music.MusicInfoOnline[]
      if (source.length && timeout != null) otherSourceCache.set(musicInfo, source)
      resolve(source)
    }).catch(reject).finally(() => {
      if (timeout) BackgroundTimer.clearTimeout(timeout)
    })
  }).then((otherSource) => {
    // if (otherSource.length) void saveOtherSourceFromStore(musicInfo.id, otherSource)
    return otherSource
  }).finally(() => {
    if (getOtherSourcePromises.has(key)) getOtherSourcePromises.delete(key)
  })
  getOtherSourcePromises.set(key, promise)
  return promise
}


export const buildLyricInfo = async(lyricInfo: MakeOptional<LX.Player.LyricInfo, 'rawlrcInfo'>): Promise<LX.Player.LyricInfo> => {
  if (!settingState.setting['player.isS2t']) {
    // @ts-expect-error
    if (lyricInfo.rawlrcInfo) return lyricInfo
    return { ...lyricInfo, rawlrcInfo: { ...lyricInfo } }
  }

  if (settingState.setting['player.isS2t']) {
    const tasks = [
      lyricInfo.lyric ? langS2T(lyricInfo.lyric) : Promise.resolve(''),
      lyricInfo.tlyric ? langS2T(lyricInfo.tlyric) : Promise.resolve(''),
      lyricInfo.rlyric ? langS2T(lyricInfo.rlyric) : Promise.resolve(''),
      lyricInfo.lxlyric ? langS2T(lyricInfo.lxlyric) : Promise.resolve(''),
    ]
    if (lyricInfo.rawlrcInfo) {
      tasks.push(lyricInfo.lyric ? langS2T(lyricInfo.lyric) : Promise.resolve(''))
      tasks.push(lyricInfo.tlyric ? langS2T(lyricInfo.tlyric) : Promise.resolve(''))
      tasks.push(lyricInfo.rlyric ? langS2T(lyricInfo.rlyric) : Promise.resolve(''))
      tasks.push(lyricInfo.lxlyric ? langS2T(lyricInfo.lxlyric) : Promise.resolve(''))
    }
    return Promise.all(tasks).then(([lyric, tlyric, rlyric, lxlyric, lyric_raw, tlyric_raw, rlyric_raw, lxlyric_raw]) => {
      const rawlrcInfo = lyric_raw ? {
        lyric: lyric_raw,
        tlyric: tlyric_raw,
        rlyric: rlyric_raw,
        lxlyric: lxlyric_raw,
      } : {
        lyric,
        tlyric,
        rlyric,
        lxlyric,
      }
      return {
        lyric,
        tlyric,
        rlyric,
        lxlyric,
        rawlrcInfo,
      }
    })
  }

  // @ts-expect-error
  return lyricInfo.rawlrcInfo ? lyricInfo : { ...lyricInfo, rawlrcInfo: { ...lyricInfo } }
}

export const getCachedLyricInfo = async(musicInfo: LX.Music.MusicInfo): Promise<LX.Player.LyricInfo | null> => {
  let lrcInfo = await getStoreLyric(musicInfo)
  // lrcInfo = {}
  if (existTimeExp.test(lrcInfo.lyric) && lrcInfo.tlyric != null) {
    // if (musicInfo.lrc.startsWith('\ufeff[id:$00000000]')) {
    //   let str = musicInfo.lrc.replace('\ufeff[id:$00000000]\n', '')
    //   commit('setLrc', { musicInfo, lyric: str, tlyric: musicInfo.tlrc, lxlyric: musicInfo.tlrc })
    // } else if (musicInfo.lrc.startsWith('[id:$00000000]')) {
    //   let str = musicInfo.lrc.replace('[id:$00000000]\n', '')
    //   commit('setLrc', { musicInfo, lyric: str, tlyric: musicInfo.tlrc, lxlyric: musicInfo.tlrc })
    // }

    // if (lrcInfo.lxlyric == null) {
    //   switch (musicInfo.source) {
    //     case 'kg':
    //     case 'kw':
    //     case 'mg':
    //       break
    //     default:
    //       return lrcInfo
    //   }
    // } else
    if (lrcInfo.rlyric == null) {
      if (!['wy', 'kg'].includes(musicInfo.source)) return lrcInfo
    } else return lrcInfo
  }
  return null
}

export const getOnlineOtherSourceMusicUrlByLocal = async(musicInfo: LX.Music.MusicInfoLocal, isRefresh: boolean, apiId = settingState.setting['common.apiSource']): Promise<{
  url: string
  quality: LX.Quality
  isFromCache: boolean
}> => {
  if (!await global.lx.apiInitPromise[0]) throw new Error('source init failed')

  const quality = '128k'

  const cachedUrl = await getStoreMusicUrl(musicInfo, quality, apiId)
  if (cachedUrl && !isRefresh) return { url: cachedUrl, quality, isFromCache: true }

  let reqPromise
  try {
    reqPromise = apis('local').getMusicUrl(toOldMusicInfo(musicInfo), null).promise
  } catch (err: any) {
    reqPromise = Promise.reject(err)
  }

  return reqPromise.then(({ url }: { url: string }) => {
    return { url, quality, isFromCache: false }
  })
}

export const getOnlineOtherSourceLyricByLocal = async(musicInfo: LX.Music.MusicInfoLocal, isRefresh: boolean): Promise<{
  lyricInfo: LX.Music.LyricInfo
  isFromCache: boolean
}> => {
  if (!await global.lx.apiInitPromise[0]) throw new Error('source init failed')

  const lyricInfo = await getCachedLyricInfo(musicInfo)
  if (lyricInfo && !isRefresh) return { lyricInfo, isFromCache: true }

  let reqPromise
  try {
    reqPromise = apis('local').getLyric(toOldMusicInfo(musicInfo)).promise
  } catch (err: any) {
    reqPromise = Promise.reject(err)
  }

  return reqPromise.then((lyricInfo: LX.Music.LyricInfo) => {
    return { lyricInfo, isFromCache: false }
  })
}

export const getOnlineOtherSourcePicByLocal = async(musicInfo: LX.Music.MusicInfoLocal): Promise<{
  url: string
}> => {
  if (!await global.lx.apiInitPromise[0]) throw new Error('source init failed')

  let reqPromise
  try {
    reqPromise = apis('local').getPic(toOldMusicInfo(musicInfo)).promise
  } catch (err: any) {
    reqPromise = Promise.reject(err)
  }

  return reqPromise.then((url: string) => {
    return { url }
  })
}

export const QUALITY_RANK: LX.Quality[] = RANK_RAW as LX.Quality[]
export const TRY_QUALITYS_LIST = ['master', 'atmos_plus', 'atmos', 'hires', 'flac24bit', 'flac', '320k'] as const

/** 该歌曲实际可用（且音源插件支持）的音质列表，按高→低排序 */
export const getAvailableQualities = (musicInfo: LX.Music.MusicInfoOnline): LX.Quality[] => {
  const supported = global.lx.qualityList[musicInfo.source]
  return filterAvailable(musicInfo.meta._qualitys, supported) as LX.Quality[]
}

/** 播放降级：从目标音质往低找第一个可用音质 */
export const getPlayQuality = (highQuality: LX.Quality, musicInfo: LX.Music.MusicInfoOnline): LX.Quality =>
  pickPlayQuality(highQuality, getAvailableQualities(musicInfo)) as LX.Quality

/** 批量下载选音质：目标不可用时按策略（higher/lower/highest）处理 */
export const getBatchDownloadQuality = (
  wanted: LX.Quality,
  musicInfo: LX.Music.MusicInfoOnline,
  strategy: LX.BatchQualityFallback,
): LX.Quality =>
  pickBatchQuality(wanted, getAvailableQualities(musicInfo), strategy) as LX.Quality

interface ResolveOptions {
  quality?: LX.Quality
  exact?: boolean
  allowToggleSource?: boolean
  isRefresh: boolean
  isCurrent?: () => boolean
  isRejected?: (url: string) => boolean
  onToggleSource: (musicInfo?: LX.Music.MusicInfoOnline) => void
}
interface ResolvedUrl {
  url: string
  musicInfo: LX.Music.MusicInfoOnline
  quality: LX.Quality
  isFromCache: boolean
}
const ensureCurrent = (current: () => boolean) => {
  if (!current()) throw new Error('music URL canceled')
}

// Downloads pass an explicit quality. Only automatic playback may step down.
const playbackLevels = (song: LX.Music.MusicInfoOnline, wanted: LX.Quality, exact: boolean, primary: boolean) => {
  if (!assertApiSupport(song.source)) return []
  const supported = global.lx.qualityList[song.source]
  if (exact) return (primary || song.meta._qualitys?.[wanted]) && supported?.includes(wanted) ? [wanted] : []
  const levels = getAvailableQualities(song)
  const rank = QUALITY_RANK.indexOf(wanted)
  const candidates = levels.filter(level => QUALITY_RANK.indexOf(level) >= rank)
  if (candidates.length) return candidates
  if (levels.length && primary) return levels.slice(-1)
  // Some search results omit bitrate metadata entirely.
  return supported?.includes('128k') && !Object.keys(song.meta._qualitys ?? {}).length ? ['128k' as const] : []
}

const requestLevel = async(song: LX.Music.MusicInfoOnline, level: LX.Quality, current: () => boolean, deadline: number) => {
  ensureCurrent(current)
  const job = musicSdk[song.source].getMusicUrl(toOldMusicInfo(song), level)
  let timer: number | undefined
  const interrupted = new Promise<never>((resolve, reject) => {
    const check = () => {
      if (!current() || Date.now() >= deadline) {
        reject(new Error(current() ? 'request timeout' : 'music URL canceled'))
        try { job.canceleFn?.() } catch {}
        return
      }
      timer = BackgroundTimer.setTimeout(check, 500)
    }
    timer = BackgroundTimer.setTimeout(check, 500)
  })
  try {
    const result = await Promise.race([job.promise, interrupted]) as { url: string, type: LX.Quality }
    ensureCurrent(current)
    return result
  } finally {
    if (timer != null) BackgroundTimer.clearTimeout(timer)
  }
}

const resolveSources = async(options: ResolveOptions, primary?: LX.Music.MusicInfoOnline, alternatives: LX.Music.MusicInfoOnline[] = [], tried: LX.OnlineSource[] = []): Promise<ResolvedUrl> => {
  const { isRefresh, isCurrent = () => true, isRejected = () => false, onToggleSource, exact = options.quality != null } = options
  const apiId = settingState.setting['common.apiSource']
  const current = () => isCurrent() && settingState.setting['common.apiSource'] === apiId
  const wanted = options.quality ?? settingState.setting['player.playQuality']
  const deadline = Date.now() + 70_000
  ensureCurrent(current)
  if (!await global.lx.apiInitPromise[0]) throw new Error(global.i18n.t('play_url_service'))
  ensureCurrent(current)
  let reason: 'play_url_service' | 'play_url_quality' | 'play_url_invalid' | 'play_url_timeout' = 'play_url_quality'
  const attempt = async(song: LX.Music.MusicInfoOnline, original: boolean): Promise<ResolvedUrl | undefined> => {
    ensureCurrent(current)
    if (tried.includes(song.source)) return
    tried.push(song.source)
    const levels = playbackLevels(song, wanted, exact, original)
    // Leave time for another platform even if the first script tries many levels.
    const sourceDeadline = Math.min(deadline, Date.now() + 34_000)
    if (!original && levels.length) onToggleSource(song)
    for (const level of levels) {
      ensureCurrent(current)
      if (Date.now() >= deadline) throw new Error(global.i18n.t('play_url_timeout'))
      if (Date.now() >= sourceDeadline) {
        reason = 'play_url_timeout'
        break
      }
      if (!original) {
        const url = await getStoreMusicUrl(song, level, apiId)
        ensureCurrent(current)
        if (!isRefresh && url && !isRejected(url)) return { url, musicInfo: song, quality: level, isFromCache: true }
      }
      try {
        const result = await requestLevel(song, level, current, sourceDeadline)
        if (!result.url || isRejected(result.url)) {
          reason = 'play_url_invalid'
          continue
        }
        if (exact && result.type !== level) {
          reason = 'play_url_quality'
          continue
        }
        return { url: result.url, musicInfo: song, quality: result.type, isFromCache: false }
      } catch (err: any) {
        ensureCurrent(current)
        if (err.message === requestMsg.tooManyRequests || err.message === requestMsg.cancelRequest || err.message === 'music URL canceled') throw err
        if (/timeout|timed out|超时|逾時/i.test(String(err.message))) {
          reason = 'play_url_timeout'
          break
        }
        if (reason === 'play_url_quality') reason = 'play_url_service'
      }
    }
  }
  if (primary) {
    const result = await attempt(primary, true)
    if (result) return result
    ensureCurrent(current)
    if (Date.now() >= deadline) throw new Error(global.i18n.t('play_url_timeout'))
    if (options.allowToggleSource === false) throw new Error(global.i18n.t(reason))
    onToggleSource()
    try {
      alternatives = await getOtherSource(primary, isRefresh)
    } catch (err: any) {
      ensureCurrent(current)
      if (/timeout/i.test(String(err.message))) reason = 'play_url_timeout'
    }
  }
  ensureCurrent(current)
  for (const song of alternatives) {
    const result = await attempt(song, false)
    if (result) return result
  }
  throw new Error(`${global.i18n.t('play_url_fallback')} · ${global.i18n.t(reason)}`)
}

export const getOnlineOtherSourceMusicUrl = async(options: ResolveOptions & { musicInfos: LX.Music.MusicInfoOnline[], retryedSource?: LX.OnlineSource[] }) =>
  resolveSources(options, undefined, options.musicInfos, options.retryedSource)

export const handleGetOnlineMusicUrl = async(options: ResolveOptions & { musicInfo: LX.Music.MusicInfoOnline }) =>
  resolveSources(options, options.musicInfo)


export const getOnlineOtherSourcePicUrl = async({ musicInfos, onToggleSource, isRefresh, retryedSource = [] }: {
  musicInfos: LX.Music.MusicInfoOnline[]
  onToggleSource: (musicInfo?: LX.Music.MusicInfoOnline) => void
  isRefresh: boolean
  retryedSource?: LX.OnlineSource[]
}): Promise<{
  url: string
  musicInfo: LX.Music.MusicInfoOnline
  isFromCache: boolean
}> => {
  let musicInfo: LX.Music.MusicInfoOnline | null = null
  // eslint-disable-next-line no-cond-assign
  while (musicInfo = (musicInfos.shift()!)) {
    if (retryedSource.includes(musicInfo.source)) continue
    retryedSource.push(musicInfo.source)
    // if (!assertApiSupport(musicInfo.source)) continue
    console.log('try toggle to: ', musicInfo.source, musicInfo.name, musicInfo.singer, musicInfo.interval)
    onToggleSource(musicInfo)
    break
  }
  if (!musicInfo) throw new Error(global.i18n.t('toggle_source_failed'))

  if (musicInfo.meta.picUrl && !isRefresh) return { musicInfo, url: musicInfo.meta.picUrl, isFromCache: true }

  let reqPromise
  try {
    reqPromise = musicSdk[musicInfo.source].getPic(toOldMusicInfo(musicInfo))
  } catch (err: any) {
    reqPromise = Promise.reject(err)
  }
  // retryedSource.includes(musicInfo.source)
  return reqPromise.then((url: string) => {
    return { musicInfo, url, isFromCache: false }
    // eslint-disable-next-line @typescript-eslint/promise-function-async
  }).catch((err: any) => {
    console.log(err)
    return getOnlineOtherSourcePicUrl({ musicInfos, onToggleSource, isRefresh, retryedSource })
  })
}

/**
 * 获取在线歌曲封面
 */
export const handleGetOnlinePicUrl = async({ musicInfo, isRefresh, onToggleSource, allowToggleSource }: {
  musicInfo: LX.Music.MusicInfoOnline
  onToggleSource: (musicInfo?: LX.Music.MusicInfoOnline) => void
  isRefresh: boolean
  allowToggleSource: boolean
}): Promise<{
  url: string
  musicInfo: LX.Music.MusicInfoOnline
  isFromCache: boolean
}> => {
  // console.log(musicInfo.source)
  let reqPromise
  try {
    reqPromise = musicSdk[musicInfo.source].getPic(toOldMusicInfo(musicInfo))
  } catch (err) {
    reqPromise = Promise.reject(err)
  }
  return reqPromise.then((url: string) => {
    return { musicInfo, url, isFromCache: false }
  }).catch(async(err: any) => {
    console.log(err)
    if (!allowToggleSource) throw err
    onToggleSource()
    // eslint-disable-next-line @typescript-eslint/promise-function-async
    return getOtherSource(musicInfo).then(otherSource => {
      // console.log('find otherSource', otherSource.length)
      if (otherSource.length) {
        return getOnlineOtherSourcePicUrl({
          musicInfos: [...otherSource],
          onToggleSource,
          isRefresh,
          retryedSource: [musicInfo.source],
        })
      }
      throw err
    })
  })
}


export const getOnlineOtherSourceLyricInfo = async({ musicInfos, onToggleSource, isRefresh, retryedSource = [] }: {
  musicInfos: LX.Music.MusicInfoOnline[]
  onToggleSource: (musicInfo?: LX.Music.MusicInfoOnline) => void
  isRefresh: boolean
  retryedSource?: LX.OnlineSource[]
}): Promise<{
  lyricInfo: LX.Music.LyricInfo | LX.Player.LyricInfo
  musicInfo: LX.Music.MusicInfoOnline
  isFromCache: boolean
}> => {
  let musicInfo: LX.Music.MusicInfoOnline | null = null
  // eslint-disable-next-line no-cond-assign
  while (musicInfo = (musicInfos.shift()!)) {
    if (retryedSource.includes(musicInfo.source)) continue
    retryedSource.push(musicInfo.source)
    // if (!assertApiSupport(musicInfo.source)) continue
    console.log('try toggle to: ', musicInfo.source, musicInfo.name, musicInfo.singer, musicInfo.interval)
    onToggleSource(musicInfo)
    break
  }
  if (!musicInfo) throw new Error(global.i18n.t('toggle_source_failed'))

  if (!isRefresh) {
    const lyricInfo = await getCachedLyricInfo(musicInfo)
    if (lyricInfo) return { musicInfo, lyricInfo, isFromCache: true }
  }

  let reqPromise
  try {
    // TODO: remove any type
    reqPromise = (musicSdk[musicInfo.source].getLyric(toOldMusicInfo(musicInfo))).promise
  } catch (err: any) {
    reqPromise = Promise.reject(err)
  }
  // retryedSource.includes(musicInfo.source)
  return reqPromise.then(async(lyricInfo: LX.Music.LyricInfo) => {
    return existTimeExp.test(lyricInfo.lyric) ? {
      lyricInfo,
      musicInfo,
      isFromCache: false,
    } : Promise.reject(new Error('failed'))
    // eslint-disable-next-line @typescript-eslint/promise-function-async
  }).catch((err: any) => {
    console.log(err)
    return getOnlineOtherSourceLyricInfo({ musicInfos, onToggleSource, isRefresh, retryedSource })
  })
}

/**
 * 获取在线歌词信息
 */
export const handleGetOnlineLyricInfo = async({ musicInfo, onToggleSource, isRefresh, allowToggleSource }: {
  musicInfo: LX.Music.MusicInfoOnline
  onToggleSource: (musicInfo?: LX.Music.MusicInfoOnline) => void
  isRefresh: boolean
  allowToggleSource: boolean
}): Promise<{
  musicInfo: LX.Music.MusicInfoOnline
  lyricInfo: LX.Music.LyricInfo | LX.Player.LyricInfo
  isFromCache: boolean
}> => {
  // console.log(musicInfo.source)
  let reqPromise
  try {
    // TODO: remove any type
    reqPromise = (musicSdk[musicInfo.source].getLyric(toOldMusicInfo(musicInfo))).promise
  } catch (err) {
    reqPromise = Promise.reject(err)
  }
  return reqPromise.then(async(lyricInfo: LX.Music.LyricInfo) => {
    return existTimeExp.test(lyricInfo.lyric) ? {
      musicInfo,
      lyricInfo,
      isFromCache: false,
    } : Promise.reject(new Error('failed'))
  }).catch(async(err: any) => {
    console.log(err)
    if (!allowToggleSource) throw err

    onToggleSource()
    // eslint-disable-next-line @typescript-eslint/promise-function-async
    return getOtherSource(musicInfo).then(otherSource => {
      // console.log('find otherSource', otherSource.length)
      if (otherSource.length) {
        return getOnlineOtherSourceLyricInfo({
          musicInfos: [...otherSource],
          onToggleSource,
          isRefresh,
          retryedSource: [musicInfo.source],
        })
      }
      throw err
    })
  })
}
