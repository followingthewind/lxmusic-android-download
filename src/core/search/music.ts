import searchMusicState, { type Source } from '@/store/search/music/state'
import searchMusicActions, { type SearchResult } from '@/store/search/music/action'
import musicSdk from '@/utils/musicSdk'
import { supplementQuality } from '@/core/music/qualitySupplement'

export const setSource: typeof searchMusicActions['setSource'] = (source) => {
  searchMusicActions.setSource(source)
}
export const setSearchText: typeof searchMusicActions['setSearchText'] = (text) => {
  searchMusicActions.setSearchText(text)
}
export const setListInfo: typeof searchMusicActions.setListInfo = (result, id, page) => {
  return searchMusicActions.setListInfo(result, id, page)
}

const generations = new Map<Source, number>()
const completed = new Map<Source, string>()
const pending = new Map<Source, { text: string, promise: Promise<LX.Music.MusicInfoOnline[]> }>()
const SOURCE_TIMEOUT = 12000
const withSourceTimeout = async<T>(request: Promise<T>, source: Source): Promise<T> => new Promise<T>((resolve, reject) => {
  const timer = setTimeout(() => { reject(new Error(`source timeout: ${source}`)) }, SOURCE_TIMEOUT)
  request.then(value => { clearTimeout(timer); resolve(value) }, error => { clearTimeout(timer); reject(error) })
})

// 缓存可能已经写入 state，但音质仍在补探测；展示前必须等待当前任务。
export const getCachedList = async(text: string, source: Source): Promise<LX.Music.MusicInfoOnline[] | undefined> => {
  const task = pending.get(source)
  const generation = generations.get(source)
  if (task) {
    if (task.text !== text) return
    const list = await task.promise
    if (generations.get(source) !== generation) return
    const info = searchMusicState.listInfos[source]!
    if (completed.get(source) === info.key && info.key === `${info.page}__${text}`) return list
    return
  }
  const info = searchMusicState.listInfos[source]!
  if (info.key === `${info.page}__${text}` && completed.get(source) === info.key) return info.list
}

export const clearListInfo: typeof searchMusicActions.clearListInfo = (source) => {
  generations.set(source, (generations.get(source) ?? 0) + 1)
  completed.delete(source)
  pending.delete(source)
  searchMusicActions.clearListInfo(source)
}


const performSearch = async(text: string, page: number, sourceId: Source, forceRefresh: boolean): Promise<LX.Music.MusicInfoOnline[]> => {
  const listInfo = searchMusicState.listInfos[sourceId]!
  const generation = (generations.get(sourceId) ?? 0) + 1
  generations.set(sourceId, generation)
  const key = `${page}__${text}`
  const isCurrent = () => generations.get(sourceId) === generation && listInfo.key === key
  if (!text) {
    completed.delete(sourceId)
    listInfo.key = key
    return []
  }
  const supplementNew = async(list: LX.Music.MusicInfoOnline[], previous: Set<LX.Music.MusicInfoOnline>) => {
    const added = list.filter(song => !previous.has(song))
    await Promise.all([...new Set(added.map(song => song.source))].map(async source => {
      await supplementQuality(added.filter(song => song.source === source), source, isCurrent)
    }))
  }
  if (sourceId == 'all') {
    completed.delete(sourceId)
    listInfo.key = key
    let failures = 0
    let task = []
    for (const source of searchMusicState.sources) {
      if (source == 'all') continue
      const request = (musicSdk[source]?.musicSearch.search(text, page, searchMusicState.listInfos.all.limit) as Promise<SearchResult>) ?? Promise.reject(new Error('source not found: ' + source))
      task.push(withSourceTimeout(request, source).catch((error: any) => {
        failures++
        console.log(error)
        return {
          allPage: 1,
          limit: 30,
          list: [],
          source,
          total: 0,
        }
      }))
    }
    return Promise.all(task).then(async(results: SearchResult[]) => {
      if (!isCurrent()) return []
      if (failures === task.length) throw new Error('all music sources failed')
      setSearchText(text)
      setSource(sourceId)
      // setListInfo 返回累计列表；仅补探测本页真正加入的实例。
      const previous = new Set(page > 1 ? listInfo.list : [])
      const list = setListInfo(results, page, text)
      await supplementNew(list, previous)
      if (!isCurrent()) return []
      if (list.length) completed.set(sourceId, key)
      return list
    })
  } else {
    if (!forceRefresh && listInfo.key === key && completed.get(sourceId) === key) return listInfo.list
    listInfo.key = key
    completed.delete(sourceId)
    try {
      const sdk = musicSdk[sourceId]
      if (!sdk) throw new Error('source not found: ' + sourceId)
      const data = await sdk.musicSearch.search(text, page, listInfo.limit) as SearchResult
      if (!isCurrent()) return []
      const previous = new Set(page > 1 ? listInfo.list : [])
      const list = setListInfo(data, page, text)
      await supplementNew(list, previous)
      if (!isCurrent()) return []
      if (list.length) completed.set(sourceId, key)
      return list
    } catch (err: any) {
      if (!isCurrent()) return []
      if (listInfo.list.length && page == 1) clearListInfo(sourceId)
      throw err
    }
  }
}


export const search = async(text: string, page: number, source: Source, forceRefresh = false): Promise<LX.Music.MusicInfoOnline[]> => {
  const promise = performSearch(text, page, source, forceRefresh)
  const task = { text, promise }
  pending.set(source, task)
  // 仅删除自己的任务，避免旧请求清理新请求的就绪屏障。
  const cleanup = () => { if (pending.get(source) === task) pending.delete(source) }
  void promise.then(cleanup, cleanup)
  return promise
}
