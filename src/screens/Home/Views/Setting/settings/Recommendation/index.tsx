import { memo } from 'react'
import { StyleSheet, View } from 'react-native'

import Section from '../../components/Section'
import SubTitle from '../../components/SubTitle'
import CheckBox from '@/components/common/CheckBox'
import Text from '@/components/common/Text'
import { RECOMMENDATION_PLATFORMS, normalizeRecommendationPlatforms, toggleRecommendationPlatform } from '@/core/dailyRecommendation/settings'
import { updateSetting } from '@/core/common'
import { useSettingValue } from '@/store/setting/hook'
import settingState from '@/store/setting/state'
import { useTheme } from '@/store/theme/hook'
import { useI18n } from '@/lang'

export default memo(() => {
  const t = useI18n()
  const theme = useTheme()
  const value = useSettingValue('recommendation.platforms')
  const platforms = normalizeRecommendationPlatforms(value)

  return (
    <Section title={t('setting_recommendation')}>
      <SubTitle title={t('setting_recommendation_platforms')}>
        <View style={styles.list}>
          {RECOMMENDATION_PLATFORMS.map(id => (
            <CheckBox
              key={id}
              marginRight={8}
              marginBottom={8}
              check={platforms.includes(id)}
              need={platforms.length === 1 && platforms.includes(id)}
              label={t(`source_real_${id}`)}
              onChange={() => {
                const latestValue = settingState.setting['recommendation.platforms']
                const next = toggleRecommendationPlatform(latestValue, id).join(',')
                if (next !== latestValue) updateSetting({ 'recommendation.platforms': next })
              }}
            />
          ))}
        </View>
        <Text size={12} color={theme['c-font-label']} style={styles.tip}>
          {t('setting_recommendation_platforms_tip')}
        </Text>
      </SubTitle>
    </Section>
  )
})

const styles = StyleSheet.create({
  list: {
    flexDirection: 'row',
    flexWrap: 'wrap',
  },
  tip: {
    marginTop: 2,
    marginBottom: 8,
  },
})
