import { memo, useCallback, useMemo, useRef, useState } from 'react'
import { StyleSheet, TouchableOpacity, View } from 'react-native'

import Section from '../../components/Section'
import SubTitle from '../../components/SubTitle'
import Slider from '../../components/Slider'
import { CHUNK_SIZE_OPTIONS, normalizeChunkSize } from '@/core/download/chunkSize'
import CheckBox from '@/components/common/CheckBox'
import Text from '@/components/common/Text'
import ChoosePath, { type ChoosePathType } from '@/components/common/ChoosePath'
import { useSettingValue } from '@/store/setting/hook'
import { useTheme } from '@/store/theme/hook'
import { updateSetting } from '@/core/common'
import { useI18n } from '@/lang'
import { QUALITY_RANK } from '@/core/music/utils'
import { getSavePath } from '@/core/download'

const QUALITYS: LX.Quality[] = QUALITY_RANK

const FALLBACK_OPTIONS: Array<{ id: LX.BatchQualityFallback, key: string }> = [
  { id: 'higher', key: 'setting_download_batch_fallback_higher' },
  { id: 'lower', key: 'setting_download_batch_fallback_lower' },
  { id: 'highest', key: 'setting_download_batch_fallback_highest' },
]

const FILE_NAME_OPTIONS: Array<{ id: LX.AppSetting['download.fileName'], key: string }> = [
  { id: '歌名 - 歌手', key: 'setting_download_file_name_name_singer' },
  { id: '歌手 - 歌名', key: 'setting_download_file_name_singer_name' },
  { id: '歌名', key: 'setting_download_file_name_name' },
]

const QualityItem = ({ id }: { id: LX.Quality }) => {
  const t = useI18n()
  const quality = useSettingValue('download.quality')
  const isActive = useMemo(() => quality == id, [quality, id])

  return (
    <CheckBox
      marginRight={8}
      marginBottom={8}
      check={isActive}
      label={t(`download_quality_${id}` as any)}
      onChange={() => { updateSetting({ 'download.quality': id }) }}
      need
    />
  )
}

const FallbackItem = ({ id, label }: { id: LX.BatchQualityFallback, label: string }) => {
  const fallback = useSettingValue('download.batchQualityFallback')
  const isActive = useMemo(() => fallback == id, [fallback, id])
  return (
    <CheckBox
      marginRight={8}
      marginBottom={8}
      check={isActive}
      label={label}
      onChange={() => { updateSetting({ 'download.batchQualityFallback': id }) }}
      need
    />
  )
}

const FileNameItem = ({ id, label }: { id: LX.AppSetting['download.fileName'], label: string }) => {
  const fileName = useSettingValue('download.fileName')
  const isActive = useMemo(() => fileName == id, [fileName, id])

  return (
    <CheckBox
      marginRight={8}
      marginBottom={8}
      check={isActive}
      label={label}
      onChange={() => { updateSetting({ 'download.fileName': id }) }}
    />
  )
}

export default memo(() => {
  const t = useI18n()
  const theme = useTheme()
  const chunkSize = useSettingValue('download.chunkSize')
  const saveLrc = useSettingValue('download.saveLrc')
  const embedLyric = useSettingValue('download.embedLyric')
  const embedLyricTranslation = useSettingValue('download.embedLyricTranslation')
  const embedLyricRoma = useSettingValue('download.embedLyricRoma')
  const embedCover = useSettingValue('download.embedCover')
  const savePath = useSettingValue('download.path')
  const choosePathRef = useRef<ChoosePathType>(null)
  const [isShowChoosePath, setShowChoosePath] = useState(false)

  const handleShowChoosePath = useCallback(() => {
    setShowChoosePath(true)
    requestAnimationFrame(() => {
      choosePathRef.current?.show({
        title: t('setting_download_path'),
        dirOnly: true,
      })
    })
  }, [t])

  const handleSelectPath = useCallback((path: string) => {
    setShowChoosePath(false)
    updateSetting({ 'download.path': path })
  }, [])

  const handleResetPath = useCallback(() => {
    updateSetting({ 'download.path': '' })
  }, [])

  return (
    <Section title={t('setting_download')}>
      <SubTitle title={t('setting_download_quality')}>
        <View style={styles.list}>
          {QUALITYS.map(id => <QualityItem key={id} id={id} />)}
        </View>
      </SubTitle>
      <SubTitle title={t('setting_download_batch_fallback')}>
        <View style={styles.list}>
          {FALLBACK_OPTIONS.map(({ id, key }) => <FallbackItem key={id} id={id} label={t(key as any)} />)}
        </View>
        <Text size={12} color={theme['c-font-label']} style={styles.tip}>
          {t('setting_download_batch_fallback_desc')}
        </Text>
      </SubTitle>
      <SubTitle title={t('setting_download_chunk_size')}>
        <View style={styles.chunkSlider}>
          <Slider
            minimumValue={0}
            maximumValue={4}
            step={1}
            value={CHUNK_SIZE_OPTIONS.indexOf(normalizeChunkSize(chunkSize) as typeof CHUNK_SIZE_OPTIONS[number])}
            onSlidingComplete={value => {
              const index = Math.max(0, Math.min(4, Math.round(value)))
              updateSetting({ 'download.chunkSize': CHUNK_SIZE_OPTIONS[index] })
            }}
          />
          <View style={styles.chunkLabels}>
            <Text size={11} color={theme['c-font-label']}>{t('setting_download_chunk_min')}</Text>
            <Text size={11} color={theme['c-font-label']}>{t('setting_download_chunk_medium')}</Text>
            <Text size={11} color={theme['c-font-label']}>{t('setting_download_chunk_max')}</Text>
          </View>
        </View>
        <Text size={12} color={theme['c-font-label']} style={styles.tip}>
          {t('setting_download_chunk_size_desc')}
        </Text>
      </SubTitle>
      <SubTitle title={t('setting_download_file_name')}>
        <View style={styles.list}>
          {FILE_NAME_OPTIONS.map(({ id, key }) => <FileNameItem key={id} id={id} label={t(key as any)} />)}
        </View>
      </SubTitle>
      <SubTitle title={t('setting_download_path')}>
        <View style={styles.pathRow}>
          <Text size={13} color={theme['c-font-label']} numberOfLines={2} style={styles.pathText}>
            {savePath || getSavePath()}
          </Text>
          <View style={styles.pathBtns}>
            <TouchableOpacity style={styles.pathBtn} onPress={handleShowChoosePath}>
              <Text size={13} color={theme['c-primary']}>{t('setting_download_path_select')}</Text>
            </TouchableOpacity>
            {savePath ? (
              <TouchableOpacity style={styles.pathBtn} onPress={handleResetPath}>
                <Text size={13} color={theme['c-font-label']}>{t('setting_download_path_reset')}</Text>
              </TouchableOpacity>
            ) : null}
          </View>
        </View>
      </SubTitle>
      <SubTitle title={t('setting_download_other')}>
        <CheckBox
          marginRight={8}
          marginBottom={8}
          check={saveLrc}
          label={t('setting_download_save_lrc')}
          onChange={(check) => { updateSetting({ 'download.saveLrc': check }) }}
        />
      </SubTitle>
      <SubTitle title={t('setting_download_embed')}>
        <CheckBox
          marginRight={8}
          marginBottom={8}
          check={embedCover}
          label={t('setting_download_embed_cover')}
          onChange={(check) => { updateSetting({ 'download.embedCover': check }) }}
        />
        <CheckBox
          marginRight={8}
          marginBottom={8}
          check={embedLyric}
          label={t('setting_download_embed_lyric')}
          onChange={(check) => { updateSetting({ 'download.embedLyric': check }) }}
        />
        <CheckBox
          marginRight={8}
          marginBottom={8}
          check={embedLyricTranslation}
          label={t('setting_download_embed_lyric_translation')}
          onChange={(check) => { updateSetting({ 'download.embedLyricTranslation': check }) }}
        />
        <CheckBox
          marginRight={8}
          marginBottom={8}
          check={embedLyricRoma}
          label={t('setting_download_embed_lyric_roma')}
          onChange={(check) => { updateSetting({ 'download.embedLyricRoma': check }) }}
        />
        <Text size={12} color={theme['c-font-label']} style={styles.tip}>
          {t('setting_download_embed_desc')}
        </Text>
      </SubTitle>
      {isShowChoosePath ? <ChoosePath ref={choosePathRef} onConfirm={handleSelectPath} /> : null}
    </Section>
  )
})

const styles = StyleSheet.create({
  chunkSlider: {
    width: '100%',
    maxWidth: 300,
  },
  chunkLabels: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    paddingHorizontal: 10,
    marginBottom: 8,
  },
  list: {
    flexDirection: 'row',
    flexWrap: 'wrap',
  },
  pathRow: {
    marginRight: 15,
  },
  pathText: {
    marginBottom: 6,
  },
  pathBtns: {
    flexDirection: 'row',
  },
  pathBtn: {
    marginRight: 18,
    paddingTop: 4,
    paddingBottom: 4,
  },
  tip: {
    marginTop: 2,
    marginBottom: 8,
  },
})
