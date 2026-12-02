import { httpFetch } from '../../request'
import { sizeFormate } from '../../index'

/**
 * 批量探测 QQ 音乐歌曲的高音质信息
 * 接口: music.trackInfo.UniformRuleCtrl.CgiGetTrackInfo
 * 字段: size_128mp3/size_320mp3/size_flac/size_hires/size_new[0..2]
 */
export const getBatchMusicQualityInfo = (songList) => {
  const songIds = songList.map((item) => item.id).filter((id) => id != null)

  const requestObj = httpFetch('https://u.y.qq.com/cgi-bin/musicu.fcg', {
    method: 'post',
    headers: {
      'User-Agent': 'Mozilla/5.0 (compatible; MSIE 9.0; Windows NT 6.1; WOW64; Trident/5.0)',
    },
    body: {
      comm: { ct: '19', cv: '1859', uin: '0' },
      req: {
        module: 'music.trackInfo.UniformRuleCtrl',
        method: 'CgiGetTrackInfo',
        param: {
          types: Array(songIds.length).fill(1),
          ids: songIds,
          ctx: 0,
        },
      },
    },
  })

  const qualityInfoMap = {}

  requestObj.promise = requestObj.promise.then(({ statusCode, body }) => {
    if (statusCode != 200 || body.code != 0) return Promise.reject(new Error('获取音质信息失败'))
    const tracks = body.req?.data?.tracks || []

    tracks.forEach((track) => {
      const file = track.file || {}
      const types = []
      const _types = {}
      const add = (size, type) => {
        if (size != null && size !== 0) {
          const s = sizeFormate(size)
          types.push({ type, size: s })
          _types[type] = { size: s }
        }
      }

      add(file.size_128mp3, '128k')
      add(file.size_320mp3, '320k')
      add(file.size_flac, 'flac')
      add(file.size_hires, 'hires')
      add(file.size_new?.[1], 'atmos')
      add(file.size_new?.[2], 'atmos_plus')
      add(file.size_new?.[0], 'master')

      qualityInfoMap[track.id] = { types, _types }
    })

    return qualityInfoMap
  })

  return requestObj
}
