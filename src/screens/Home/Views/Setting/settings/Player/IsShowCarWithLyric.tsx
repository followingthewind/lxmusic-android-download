import { memo } from 'react'
import { View } from 'react-native'
import { updateSetting } from '@/core/common'
import { useI18n } from '@/lang'
import { useSettingValue } from '@/store/setting/hook'
import { createStyle } from '@/utils/tools'
import Text from '@/components/common/Text'
import CheckBoxItem from '../../components/CheckBoxItem'

export default memo(() => {
  const t = useI18n()
  const enabled = useSettingValue('player.isShowCarWithLyric')
  return (
    <View style={styles.content}>
      <CheckBoxItem check={enabled} onChange={value => { updateSetting({ 'player.isShowCarWithLyric': value }) }} label={t('setting_play_show_carwith_lyric')} />
      <Text style={styles.tip} size={12}>{t('setting_play_show_carwith_lyric_tip')}</Text>
    </View>
  )
})

const styles = createStyle({
  content: { marginTop: 5 },
  tip: { marginTop: 4, paddingLeft: 25, paddingRight: 15, opacity: 0.6 },
})
