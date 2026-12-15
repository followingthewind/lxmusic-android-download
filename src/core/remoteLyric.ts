import playerState from '@/store/player/state'
import settingState from '@/store/setting/state'
import { setLastLyric } from '@/core/player/playInfo'
import { updateNowPlayingTitles } from '@/plugins/player/utils'
import { getCarWithMetadata, getRemoteLyricSnapshot, setRemoteLyricSnapshot } from '@/plugins/player/carWith'

/** Publish a single coherent snapshot, including explicit clears on stop or disable. */
export const publishRemoteLyric = async(line?: string, lyric?: string) => {
  const setting = settingState.setting
  const music = playerState.musicInfo
  if (!music.id) return
  if (lyric !== undefined) setRemoteLyricSnapshot(music.id, lyric)
  const remoteEnabled = setting['player.isShowBluetoothLyric'] || setting['player.isShowCarWithLyric']
  const currentLine = remoteEnabled && line ? line : undefined
  setLastLyric(currentLine)
  const titleLyric = setting['player.isShowBluetoothLyric'] && !setting['player.isShowCarWithLyric'] && currentLine != null
  try {
    await updateNowPlayingTitles({
      musicId: music.id ?? '',
      title: titleLyric ? currentLine : music.name,
      artist: titleLyric ? `${music.name}${music.singer ? ` - ${music.singer}` : ''}` : music.singer ?? '',
      album: music.album ?? '',
      lyric: setting['player.isShowBluetoothFullLyric'] ? getRemoteLyricSnapshot(music.id) : '',
      ...getCarWithMetadata(music.id, currentLine ?? '', lyric),
    })
  } catch (error) {
    console.log('remote lyric metadata update failed', error)
  }
}
