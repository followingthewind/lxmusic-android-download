import { forwardRef, useEffect, useImperativeHandle, useRef, useState } from 'react'
import { ScrollView, TouchableOpacity, View } from 'react-native'

import Dialog, { type DialogType } from '@/components/common/Dialog'
import Text from '@/components/common/Text'
import { Icon } from '@/components/common/Icon'
import { useTheme } from '@/store/theme/hook'
import { useI18n } from '@/lang'
import { createStyle } from '@/utils/tools'
import { addTasks } from '@/core/download'
import settingState from '@/store/setting/state'
import { QUALITY_RANK, getAvailableQualities } from '@/core/music/utils'
import { supplementQuality } from '@/core/music/qualitySupplement'

export interface DownloadModalProps {
  onDownloaded?: () => void
}

export interface DownloadModalType {
  show: (musicInfos: LX.Music.MusicInfo[], listId?: string) => void
}

const DownloadModal = forwardRef<DownloadModalType, DownloadModalProps>(({ onDownloaded }, ref) => {
  const t = useI18n()
  const theme = useTheme()
  const dialogRef = useRef<DialogType>(null)
  const showGenRef = useRef(0)
  const mountedRef = useRef(true)
  const readyRef = useRef(false)
  const [isLoading, setIsLoading] = useState(true)
  const [musicInfos, setMusicInfos] = useState<LX.Music.MusicInfo[]>([])
  const [availableQualitys, setAvailableQualitys] = useState<LX.Quality[]>(QUALITY_RANK)
  const [activeQuality, setActiveQuality] = useState<LX.Quality>(settingState.setting['download.quality'])

  const calcAvailable = (online: LX.Music.MusicInfoOnline[]) => {
    let list: LX.Quality[]
    if (online.length <= 1) {
      list = online.length ? getAvailableQualities(online[0]) : []
    } else {
      const union = new Set<LX.Quality>()
      for (const info of online) for (const q of getAvailableQualities(info)) union.add(q)
      list = QUALITY_RANK.filter(q => union.has(q))
    }
    if (!list.length) list = ['128k']
    return list
  }

  useEffect(() => {
    mountedRef.current = true
    showGenRef.current++
    return () => {
      mountedRef.current = false
      readyRef.current = false
    }
  }, [])

  const invalidate = () => {
    showGenRef.current++
    readyRef.current = false
    setIsLoading(true)
  }

  useEffect(() => {
    const onApiUpdate = () => {
      if (!readyRef.current) return
      const online = musicInfos.filter((song): song is LX.Music.MusicInfoOnline => song.source !== 'local')
      if (!online.length) return
      const next = calcAvailable(online)
      setAvailableQualitys(next)
      setActiveQuality(prev => next.includes(prev) ? prev : next[0])
    }
    global.state_event.on('apiSourceUpdated', onApiUpdate)
    return () => { global.state_event.off('apiSourceUpdated', onApiUpdate) }
  }, [musicInfos])

  useImperativeHandle(ref, () => ({
    show(infos) {
      const gen = ++showGenRef.current
      const isCurrent = () => mountedRef.current && showGenRef.current === gen
      const online = infos.filter(i => i.source != 'local')
      readyRef.current = false
      setIsLoading(true)
      setAvailableQualitys([])
      setMusicInfos(infos)
      requestAnimationFrame(() => {
        if (isCurrent()) dialogRef.current?.setVisible(true)
      })
      // 只展示加载状态；全部歌曲探测完才一次性展示完整可选音质。
      void Promise.allSettled(
        (['wy', 'tx', 'kg'] as const).map(async source => {
          const songs = online.filter(song => song.source === source)
          if (songs.length) await supplementQuality(songs, source, isCurrent)
        }),
      ).then(() => {
        if (!isCurrent()) return
        const next = calcAvailable(online)
        const preferred = settingState.setting['download.quality']
        setAvailableQualitys(next)
        setActiveQuality(next.includes(preferred) ? preferred : next[0])
        readyRef.current = true
        setIsLoading(false)
      })
    },
  }))

  const handleDownload = () => {
    if (!readyRef.current || isLoading) return
    readyRef.current = false
    showGenRef.current++
    dialogRef.current?.setVisible(false)
    void addTasks(musicInfos, activeQuality)
    onDownloaded?.()
  }

  return (
    <Dialog ref={dialogRef} title={t('download_select_quality')} onHide={invalidate} closeBtn>
      <View style={styles.container}>
        <Text size={13} color={theme['c-font-label']} style={styles.desc} numberOfLines={2}>
          {musicInfos.length > 1
            ? t('download_select_quality_multi_desc', { num: musicInfos.length })
            : `${musicInfos[0]?.name ?? ''} - ${musicInfos[0]?.singer ?? ''}`}
        </Text>
        {isLoading ? <Text size={14}>{t('list_loading')}</Text> : <>
        <ScrollView style={styles.qualityList} keyboardShouldPersistTaps={'always'}>
          {
            availableQualitys.map(quality => (
              <TouchableOpacity
                key={quality}
                style={styles.qualityItem}
                onPress={() => { setActiveQuality(quality) }}
              >
                <Text size={15} color={activeQuality == quality ? theme['c-primary-font-active'] : theme['c-font']}>
                  {t(`download_quality_${quality}`)}
                </Text>
                {activeQuality == quality ? <Icon name="checkbox-marked" size={16} color={theme['c-primary']} /> : null}
              </TouchableOpacity>
            ))
          }
        </ScrollView>
        <View style={styles.footer}>
          <TouchableOpacity style={{ ...styles.btn, backgroundColor: theme['c-button-background'] }} onPress={handleDownload}>
            <Text size={14} color={theme['c-button-font']}>{t('download_start')}</Text>
          </TouchableOpacity>
        </View>
        </>}
      </View>
    </Dialog>
  )
})

export default DownloadModal

const styles = createStyle({
  container: {
    paddingTop: 10,
    paddingBottom: 15,
    paddingLeft: 15,
    paddingRight: 15,
  },
  desc: {
    marginBottom: 8,
  },
  qualityList: {
    maxHeight: 220,
  },
  qualityItem: {
    height: 42,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingLeft: 6,
    paddingRight: 6,
  },
  footer: {
    marginTop: 12,
    flexDirection: 'row',
    justifyContent: 'flex-end',
  },
  btn: {
    paddingLeft: 18,
    paddingRight: 18,
    paddingTop: 8,
    paddingBottom: 8,
    borderRadius: 4,
  },
})
