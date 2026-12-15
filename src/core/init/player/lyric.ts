import { init as initLyricPlayer, toggleTranslation, toggleRoma, play, pause, stop, setLyric, setPlaybackRate } from '@/core/lyric'
import { updateSetting } from '@/core/common'
import { onDesktopLyricPositionChange, showDesktopLyric, onLyricLinePlay, showRemoteLyric } from '@/core/desktopLyric'
import playerState from '@/store/player/state'
import settingState from '@/store/setting/state'
import { publishRemoteLyric } from '@/core/remoteLyric'

export default async(setting: LX.AppSetting) => {
  await initLyricPlayer()
  await Promise.all([
    setPlaybackRate(setting['player.playbackRate']),
    toggleTranslation(setting['player.isShowLyricTranslation']),
    toggleRoma(setting['player.isShowLyricRoma']),
  ])

  if (setting['desktopLyric.enable']) {
    showDesktopLyric().catch(() => {
      updateSetting({ 'desktopLyric.enable': false })
    })
  }
  let settingsRevision = 0
  let remoteSetup = Promise.resolve()
  const remoteState: { enabled?: boolean } = {}
  const refreshRemoteLyrics = async() => {
    const revision = ++settingsRevision
    remoteSetup = remoteSetup.then(async() => {
      if (revision !== settingsRevision) return
      const current = settingState.setting
      try {
        const enabled = current['player.isShowBluetoothLyric'] || current['player.isShowCarWithLyric']
        // Metadata switches share one lyric clock; reload only when its enabled state changes.
        if (enabled !== remoteState.enabled) {
          await showRemoteLyric(enabled)
          remoteState.enabled = enabled
        }
        if (revision !== settingsRevision) return
        await publishRemoteLyric(playerState.lastLyric)
      } catch (error) {
        remoteState.enabled = undefined
        console.log('remote lyric setup failed', error)
        if (revision !== settingsRevision) return
        updateSetting({ 'player.isShowBluetoothLyric': false, 'player.isShowCarWithLyric': false })
      }
    })
    return remoteSetup
  }
  global.state_event.on('configUpdated', keys => {
    if (keys.some(key => ['player.isShowBluetoothLyric', 'player.isShowBluetoothFullLyric', 'player.isShowCarWithLyric'].includes(key))) {
      void refreshRemoteLyrics()
    }
  })
  if (setting['player.isShowBluetoothLyric'] || setting['player.isShowCarWithLyric']) await refreshRemoteLyrics()
  onDesktopLyricPositionChange(position => {
    updateSetting({
      'desktopLyric.position.x': position.x,
      'desktopLyric.position.y': position.y,
    })
  })
  onLyricLinePlay(({ text }) => {
    const current = settingState.setting
    if (!current['player.isShowBluetoothLyric'] && !current['player.isShowCarWithLyric']) return
    void publishRemoteLyric(text || undefined)
  })


  global.app_event.on('play', play)
  global.app_event.on('pause', pause)
  global.app_event.on('stop', stop)
  global.app_event.on('error', pause)
  global.app_event.on('musicToggled', stop)
  global.app_event.on('lyricUpdated', setLyric)
}
