import { httpFetch } from '../../request'
import { sizeFormate } from '../../index'
import { headers, timeout } from '../options'

/**
 * 批量探测酷狗歌曲的高音质信息（hires/master/atmos）
 * 接口: gateway.kugou.com get_res_privilege
 */
const QUALITY_MAP = {
  128: '128k',
  320: '320k',
  flac: 'flac',
  high: 'hires',
  viper_clear: 'master',
  viper_atmos: 'atmos',
}

export const getBatchMusicQualityInfo = (hashList) => {
  const resources = hashList.map((hash) => ({ id: 0, type: 'audio', hash }))

  const requestObj = httpFetch(
    `https://gateway.kugou.com/goodsmstore/v1/get_res_privilege?appid=1005&clientver=20049&clienttime=${Date.now()}&mid=NeZha`,
    {
      method: 'post',
      timeout,
      headers,
      body: {
        behavior: 'play',
        clientver: '20049',
        resource: resources,
        area_code: '1',
        quality: '128',
        qualities: ['128', '320', 'flac', 'high', 'dolby', 'viper_atmos', 'viper_tape', 'viper_clear'],
      },
    }
  )

  const qualityInfoMap = {}

  requestObj.promise = requestObj.promise.then(({ statusCode, body }) => {
    if (statusCode != 200 || body.error_code != 0) return Promise.reject(new Error('获取音质信息失败'))
    const data = body.data || []

    data.forEach((songData, index) => {
      const hash = hashList[index]
      const types = []
      const _types = {}
      if (!songData || !songData.relate_goods) return

      for (const q of songData.relate_goods) {
        const label = QUALITY_MAP[q.quality]
        if (label && q.info?.filesize) {
          const size = sizeFormate(q.info.filesize)
          types.push({ type: label, size, hash: q.hash })
          _types[label] = { size, hash: q.hash }
        }
      }
      qualityInfoMap[hash] = { types, _types }
    })

    return qualityInfoMap
  })

  return requestObj
}
