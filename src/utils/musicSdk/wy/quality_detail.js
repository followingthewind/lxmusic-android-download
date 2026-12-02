import { httpFetch } from '../../request'
import { sizeFormate } from '../../index'
import { headers, timeout } from '../options'

/**
 * 探测网易云歌曲的高音质信息（hires / master / atmos）
 * 接口: https://music.163.com/api/song/music/detail/get?songId=xxx
 * 字段映射: l/m→128k, h→320k, sq→flac, hr→hires, jm→master, je→atmos
 */
export const getMusicQualityInfo = (id) => {
  const requestObj = httpFetch(`https://music.163.com/api/song/music/detail/get?songId=${id}`, {
    method: 'get',
    timeout,
    headers,
  })

  const types = []
  const _types = {}

  requestObj.promise = requestObj.promise.then(({ statusCode, body }) => {
    if (statusCode != 200 || body?.code != 200) return Promise.reject(new Error('获取音质信息失败'))
    const data = body.data || {}

    const add = (field, type) => {
      if (data[field] != null && Number(data[field].size) > 0) {
        const size = sizeFormate(data[field].size)
        types.push({ type, size })
        _types[type] = { size }
      }
    }

    if (data.l?.size != null || data.m?.size != null) add(data.l?.size != null ? 'l' : 'm', '128k')
    add('h', '320k')
    add('sq', 'flac')
    add('hr', 'hires')
    add('jm', 'master')
    add('je', 'atmos')

    return { types: [...types], _types: { ..._types } }
  })

  return { requestObj, types, _types }
}

export const getBatchMusicQualityInfo = async (idList) => {
  const ids = idList.filter((id) => id != null)
  const results = await Promise.all(
    ids.map((id) => getMusicQualityInfo(id).requestObj.promise.catch(() => undefined))
  )
  const map = {}
  ids.forEach((id, index) => {
    // 缺项代表请求失败，不能当成“没有高音质”的成功结果缓存。
    if (results[index]) map[id] = results[index]
  })
  return map
}
