import leaderboardState, { type Board, type ListDetailInfo } from '@/store/leaderboard/state'
import leaderboardActions from '@/store/leaderboard/action'
import { deduplicationList, toNewMusicInfo } from '@/utils'
import musicSdk from '@/utils/musicSdk'
import { supplementQuality } from '@/core/music/qualitySupplement'

/**
 * 获取排行榜内单页歌曲
 * @param id 排行榜id  {souce}__{bangId}
 * @param isRefresh 是否跳过缓存
 * @returns
 */
export const setListDetailInfo = (id: string) => {
  clearListDetail()
  const [source] = id.split('__') as [LX.OnlineSource, string]
  leaderboardActions.setListDetailInfo(source, id)
}
export const setListDetail = (result: ListDetailInfo, id: string, page: number) => {
  return leaderboardActions.setListDetail(result, id, page)
}

export const clearListDetail = () => {
  leaderboardActions.clearListDetail()
}

const setBoard = (board: Board, source: LX.OnlineSource) => {
  leaderboardActions.setBoard(board, source)
}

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
type CacheValue = DetailCache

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

export const getBoardsList = async(source: LX.OnlineSource) => {
  // const source = (await getLeaderboardSetting()).source as LX.OnlineSource
  if (leaderboardState.boards[source]) return leaderboardState.boards[source].list
  const board = await (musicSdk[source]?.leaderboard.getBoards() as Promise<Board>)
  setBoard(board, source)
  return leaderboardState.boards[source]!.list
}

/**
 * 获取排行榜内单页分页歌曲（用于在本地控制每页大小）
 * @param source 源
 * @param bangId 排行榜id
 * @param page 页数
 * @returns
 */
const getListLimit = async(source: LX.OnlineSource, id: string, page: number, listCache: DetailCache): Promise<ListDetailInfo> => {
  const listKey = `${source}__${id}`
  const isCurrent = () => cache.get(listKey) === listCache
  const probePage = async(result: ListDetailInfo) => {
    // 等待当前本地页音质补全后再展示，缓存命中同样复用探测缓存。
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
      const result = await (musicSdk[source]?.leaderboard.getList(id, listCache.sourcePage + 1) ?? Promise.reject(new Error('source not found'))) as ListDetailInfo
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
 * 获取排行榜内单页歌曲
 * @param id 排行榜id  {souce}__{bangId}
 * @param isRefresh 是否跳过缓存
 * @returns
 */
export const getListDetail = async(id: string, page: number, isRefresh = false): Promise<ListDetailInfo> => {
  // console.log(tabId)
  const [source, bangId] = id.split('__') as [LX.OnlineSource, string]
  const listKey = `${source}__${bangId}`
  let listCache = cache.get(listKey)
  if (!listCache || isRefresh) {
    cache.set(listKey, listCache = createDetailCache())
  }

  return getListLimit(source, bangId, page, listCache)
}

/**
 * 获取排行榜内全部歌曲
 * @param id 排行榜id  {souce}__{id}
 * @param isRefresh 是否跳过缓存
 * @returns
 */
export const getListDetailAll = async(id: string, isRefresh = false): Promise<LX.Music.MusicInfoOnline[]> => {
  const [source, bangId] = id.split('__') as [LX.OnlineSource, string]
  // console.log(tabId)
  const listKey = `${source}__${bangId}`
  let listCache = cache.get(listKey)
  if (!listCache || isRefresh) {
    cache.set(listKey, listCache = createDetailCache())
  }
  // Keep the whole traversal in one generation, including already cached pages.
  const generation = listCache
  const list: LX.Music.MusicInfoOnline[] = []
  let page = 1
  let maxPage = 1
  do {
    const result = await getListLimit(source, bangId, page, generation)
    if (cache.get(listKey) !== generation) throw new Error('List cache expired')
    list.push(...result.list)
    maxPage = Math.ceil(result.total / result.limit)
  } while (++page <= maxPage)
  return deduplicationList(list)
}

/**
 * 获取并设置排行榜内单页歌曲
 * @param id 排行榜id  {souce}__{id}
 * @param isRefresh 是否跳过缓存
 * @returns
 */
// export const getAndSetListDetail = async(id: string, page: number, isRefresh = false) => {
//   // let [source, bangId] = tabId.split('__')
//   // if (!bangId) return
//   let key = `${id}__${page}`

//   if (!isRefresh && leaderboardState.listDetailInfo.key == key && leaderboardState.listDetailInfo.list.length) return

//   leaderboardState.listDetailInfo.key = key

//   return getListDetail(id, page, isRefresh).then((result: ListDetailInfo) => {
//     if (key != leaderboardState.listDetailInfo.key) return
//     setListDetail(result, id, page)
//   }).catch((error: any) => {
//     clearListDetail()
//     console.log(error)
//     throw error
//   })
// }
