import playerState from '@/store/player/state'
import settingState from '@/store/setting/state'

let lyricSnapshot: { playInfo: typeof playerState.playMusicInfo, musicId: string, lyric: string } | undefined

export const setRemoteLyricSnapshot = (musicId: string, lyric: string) => {
  lyricSnapshot = { playInfo: playerState.playMusicInfo, musicId, lyric }
}

/** Keep explicit stop/no-lyric clears until lyrics are loaded for this play session. */
export const getRemoteLyricSnapshot = (musicId: string | null) => {
  if (!musicId || musicId !== playerState.musicInfo.id) return ''
  return lyricSnapshot?.playInfo === playerState.playMusicInfo && lyricSnapshot.musicId === musicId
    ? lyricSnapshot.lyric
    : playerState.musicInfo.lrc ?? ''
}

/** CarWith has its own metadata fields; the Bluetooth full-LRC switch is independent. */
export const getCarWithMetadata = (musicId: string | null, line = playerState.lastLyric ?? '', lyric?: string) => {
  const current = !!musicId && musicId === playerState.musicInfo.id
  const whole = current && settingState.setting['player.isShowCarWithLyric']
    ? lyric ?? getRemoteLyricSnapshot(musicId)
    : ''
  return {
    carWithLyric: whole,
    carWithLyricLine: whole.trim() ? line : '',
  }
}
