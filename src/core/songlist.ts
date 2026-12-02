import songlistState, { type TagInfo, type ListDetailInfo, type ListInfo } from '@/store/songlist/state'
import songlistActions from '@/store/songlist/action'
import { deduplicationList, toNewMusicInfo } from '@/utils'
import musicSdk from '@/utils/musicSdk'
import { supplementQuality } from '@/core/music/qualitySupplement'


// Each cache object is one refresh generation. Queue tails live outside generations
// so even a refresh cannot overlap upstream loads for the same list.
interface DetailCache {
  pages: Map<number, ListDetailInfo>
  pending: Map<number, Promise<ListDetailInfo>>
  sourcePage: number
  nextPage: number
  tempList: ListDetailInfo['list']
  lastResult?: ListDetailInfo
  finished: boolean
}
type CacheValue = DetailCache | ListInfo

const cache = new Map<string, CacheValue>()
const loadTails = new Map<string, Promise<void>>()
const createDetailCache = (): DetailCache => ({
  pages: new Map(),
  pending: new Map(),
  sourcePage: 0,
  nextPage: 1,
  tempList: [],
  finished: false,
})
const LIST_LOAD_LIMIT = 30


/**
 * 获取排序列表
 * @param source
 * @returns
 */
export const getSortList = (source: LX.OnlineSource) => {
  return songlistState.sortList[source]!
}

/**
 * 获取标签列表
 * @param source
 * @returns
 */
export const getTags = async<T extends LX.OnlineSource>(source: T) => {
  if (songlistState.tags[source]) return songlistState.tags[source] as TagInfo<T>
  const info = await (musicSdk[source]?.songList.getTags() as Promise<TagInfo<T>>)
  songlistActions.setTags(info, source)
  return info
}

/**
 * 设置列表加载加载前的基本信息（用于加载失败后的重新加载）
 * @param source
 * @param tagId
 * @param sortId
 */
export const setListInfo: typeof songlistActions.setListInfo = (source, tagId, sortId) => {
  clearList()
  songlistActions.setListInfo(source, tagId, sortId)
}
/**
 * 设置列表信息
 * @param result
 * @param tagId
 * @param sortId
 * @param page
 * @returns
 */
export const setList: typeof songlistActions.setList = (result, tagId, sortId, page) => {
  return songlistActions.setList(result, tagId, sortId, page)
}

export const clearList = () => {
  songlistActions.clearList()
}

/**
 * 获取歌单列表
 * @param source 歌单源
 * @param tabId 类型id
 * @param sortId 排序
 * @param page 页数
 * @param isRefresh 是否跳过缓存
 * @returns
 */
export const getList = async(source: LX.OnlineSource, tabId: string, sortId: string, page: number, isRefresh = false): Promise<ListInfo> => {
  let pageKey = `slist__${source}__${sortId}__${tabId}__${page}`

  let listCache = cache.get(pageKey) as ListInfo
  if (listCache) {
    if (isRefresh) cache.delete(pageKey)
    else return listCache
  }

  return musicSdk[source]?.songList.getList(sortId, tabId, page).then((result: ListInfo) => {
    cache.set(pageKey, result)
    return result
    // if (pageKey != listInfo.key) return
    // setList(result, tabId, sortId, page)
  })
}


/**
 * 获取歌单详情内单页分页歌曲（用于在本地控制每页大小）
 * @param source 源
 * @param id 歌单id
 * @param page 页数
 * @returns
 */
const getListDetailLimit = async(source: LX.OnlineSource, id: string, page: number, listCache: DetailCache): Promise<ListDetailInfo> => {
  const listKey = `sdetail__${source}__${id}`
  const isCurrent = () => cache.get(listKey) === listCache
  const probePage = async(result: ListDetailInfo) => {
    // 歌单按用户要求：当前页音质探测完成后再展示，避免标签随后跳变。
    // 只等待本地当前页，不探测整张上游歌单；缓存命中同样复用探测缓存。
    await supplementQuality(result.list, source, isCurrent).catch(error => {
      console.log('List quality supplement failed', error)
    })
    assertCurrent()
    return result
  }
  const assertCurrent = () => {
    if (!isCurrent()) throw new Error('List cache expired')
  }
  assertCurrent()
  const cached = listCache.pages.get(page)
  if (cached) return probePage(cached)
  const pending = listCache.pending.get(page)
  if (pending) return probePage(await pending)

  const request = (loadTails.get(listKey) ?? Promise.resolve()).then(async() => {
    assertCurrent()
    // Another page request may already have produced this page while we waited.
    while (!listCache.pages.has(page) && !listCache.finished) {
      const result = await (musicSdk[source]?.songList.getListDetail(id, listCache.sourcePage + 1) ?? Promise.reject(new Error('source not found'))) as ListDetailInfo
      assertCurrent()
      const list = deduplicationList(result.list.map(m => toNewMusicInfo(m)) as LX.Music.MusicInfoOnline[])
      // 先生成独立分页数组，再等待实际请求页的音质补全。
      const remaining = [...listCache.tempList, ...list]
      listCache.sourcePage++
      listCache.finished = listCache.sourcePage >= Math.ceil(result.total / result.limit)
      listCache.lastResult = result
      while (remaining.length >= LIST_LOAD_LIMIT || (listCache.finished && remaining.length > 0)) {
        const localPage = listCache.nextPage++
        listCache.pages.set(localPage, {
          ...result,
          list: remaining.splice(0, LIST_LOAD_LIMIT),
          page: localPage,
          limit: LIST_LOAD_LIMIT,
        })
      }
      listCache.tempList = remaining
    }
    assertCurrent()
    let result = listCache.pages.get(page)
    if (!result) {
      result = { ...listCache.lastResult!, list: [], page, limit: LIST_LOAD_LIMIT }
      listCache.pages.set(page, result)
    }
    return result
  })
  // A failed load must release the queue and allow a later request to retry.
  const tail = request.then(() => {}, () => {})
  loadTails.set(listKey, tail)
  listCache.pending.set(page, request)
  try {
    // 音质等待放在 SDK 分页队列之外，避免阻塞其他页的列表请求。
    return await probePage(await request)
  } finally {
    listCache.pending.delete(page)
    if (loadTails.get(listKey) === tail) loadTails.delete(listKey)
  }
}

/**
 * 设置列表加载加载前的基本信息（用于加载失败后的重新加载）
 * @param source
 * @param tagId
 * @param sortId
 */
export const setListDetailInfo: typeof songlistActions.setListDetailInfo = (source, id) => {
  clearListDetail()
  songlistActions.setListDetailInfo(source, id)
}
export const setListDetail: typeof songlistActions.setListDetail = (result, id, page) => {
  return songlistActions.setListDetail(result, id, page)
}

export const clearListDetail = () => {
  songlistActions.clearListDetail()
}

/**
 * 获取歌单内单页歌曲
 * @param id 歌单id
 * @param source 歌单源
 * @param isRefresh 是否跳过缓存
 * @returns
 */
export const getListDetail = async(id: string, source: LX.OnlineSource, page: number, isRefresh = false): Promise<ListDetailInfo> => {
  const listKey = `sdetail__${source}__${id}`
  let listCache = cache.get(listKey) as DetailCache | undefined
  if (!listCache || isRefresh) {
    cache.set(listKey, listCache = createDetailCache())
  }

  return getListDetailLimit(source, id, page, listCache)
}

/**
 * 获取歌单内全部歌曲
 * @param id 歌单id
 * @param source 歌单源
 * @param isRefresh 是否跳过缓存
 * @returns
 */
export const getListDetailAll = async(source: LX.OnlineSource, id: string, isRefresh = false): Promise<LX.Music.MusicInfoOnline[]> => {
  // console.log(tabId)
  const listKey = `sdetail__${source}__${id}`
  let listCache = cache.get(listKey) as DetailCache | undefined
  if (!listCache || isRefresh) {
    cache.set(listKey, listCache = createDetailCache())
  }
  // Keep the whole traversal in one generation, including already cached pages.
  const generation = listCache
  const list: LX.Music.MusicInfoOnline[] = []
  let page = 1
  let maxPage = 1
  do {
    const result = await getListDetailLimit(source, id, page, generation)
    if (cache.get(listKey) !== generation) throw new Error('List cache expired')
    list.push(...result.list)
    maxPage = Math.ceil(result.total / result.limit)
  } while (++page <= maxPage)
  return deduplicationList(list)
}
