import { memo, useCallback } from 'react'
import { FlatList, TouchableOpacity, View } from 'react-native'

import { useDownloadIds, useDownloadTask, useDownloadCount } from '@/store/download/hook'
import { useTheme } from '@/store/theme/hook'
import { useI18n } from '@/lang'
import Text from '@/components/common/Text'
import { Icon } from '@/components/common/Icon'
import { createStyle, confirmDialog } from '@/utils/tools'
import { clearCompleted, pause, remove, start } from '@/core/download'
import { sizeFormate } from '@/utils/common'

const ListItem = memo(({ id }: { id: string }) => {
  const item = useDownloadTask(id)
  const theme = useTheme()
  const t = useI18n()

  if (!item) return null

  const isRunning = item.status == 'run'
  const isCompleted = item.status == 'completed'

  // 嵌入失败时第一行文字用灰色（原因已拼进 statusText）
  const embedFailed = item.embedLyric == 'failed' || item.embedCover == 'failed'

  const handleToggle = () => {
    if (isCompleted) return
    if (isRunning) pause([item.id])
    else start([item.id])
  }

  const handleRemove = () => {
    void confirmDialog({
      message: t('download_remove_tip', { name: item.metadata.musicInfo.name }),
      confirmButtonText: t('list_remove_tip_button'),
    }).then((isRemove) => {
      if (!isRemove) return
      void remove([item.id], true)
    })
  }

  return (
    <View style={styles.item}>
      <View style={styles.itemMain}>
        <View style={styles.itemInfo}>
          <Text size={15} numberOfLines={1}>{item.metadata.musicInfo.name}</Text>
          <Text size={12} color={theme['c-font-label']} numberOfLines={1} style={styles.singer}>
            {item.metadata.musicInfo.singer} · {t(`download_quality_${item.metadata.quality}`)} · {item.metadata.ext}
          </Text>
          <View style={styles.statusRow}>
            <Text size={11} color={isCompleted && !embedFailed ? theme['c-primary'] : theme['c-font-label']} numberOfLines={1} style={styles.statusText}>
              {item.statusText}
              {item.total ? `  ${Math.floor(item.progress)}%` : ''}
              {item.total ? `  ${sizeFormate(item.downloaded)} / ${sizeFormate(item.total)}` : ''}
              {item.speed ? `  ${item.speed}` : ''}
            </Text>
          </View>
          <View style={{ ...styles.progressBar, backgroundColor: theme['c-primary-alpha-900'] }}>
            <View style={{ ...styles.progressInner, width: `${Math.max(0, Math.min(100, item.progress))}%`, backgroundColor: isCompleted ? theme['c-primary'] : theme['c-primary-alpha-300'] }} />
          </View>
        </View>
      </View>
      <View style={styles.actions}>
        {
          isCompleted
            ? <Icon name="checkbox-marked" size={18} color={theme['c-primary']} />
            : (
                <TouchableOpacity style={styles.actionBtn} onPress={handleToggle}>
                  <Icon name={isRunning ? 'pause' : 'play-outline'} size={18} color={theme['c-font-label']} />
                </TouchableOpacity>
              )
        }
        <TouchableOpacity style={styles.actionBtn} onPress={handleRemove}>
          <Icon name="close" size={16} color={theme['c-font-label']} />
        </TouchableOpacity>
      </View>
    </View>
  )
})

export default () => {
  const list = useDownloadIds()
  const { completed: completedCount } = useDownloadCount()
  const theme = useTheme()
  const t = useI18n()

  const renderItem = useCallback(({ item }: { item: string }) => <ListItem id={item} />, [])
  const keyExtractor = useCallback((id: string) => id, [])

  return (
    <View style={styles.container}>
      {
        completedCount
          ? (
              <View style={styles.toolbar}>
                <TouchableOpacity onPress={() => { void clearCompleted() }}>
                  <Text size={13} color={theme['c-font-label']}>{t('download_clear_completed')}</Text>
                </TouchableOpacity>
              </View>
            )
          : null
      }
      <FlatList
        data={list}
        renderItem={renderItem}
        keyExtractor={keyExtractor}
        contentContainerStyle={styles.listContent}
        ListEmptyComponent={
          <View style={styles.empty}>
            <Text size={14} color={theme['c-font-label']}>{t('download_empty')}</Text>
          </View>
        }
      />
    </View>
  )
}

const styles = createStyle({
  container: {
    flex: 1,
  },
  toolbar: {
    height: 38,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'flex-end',
    paddingLeft: 15,
    paddingRight: 15,
  },
  listContent: {
    paddingBottom: 20,
  },
  item: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingLeft: 15,
    paddingRight: 10,
    paddingTop: 8,
    paddingBottom: 8,
  },
  itemMain: {
    flex: 1,
  },
  itemInfo: {
    flex: 1,
  },
  singer: {
    marginTop: 2,
  },
  statusRow: {
    marginTop: 4,
  },
  statusText: {
    flexShrink: 1,
  },
  progressBar: {
    height: 3,
    borderRadius: 2,
    marginTop: 5,
    marginRight: 10,
    overflow: 'hidden',
  },
  progressInner: {
    height: '100%',
  },
  actions: {
    flexDirection: 'row',
    alignItems: 'center',
  },
  actionBtn: {
    width: 36,
    height: 36,
    alignItems: 'center',
    justifyContent: 'center',
  },
  empty: {
    paddingTop: 80,
    alignItems: 'center',
  },
})
