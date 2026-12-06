import { useCallback, useEffect, useRef, useState } from 'react'
import { LIST_IDS } from '@/config/constant'
import { addListMusics, getListMusics, removeListMusics } from '@/core/list'
import { useI18n } from '@/lang'
import playerState from '@/store/player/state'
import settingState from '@/store/setting/state'
import { toast } from '@/utils/tools'

// Share the write queue across the two player layouts, including an orientation change.
let favoriteMutation = Promise.resolve()
const pendingMusicIds = new Set<string>()

const getPlayingMusic = () => {
  const musicInfo = playerState.playMusicInfo.musicInfo
  return musicInfo && ('progress' in musicInfo ? musicInfo.metadata.musicInfo : musicInfo)
}

export default () => {
  const t = useI18n()
  const mounted = useRef(false)
  const requestRevision = useRef(0)
  const [favorite, setFavorite] = useState<{ musicId: string | null, collected: boolean }>({ musicId: null, collected: false })

  const refreshFavorite = useCallback(() => {
    if (!mounted.current) return
    const musicId = getPlayingMusic()?.id ?? null
    const revision = ++requestRevision.current
    setFavorite(current => current.musicId === musicId ? current : { musicId, collected: false })
    if (!musicId) return
    void getListMusics(LIST_IDS.LOVE).then(list => {
      if (!mounted.current || revision !== requestRevision.current || getPlayingMusic()?.id !== musicId) return
      setFavorite({ musicId, collected: list.some(music => music.id === musicId) })
    }).catch(error => {
      console.warn('Read player favorite state failed', error)
    })
  }, [])

  useEffect(() => {
    mounted.current = true
    const handleListChange = (ids: string[]) => {
      if (ids.includes(LIST_IDS.LOVE)) refreshFavorite()
    }
    global.state_event.on('playMusicInfoChanged', refreshFavorite)
    global.app_event.on('myListMusicUpdate', handleListChange)
    refreshFavorite()
    return () => {
      mounted.current = false
      global.state_event.off('playMusicInfoChanged', refreshFavorite)
      global.app_event.off('myListMusicUpdate', handleListChange)
    }
  }, [refreshFavorite])

  const handleToggleCollect = () => {
    // Capture the song at the gesture, before list loading or saving can await.
    const musicInfo = getPlayingMusic()
    if (!musicInfo || pendingMusicIds.has(musicInfo.id)) return
    pendingMusicIds.add(musicInfo.id)
    favoriteMutation = favoriteMutation.then(async() => {
      try {
        const list = await getListMusics(LIST_IDS.LOVE)
        if (list.some(music => music.id === musicInfo.id)) {
          await removeListMusics(LIST_IDS.LOVE, [musicInfo.id])
        } else {
          await addListMusics(LIST_IDS.LOVE, [musicInfo], settingState.setting['list.addMusicLocationType'])
        }
      } catch (error) {
        console.warn('Update player favorite failed', error)
        toast(t('list_update_error', { name: t('list_name_love') }))
      } finally {
        pendingMusicIds.delete(musicInfo.id)
        refreshFavorite()
      }
    })
  }

  return {
    isCollected: favorite.musicId === getPlayingMusic()?.id && favorite.collected,
    handleToggleCollect,
  }
}
