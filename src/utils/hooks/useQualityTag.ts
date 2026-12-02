import { useEffect, useState } from 'react'
import { useI18n } from '@/lang'
import type { BadgeType } from '@/components/common/Badge'

export const useQualityTag = (musicInfo: LX.Music.MusicInfo) => {
  const t = useI18n()
  const [updatedMusicInfo, setUpdatedMusicInfo] = useState(musicInfo)
  const [, setRevision] = useState(0)
  useEffect(() => {
    setUpdatedMusicInfo(musicInfo)
    const onUpdate = (next: LX.Music.MusicInfo) => {
      if (next.id !== musicInfo.id || next.source !== musicInfo.source) return
      setUpdatedMusicInfo(next)
      // 探测可能原地修改同一个对象，独立版本号保证 memo 行也能刷新。
      setRevision(value => value + 1)
    }
    const onApiUpdate = () => { setRevision(value => value + 1) }
    global.state_event?.on('apiSourceUpdated', onApiUpdate)
    global.app_event.on('musicInfoUpdate', onUpdate)
    return () => {
      global.app_event.off('musicInfoUpdate', onUpdate)
      global.state_event?.off('apiSourceUpdated', onApiUpdate)
    }
  }, [musicInfo])
  let info: { type: BadgeType | null, text: string } = { type: null, text: '' }
  if (updatedMusicInfo.source === 'local') return info
  const q = updatedMusicInfo.meta._qualitys ?? {}
  const supported = global.lx.qualityList[musicInfo.source]
  const has = (type: LX.Quality) => q[type] && (!supported || supported.includes(type))
  if (has('master')) {
    info.type = 'secondary'
    info.text = t('download_quality_master')
  } else if (has('atmos_plus')) {
    info.type = 'secondary'
    info.text = t('download_quality_atmos_plus')
  } else if (has('atmos')) {
    info.type = 'secondary'
    info.text = t('download_quality_atmos')
  } else if (has('hires')) {
    info.type = 'secondary'
    info.text = t('download_quality_hires')
  } else if (has('flac24bit')) {
    info.type = 'secondary'
    info.text = t('quality_lossless_24bit')
  } else if (has('flac') || has('ape')) {
    info.type = 'secondary'
    info.text = t('quality_lossless')
  } else if (has('320k')) {
    info.type = 'tertiary'
    info.text = t('quality_high_quality')
  }

  return info
}

