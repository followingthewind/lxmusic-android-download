import { useEffect, useRef, useState } from 'react'
import { ActivityIndicator, AppState, View } from 'react-native'
import OnlineList, { type OnlineListType } from '@/components/OnlineList'
import Button from '@/components/common/Button'
import { Icon } from '@/components/common/Icon'
import Text from '@/components/common/Text'
import { getDailyRecommendations, type DailyRecommendationResult } from '@/core/dailyRecommendation'
import { recordRecommendationExposures } from '@/core/dailyRecommendation/exposure'
import { setTempList } from '@/core/list'
import { playList } from '@/core/player/player'
import { LIST_IDS } from '@/config/constant'
import commonState from '@/store/common/state'
import { useTheme } from '@/store/theme/hook'
import { useI18n } from '@/lang'
import settingState from '@/store/setting/state'
import { normalizeRecommendationPlatforms } from '@/core/dailyRecommendation/settings'
import type { DailyScene } from '@/core/dailyRecommendation/tags'
import { createStyle } from '@/utils/tools'

const scenes: DailyScene[] = ['all', 'calm', 'focus', 'workout', 'night', 'commute']
const today = () => {
  const date = new Date()
  return `${date.getFullYear()}-${date.getMonth() + 1}-${date.getDate()}`
}
const platformKey = () => normalizeRecommendationPlatforms(settingState.setting['recommendation.platforms']).join(',')
type Phase = 'idle' | 'loading' | 'refreshing' | 'ready' | 'error'
interface ShownBatch { generation: number, date: string, list: LX.Music.MusicInfoOnline[], personalized: boolean }

export default () => {
  const t = useI18n()
  const theme = useTheme()
  const listRef = useRef<OnlineListType>(null)
  const [scene, setScene] = useState<DailyScene>('all')
  const [phase, setPhase] = useState<Phase>('idle')
  const [shown, setShown] = useState<ShownBatch | null>(null)
  const shownRef = useRef<ShownBatch | null>(null)
  const visibleSongs = useRef<LX.Music.MusicInfoOnline[]>([])
  const exposed = useRef(new Set<string>())
  const frames = useRef(new Set<number>())
  const state = useRef({
    mounted: false,
    active: false,
    generation: 0,
    scene: 'all' as DailyScene,
    platformKey: '',
    list: [] as LX.Music.MusicInfoOnline[],
    date: '',
    pending: false,
    failed: false,
  }).current

  const scheduleFrame = (callback: () => void) => {
    const frame = requestAnimationFrame(() => { frames.current.delete(frame); callback() })
    frames.current.add(frame)
  }
  const cancelFrames = () => {
    for (const frame of frames.current) cancelAnimationFrame(frame)
    frames.current.clear()
  }
  const clearShown = () => { shownRef.current = null; setShown(null) }
  const validBatch = (batch: ShownBatch) => state.mounted && state.active && !state.pending && !state.failed && state.generation === batch.generation && batch.date === today() && state.platformKey === platformKey() && commonState.navActiveId === 'nav_daily_rec'

  const recordVisible = (songs: LX.Music.MusicInfoOnline[]) => {
    visibleSongs.current = songs
    const batch = shownRef.current
    if (!batch || !validBatch(batch)) return
    const fresh = songs.filter(song => state.list.includes(song) && !exposed.current.has(song.id))
    if (!fresh.length) return
    const exposureSet = exposed.current
    scheduleFrame(() => {
      if (!validBatch(batch)) return
      const unrecorded = fresh.filter(song => visibleSongs.current.includes(song) && !exposureSet.has(song.id))
      if (!unrecorded.length) return
      for (const song of unrecorded) exposureSet.add(song.id)
      void recordRecommendationExposures(unrecorded).catch(() => {
        for (const song of unrecorded) exposureSet.delete(song.id)
      })
    })
  }

  const load = async(force = false) => {
    if (!state.mounted || !state.active || commonState.navActiveId !== 'nav_daily_rec') return
    cancelFrames()
    const generation = ++state.generation
    const selected = state.scene
    const platforms = normalizeRecommendationPlatforms(settingState.setting['recommendation.platforms'])
    const key = platforms.join(',')
    const date = today()
    const isCurrent = () => state.mounted && state.active && commonState.navActiveId === 'nav_daily_rec' && generation === state.generation && selected === state.scene && date === today() && key === platformKey()
    const replaceExpiredDate = () => {
      if (state.mounted && state.active && generation === state.generation && date !== today()) void load()
    }
    state.platformKey = key
    state.date = date
    state.pending = true
    state.failed = false
    clearShown()
    setPhase(force ? 'refreshing' : 'idle')
    visibleSongs.current = []
    exposed.current = new Set()
    // Keep the previous rows behind the refresh mask. Only quality-ready results
    // replace them, and pending batches cannot play or record exposure.
    if (!force) {
      state.list = []
      listRef.current?.setList([], false, platforms.length > 1)
    }
    // The full-list mask owns loading; hide the list's end-of-list footer.
    listRef.current?.setStatus('idle')
    const commit = (result: DailyRecommendationResult) => {
      if (!isCurrent()) { replaceExpiredDate(); return }
      state.list = result.list
      state.pending = false
      state.failed = false
      visibleSongs.current = []
      const batch = { generation, date, list: result.list, personalized: result.personalized }
      shownRef.current = batch
      setShown(batch)
      setPhase('ready')
      listRef.current?.setList(result.list, false, platforms.length > 1)
      listRef.current?.setStatus('end')
    }
    try {
      const result = await getDailyRecommendations('all', force, isCurrent, {
        platforms,
        scene: selected,
        onCacheResolved: hit => { if (isCurrent() && !force) setPhase(hit ? 'idle' : 'loading') },
      })
      if (!isCurrent()) { replaceExpiredDate(); return }
      commit(result)
    } catch {
      if (!isCurrent()) { replaceExpiredDate(); return }
      state.pending = false
      state.failed = true
      setPhase('error')
      listRef.current?.setStatus('end')
    }
  }

  useEffect(() => {
    if (!shown) return
    scheduleFrame(() => { recordVisible(visibleSongs.current) })
  // The current batch ref is committed before list viewability can report rows.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [shown])

  useEffect(() => {
    state.mounted = true
    const handleNav = (id: string) => {
      const active = id === 'nav_daily_rec'
      if (state.active === active) return
      state.active = active
      if (!active) {
        ++state.generation
        cancelFrames()
        setPhase('idle')
        setShown(null)
        return
      }
      if (!state.date || state.pending || state.failed || state.date !== today() || state.platformKey !== platformKey() || !shownRef.current) void load()
      else {
        const batch = { ...shownRef.current, generation: state.generation }
        shownRef.current = batch
        setShown(batch)
        setPhase('ready')
      }
    }
    const handleConfig = (keys: Array<keyof LX.AppSetting>) => {
      if (!keys.includes('recommendation.platforms')) return
      state.date = ''
      ++state.generation
      cancelFrames()
      if (state.active) void load()
    }
    const checkDate = () => {
      if (state.mounted && state.active && state.date && state.date !== today()) void load()
    }
    const dateTimer = setInterval(checkDate, 30000)
    const appSubscription = AppState.addEventListener('change', value => { if (value === 'active') checkDate() })
    global.state_event.on('configUpdated', handleConfig)
    global.state_event.on('navActiveIdUpdated', handleNav)
    handleNav(commonState.navActiveId)
    return () => {
      state.mounted = false
      state.active = false
      ++state.generation
      shownRef.current = null
      cancelFrames()
      clearInterval(dateTimer)
      appSubscription.remove()
      global.state_event.off('navActiveIdUpdated', handleNav)
      global.state_event.off('configUpdated', handleConfig)
    }
  // All asynchronous work reads the stable state ref, including the selected scene.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  const selectScene = (selected: DailyScene) => {
    if (selected === state.scene) return
    state.scene = selected
    state.date = ''
    ++state.generation
    setScene(selected)
    void load()
  }
  const handlePlayList = async(index: number) => {
    const batch = shownRef.current
    if (!batch || !validBatch(batch) || !state.list[index]) return
    try {
      await setTempList(`daily_rec__${state.scene}__${state.platformKey}`, [...state.list])
      if (validBatch(batch)) void playList(LIST_IDS.TEMP, index)
    } catch {
      if (validBatch(batch)) listRef.current?.setStatus('error')
    }
  }

  const loading = phase === 'loading' || phase === 'refreshing'

  return (
    <View style={styles.container}>
      <View style={styles.header} testID='daily-rec-header'>
        <View style={styles.titleRow}>
          <Icon name='thumbs-up' size={25} color={theme['c-primary']} />
          <View style={styles.titleContent}>
            <Text size={23}>{t('nav_daily_rec')}</Text>
            <Text size={11} color={theme['c-font-label']}>{new Date().toLocaleDateString()}</Text>
          </View>
          <Button testID='daily-rec-play-all' accessibilityRole='button' accessibilityLabel={t('play_all')} disabled={!shown?.list.length} onPress={() => { void handlePlayList(0) }} style={styles.action}>
            <Icon name='play' size={15} color={theme['c-primary']} />
            <Text size={12} style={styles.actionText}>{t('play_all')}</Text>
          </Button>
          <Button testID='daily-rec-refresh' accessibilityRole='button' accessibilityLabel={t('daily_rec_refresh')} onPress={() => { void load(true) }} style={styles.action}>
            <Icon name='available_updates' size={16} color={theme['c-primary']} />
            <Text size={12} style={styles.actionText}>{t('daily_rec_refresh')}</Text>
          </Button>
        </View>
        <View style={styles.sources}>
          {scenes.map(id => (
            <Button key={id} testID={`daily-rec-scene-${id}`} accessibilityRole='button' accessibilityState={{ selected: scene === id }} onPress={() => { selectScene(id) }} style={[styles.source, { borderColor: scene === id ? theme['c-primary'] : theme['c-button-background'], backgroundColor: theme['c-button-background'] }]}>
              <Text size={12} color={scene === id ? theme['c-primary'] : theme['c-font-label']}>{t(`daily_scene_${id}`)}</Text>
            </Button>
          ))}
        </View>
        {phase === 'error' ? (
          <View testID='daily-rec-error' style={styles.error} accessibilityLiveRegion='polite'>
            <Text size={12} color={theme['c-font-label']}>{t('daily_rec_failed')}</Text>
            <Button testID='daily-rec-retry' onPress={() => { void load(true) }} accessibilityRole='button' accessibilityLabel={t('daily_rec_retry')} style={styles.action}><Text size={12}>{t('daily_rec_retry')}</Text></Button>
          </View>
        ) : null}
        {shown ? <Text testID='daily-rec-personalization' numberOfLines={1} size={11} color={theme['c-font-label']} style={styles.description}>{t(shown.personalized ? 'daily_rec_personalized' : 'daily_rec_popular_fallback')}</Text> : null}
        {shown && !shown.list.length ? <Text style={styles.empty} color={theme['c-font-label']}>{t('daily_rec_empty')}</Text> : null}
      </View>
      <View testID='daily-rec-list-area' style={styles.listArea}>
        <View testID='daily-rec-list-content' style={styles.listContent} pointerEvents={loading ? 'none' : 'auto'} accessibilityElementsHidden={loading} importantForAccessibility={loading ? 'no-hide-descendants' : 'auto'}>
          <OnlineList ref={listRef} onRefresh={() => { void load(true) }} onLoadMore={() => { if (state.failed) void load(true) }} onPlayList={index => { void handlePlayList(index) }} onVisibleSongs={recordVisible} rowType='full' checkHomePagerIdle />
        </View>
        {loading ? (
          <View testID='daily-rec-progress' style={[styles.progress, { backgroundColor: theme['c-main-background'] }]} pointerEvents='auto' accessibilityRole='progressbar' accessibilityState={{ busy: true }} accessibilityLabel={t(phase === 'refreshing' ? 'daily_rec_regenerating' : 'daily_rec_generating')} accessibilityLiveRegion='polite'>
            <ActivityIndicator testID='daily-rec-spinner' color={theme['c-primary']} size='large' />
            <Text testID='daily-rec-progress-label' size={11} color={theme['c-font-label']} style={styles.progressText}>{t(phase === 'refreshing' ? 'daily_rec_regenerating' : 'daily_rec_generating')}</Text>
          </View>
        ) : null}
      </View>
    </View>
  )
}

const styles = createStyle({
  container: { flex: 1, width: '100%' },
  header: { paddingHorizontal: 12, paddingTop: 10, paddingBottom: 8 },
  titleRow: { flexDirection: 'row', alignItems: 'center' },
  titleContent: { flex: 1, marginLeft: 8 },
  action: { minHeight: 36, paddingHorizontal: 7, marginLeft: 3, borderRadius: 5, flexDirection: 'row', alignItems: 'center', justifyContent: 'center' },
  actionText: { marginLeft: 4 },
  description: { marginTop: 2 },
  sources: { flexDirection: 'row', flexWrap: 'wrap', marginTop: 8 },
  source: { minHeight: 30, paddingHorizontal: 10, marginRight: 5, marginBottom: 4, borderRadius: 16, borderWidth: 1, alignItems: 'center', justifyContent: 'center' },
  empty: { paddingVertical: 12, textAlign: 'center' },
  listArea: { flex: 1, position: 'relative', overflow: 'hidden' },
  listContent: { flex: 1 },
  progress: { position: 'absolute', top: 0, right: 0, bottom: 0, left: 0, zIndex: 10, alignItems: 'center', justifyContent: 'center' },
  progressText: { marginTop: 10 },
  error: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
})
