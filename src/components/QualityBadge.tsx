import Badge from '@/components/common/Badge'
import { useQualityTag } from '@/utils/hooks/useQualityTag'

/** 列表、列表内搜索与换源候选共用同一音质判定和更新订阅。 */
export default function QualityBadge({ musicInfo }: { musicInfo: LX.Music.MusicInfo }) {
  const info = useQualityTag(musicInfo)
  return info.type ? <Badge type={info.type}>{info.text}</Badge> : null
}
