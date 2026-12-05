/* eslint-disable @typescript-eslint/no-misused-promises */
import TrackPlayer, { State as TPState, Event as TPEvent } from 'react-native-track-player'
// import { store } from '@/store'
// import { action as playerAction, STATUS } from '@/store/modules/player'
import { isTempId, isEmpty } from './utils'
// import { play as lrcPlay, pause as lrcPause } from '@/core/lyric'
import { exitApp } from '@/core/common'
import { getCurrentTrackId } from './playList'
import BackgroundTimer from 'react-native-background-timer'
import playerState from '@/store/player/state'
import { sampleListening, resetListeningBaseline, finishListening, flushListening, getListeningEpoch } from '@/core/dailyRecommendation/history'
import { pause, play, playNext, playPrev } from '@/core/player/player'

let isInitialized = false

// let retryTrack: LX.Player.Track | null = null
// let retryGetUrlId: string | null = null
// let retryGetUrlNum = 0
// let errorTime = 0
// let prevDuration = 0
// let isPlaying = false

// 销毁播放器并退出
const handleExitApp = async(reason: string) => {
  global.lx.isPlayedStop = false
  exitApp(reason)
}


const registerPlaybackService = async() => {
  if (isInitialized) return

  console.log('reg services...')
  // 独立后台采样，不依赖播放详情页可见性或亮屏状态。
  let timer: number | null = null
  // Native calls cannot be canceled. Keep one recovery slot, with two batches maximum.
  const sampleTimeout = 5000
  const maxPendingSamples = 2
  let pendingSamples = 0
  let sampling: { startedAt: number, state?: TPState } | null = null
  let playbackRevision = 0
  let generation = 0
  let playing = false
  const suspend = (finish = false) => {
    playing = false
    generation++
    sampling = null
    if (timer != null) BackgroundTimer.clearInterval(timer)
    timer = null
    resetListeningBaseline()
    if (finish) finishListening(false)
    void flushListening()
  }
  const sample = () => {
    if (!playing) return
    if (sampling) {
      if (Date.now() - sampling.startedAt < sampleTimeout) return
      sampling = null
      resetListeningBaseline()
    }
    if (pendingSamples >= maxPendingSamples) return
    const info = playerState.playMusicInfo.musicInfo
    if (!info || global.lx.gettingUrlId) { resetListeningBaseline(); return }
    const currentGeneration = generation
    const epoch = getListeningEpoch()
    const revision = playbackRevision
    const request: { startedAt: number, state?: TPState } = { startedAt: Date.now() }
    sampling = request
    pendingSamples++
    let remaining = 4
    // Retain the reservation until every native sibling settles, even after a rejection.
    const query = async<T>(read: () => Promise<T>): Promise<T> => {
      let result: Promise<T>
      try { result = Promise.resolve(read()) } catch (error) { result = Promise.reject(error) }
      return result.finally(() => { if (--remaining === 0) pendingSamples-- })
    }
    const isCurrent = () => sampling === request && playing && currentGeneration === generation && epoch === getListeningEpoch()
    void Promise.all([query(async() => {
      const state = await TrackPlayer.getState()
      request.state = state
      return state
    }), query(async() => TrackPlayer.getPosition()), query(async() => TrackPlayer.getDuration()), query(getCurrentTrackId)])
      .then(([state, position, duration, track]) => {
        if (!isCurrent()) return
        if (Date.now() - request.startedAt >= sampleTimeout) { resetListeningBaseline(); return }
        if (state !== TPState.Playing) {
          // A newer Playing event outranks a stale native state read.
          if (revision === playbackRevision) suspend()
          return
        }
        if (playerState.playMusicInfo.musicInfo !== info || global.lx.gettingUrlId || typeof track !== 'string' || track.split('__//')[0] !== info.id || /\/\/default$/.test(track)) {
          resetListeningBaseline()
          return
        }
        const song = 'progress' in info ? info.metadata.musicInfo : info
        sampleListening(song, position, duration, true, Date.now(), epoch)
      }).catch(() => {
        if (isCurrent()) resetListeningBaseline()
      }).finally(() => { if (sampling === request) sampling = null })
  }
  const resume = () => {
    if (playing) return
    playing = true
    generation++
    resetListeningBaseline()
    timer = BackgroundTimer.setInterval(sample, 1000)
    sample()
  }
  global.app_event.on('play', resume)
  global.app_event.on('setProgress', resetListeningBaseline)
  global.app_event.on('pause', () => { suspend() })
  global.app_event.on('error', () => { suspend() })
  global.app_event.on('stop', () => { suspend(true) })
  global.app_event.on('playerEnded', () => { suspend(true) })
  global.app_event.on('musicToggled', () => { suspend(true) })
  // TrackPlayer 2.1.2 has no progress event; bootstrap an already playing service.
  const initialGeneration = generation
  void TrackPlayer.getState().then(state => {
    if (initialGeneration === generation && state === TPState.Playing) resume()
  }).catch(() => {})
  TrackPlayer.addEventListener(TPEvent.RemotePlay, () => {
    // console.log('remote-play')
    play()
  })

  TrackPlayer.addEventListener(TPEvent.RemotePause, () => {
    // console.log('remote-pause')
    void pause()
  })

  TrackPlayer.addEventListener(TPEvent.RemoteNext, () => {
    // console.log('remote-next')
    void playNext()
  })

  TrackPlayer.addEventListener(TPEvent.RemotePrevious, () => {
    // console.log('remote-previous')
    void playPrev()
  })

  TrackPlayer.addEventListener(TPEvent.RemoteStop, () => {
    // console.log('remote-stop')
    void handleExitApp('Remote Stop')
  })

  // TrackPlayer.addEventListener(TPEvent.RemoteDuck, async({ permanent, paused, ducking }) => {
  //   console.log('remote-duck')
  //   if (paused) {
  //     store.dispatch(playerAction.setStatus({ status: STATUS.pause, text: '已暂停' }))
  //     lrcPause()
  //   } else {
  //     store.dispatch(playerAction.setStatus({ status: STATUS.playing, text: '播放中...' }))
  //     TrackPlayer.getPosition().then(position => {
  //       lrcPlay(position * 1000)
  //     })
  //   }
  // })

  TrackPlayer.addEventListener(TPEvent.PlaybackError, async(err: any) => {
    console.log('playback-error', err)
    global.app_event.error()
    global.app_event.playerError()
  })

  TrackPlayer.addEventListener(TPEvent.RemoteSeek, async({ position }) => {
    global.app_event.setProgress(position as number)
  })

  TrackPlayer.addEventListener(TPEvent.PlaybackState, async info => {
    playbackRevision++
    if (info.state !== TPState.Playing) suspend()
    else if (sampling?.state != null && sampling.state !== TPState.Playing) {
      // Replace a known stale Paused batch, but preserve finite Playing reads.
      generation++
      sampling = null
    }
    if (global.lx.gettingUrlId || isTempId()) return
    if (info.state === TPState.Playing) { resume(); sample() }
    // let currentIsPlaying = false

    switch (info.state) {
      case TPState.None:
        // console.log('state', 'State.NONE')
        break
      case TPState.Ready:
      case TPState.Stopped:
      case TPState.Paused:
        global.app_event.playerPause()
        global.app_event.pause()
        break
      case TPState.Playing:
        global.app_event.playerPlaying()
        global.app_event.play()
        break
      case TPState.Buffering:
        global.app_event.pause()
        global.app_event.playerWaiting()
        break
      case TPState.Connecting:
        global.app_event.playerLoadstart()
        break
      default:
        // console.log('playback-state', info)
        break
    }
    if (global.lx.isPlayedStop) return handleExitApp('Timeout Exit')

    // console.log('currentIsPlaying', currentIsPlaying, global.lx.playInfo.isPlaying)
    // void updateMetaData(global.lx.store_playMusicInfo.musicInfo, currentIsPlaying)
  })
  TrackPlayer.addEventListener(TPEvent.PlaybackTrackChanged, async info => {
    // console.log('PlaybackTrackChanged====>', info)
    global.lx.playerTrackId = await getCurrentTrackId()
    if (info.track == null) return
    if (global.lx.isPlayedStop) return handleExitApp('Timeout Exit')

    // console.log('global.lx.playerTrackId====>', global.lx.playerTrackId)
    if (isEmpty()) {
      // console.log('====TEMP PAUSE====')
      await TrackPlayer.pause()
      global.app_event.playerPause()
      global.app_event.pause()
      global.app_event.playerEnded()
      global.app_event.playerEmptied()
      // if (retryTrack) {
      //   if (retryTrack.musicId == retryGetUrlId) {
      //     if (++retryGetUrlNum > 1) {
      //       store.dispatch(playerAction.playNext(true))
      //       retryGetUrlId = null
      //       retryTrack = null
      //       return
      //     }
      //   } else {
      //     retryGetUrlId = retryTrack.musicId
      //     retryGetUrlNum = 0
      //   }
      //   store.dispatch(playerAction.refreshMusicUrl(global.lx.playInfo.currentPlayMusicInfo, errorTime))
      // } else {
      //   store.dispatch(playerAction.playNext(true))
      // }
    }
  //   // if (!info.nextTrack) return
  //   // if (info.track) {
  //   //   const track = info.track.substring(0, info.track.lastIndexOf('__//'))
  //   //   const nextTrack = info.track.substring(0, info.nextTrack.lastIndexOf('__//'))
  //   //   console.log(nextTrack, track)
  //   //   if (nextTrack == track) return
  //   // }
  //   // const track = await TrackPlayer.getTrack(info.nextTrack)
  //   // if (!track) return
  //   // let newTrack
  //   // if (track.url == defaultUrl) {
  //   //   TrackPlayer.pause().then(async() => {
  //   //     isRefreshUrl = true
  //   //     retryGetUrlId = track.id
  //   //     retryGetUrlNum = 0
  //   //     try {
  //   //       newTrack = await updateTrackUrl(track)
  //   //       console.log('++++newTrack++++', newTrack)
  //   //     } catch (error) {
  //   //       console.log('error', error)
  //   //       if (error.message != '跳过播放') TrackPlayer.skipToNext()
  //   //       isRefreshUrl = false
  //   //       retryGetUrlId = null
  //   //       return
  //   //     }
  //   //     retryGetUrlId = null
  //   //     isRefreshUrl = false
  //   //     console.log(await TrackPlayer.getQueue(), null, 2)
  //   //     await TrackPlayer.play()
  //   //   })
  //   // }
  //   // store.dispatch(playerAction.playNext())
  })
  // TrackPlayer.addEventListener('playback-queue-ended', async info => {
  //   // console.log('playback-queue-ended', info)
  //   store.dispatch(playerAction.playNext())
  //   // if (!info.nextTrack) return
  //   // const track = await TrackPlayer.getTrack(info.nextTrack)
  //   // if (!track) return
  //   // // if (track.url == defaultUrl) {
  //   // //   TrackPlayer.pause()
  //   // //   getMusicUrl(track.original).then(url => {
  //   // //     TrackPlayer.updateMetadataForTrack(info.nextTrack, {
  //   // //       url,
  //   // //     })
  //   // //     TrackPlayer.play()
  //   // //   })
  //   // // }
  //   // if (!track.artwork) {
  //   //   getMusicPic(track.original).then(url => {
  //   //     console.log(url)
  //   //     TrackPlayer.updateMetadataForTrack(info.nextTrack, {
  //   //       artwork: url,
  //   //     })
  //   //   })
  //   // }
  // })
  // TrackPlayer.addEventListener('playback-destroy', async() => {
  //   console.log('playback-destroy')
  //   store.dispatch(playerAction.destroy())
  // })
  isInitialized = true
}


export default () => {
  if (global.lx.playerStatus.isRegisteredService) return
  console.log('handle registerPlaybackService...')
  TrackPlayer.registerPlaybackService(() => registerPlaybackService)
  global.lx.playerStatus.isRegisteredService = true
}
