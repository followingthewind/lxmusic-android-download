// import './app_setting'

declare namespace LX {
  type OnlineSource = 'kw' | 'kg' | 'tx' | 'wy' | 'mg'
  type Source = OnlineSource | 'local'
  // 原有音质 flac24bit/ape/wav 保留以兼容旧数据；hires/atmos/atmos_plus/master 为高音质扩展
  type Quality = '128k' | '192k' | '320k' | 'flac' | 'flac24bit' | 'hires' | 'atmos' | 'atmos_plus' | 'master' | 'ape' | 'wav'
  type QualityList = Partial<Record<LX.Source, LX.Quality[]>>
  /** 批量下载时目标歌曲缺少所选音质时的降级策略 */
  type BatchQualityFallback = 'higher' | 'lower' | 'highest'

  type ShareType = 'system' | 'clipboard'

  type UpdateStatus = 'downloaded' | 'downloading' | 'error' | 'checking' | 'idle'
  interface VersionInfo {
    version: string
    desc: string
  }
}
