import { forwardRef, useEffect, useImperativeHandle, useRef } from 'react'
import OnlineList, { type OnlineListType, type OnlineListProps } from '@/components/OnlineList'
import { getCachedList, search } from '@/core/search/music'
import searchMusicState, { type Source } from '@/store/search/music/state'

// export type MusicListProps = Pick<OnlineListProps,
// 'onLoadMore'
// | 'onPlayList'
// | 'onRefresh'
// >

export interface MusicListType {
  loadList: (text: string, source: Source) => void
}

export default forwardRef<MusicListType, {}>((props, ref) => {
  const listRef = useRef<OnlineListType>(null)
  const searchInfoRef = useRef<{ text: string, source: Source }>({ text: '', source: 'kw' })
  const isUnmountedRef = useRef(false)
  const requestRef = useRef(0)
  const load = async(text: string, source: Source, page: number, mode: 'load' | 'refresh' | 'more') => {
    const request = ++requestRef.current
    const isCurrent = () => !isUnmountedRef.current && request === requestRef.current
    searchInfoRef.current = { text, source }
    if (mode === 'load') listRef.current?.setList([], false, source === 'all')
    listRef.current?.setStatus(mode === 'refresh' ? 'refreshing' : 'loading')
    try {
      const cached = mode !== 'refresh' ? await getCachedList(text, source) : undefined
      if (!isCurrent()) return
      const list = mode === 'load' && cached ? cached : await search(text, page, source, mode === 'refresh')
      if (!isCurrent()) return
      requestAnimationFrame(() => {
        if (!isCurrent()) return
        const info = searchMusicState.listInfos[source]!
        listRef.current?.setList(list, mode === 'more', source === 'all')
        listRef.current?.setStatus(info.maxPage <= info.page ? 'end' : 'idle')
      })
    } catch {
      if (isCurrent()) listRef.current?.setStatus('error')
    }
  }
  useImperativeHandle(ref, () => ({
    loadList: async(text, source) => load(text, source, 1, 'load'),
  }))

  useEffect(() => {
    isUnmountedRef.current = false
    return () => {
      isUnmountedRef.current = true
    }
  }, [])

  const handleRefresh: OnlineListProps['onRefresh'] = () => {
    const { text, source } = searchInfoRef.current
    void load(text, source, 1, 'refresh')
  }
  const handleLoadMore: OnlineListProps['onLoadMore'] = () => {
    const { text, source } = searchInfoRef.current
    const info = searchMusicState.listInfos[source]!
    void load(text, source, info.list.length ? info.page + 1 : 1, 'more')
  }

  return <OnlineList
    ref={listRef}
    onRefresh={handleRefresh}
    onLoadMore={handleLoadMore}
    checkHomePagerIdle
  />
})

