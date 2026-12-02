import { stringMd5 } from 'react-native-quick-md5'
import { decodeName } from '../index'
import { resolveAlias, QUALITY_RANK as QUALITY_ORDER } from '../../core/music/quality'

/**
 * 获取音乐音质
 * @param {*} info
 * @param {*} type
 */

// 从高到低排列的质量等级（用于降级策略、批量策略）
export const QUALITY_RANK = QUALITY_ORDER
export const QUALITYS = [...QUALITY_RANK]

/**
 * 音质别名兼容：插件若未声明 hires，则把 hires 请求降级为 flac24bit
 * 保证对只支持旧音质的音源插件向后兼容
 */
export const resolveQualityAlias = (source, type) => {
  return resolveAlias(type, global.lx.qualityList[source])
}

export const getMusicType = (info, type) => {
  const list = global.lx.qualityList[info.source]
  if (!list) return '128k'
  if (!list.includes(type)) type = list[list.length - 1]
  const rangeType = QUALITYS.slice(QUALITYS.indexOf(type))
  for (const type of rangeType) {
    if (info._types[type]) return type
  }
  return '128k'
}

export const toMD5 = str => stringMd5(str)


/**
 * 格式化歌手
 * @param singers 歌手数组
 * @param nameKey 歌手名键值
 * @param join 歌手分割字符
 */
export const formatSingerName = (singers, nameKey = 'name', join = '、') => {
  if (Array.isArray(singers)) {
    const singer = []
    singers.forEach(item => {
      let name = item[nameKey]
      if (!name) return
      singer.push(name)
    })
    return decodeName(singer.join(join))
  }
  return decodeName(String(singers ?? ''))
}
