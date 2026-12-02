/**
 * 音质核心工具（零依赖纯函数）
 * 供播放降级、下载策略、UI 音质集合共用，便于离线验证。
 */

// 音质从高到低
export const QUALITY_RANK = [
  'master', 'atmos_plus', 'atmos', 'hires', 'flac24bit', 'flac', '320k', '192k', '128k',
]

/** 该歌曲实际可用（available 已在调用侧按插件支持过滤）的音质，按高→低排序 */
export const filterAvailable = (types, supported) => {
  if (!types) return []
  return QUALITY_RANK.filter(q => types[q] && (!supported || supported.includes(q)))
}

/** 播放降级：从目标音质往低找第一个可用音质 */
export const pickPlayQuality = (wanted, available) => {
  if (!available.length) return '128k'
  const wantedRank = QUALITY_RANK.indexOf(wanted)
  const start = wantedRank < 0 ? 0 : wantedRank
  for (let i = start; i < QUALITY_RANK.length; i++) {
    if (available.includes(QUALITY_RANK[i])) return QUALITY_RANK[i]
  }
  return available[available.length - 1]
}

/**
 * 批量下载选音质
 * higher: 比目标更高一级的可用音质（无则最高）
 * lower:  比目标更低一级的可用音质（无则最低）
 * highest: 该歌曲最高可用音质
 */
export const pickBatchQuality = (wanted, available, strategy) => {
  if (!available.length) return wanted
  if (available.includes(wanted)) return wanted
  const rank = QUALITY_RANK.indexOf(wanted)
  if (strategy === 'highest') return available[0]
  if (strategy === 'higher') {
    // 更高一级 = 比目标高的音质里最接近的那个（rank 最大但 < 目标）
    const higher = available
      .filter(q => QUALITY_RANK.indexOf(q) < rank)
      .sort((x, y) => QUALITY_RANK.indexOf(y) - QUALITY_RANK.indexOf(x))
    return higher.length ? higher[0] : available[0]
  }
  // 更低一级 = 比目标低的音质里最接近的那个（rank 最小但 > 目标）
  const lower = available
    .filter(q => QUALITY_RANK.indexOf(q) > rank)
    .sort((x, y) => QUALITY_RANK.indexOf(x) - QUALITY_RANK.indexOf(y))
  return lower.length ? lower[0] : available[available.length - 1]
}

/** 别名兼容：插件不支持高音质时降级到旧档 */
export const resolveAlias = (type, supported) => {
  if (!supported) return type
  if (type === 'hires' && !supported.includes('hires') && supported.includes('flac24bit')) return 'flac24bit'
  if (type === 'atmos' && !supported.includes('atmos')) return 'flac'
  if ((type === 'master' || type === 'atmos_plus') && !supported.includes(type)) return 'flac'
  return type
}
