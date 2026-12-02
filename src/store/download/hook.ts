import { useCallback, useSyncExternalStore } from 'react'
import {
  getSnapshot, subscribe,
  getStructureSnapshot, subscribeStructure,
  getTaskSnapshot, subscribeTask,
  getCountSnapshot, subscribeCount,
} from './state'

/** Compatibility API: materializes a full immutable list when requested. */
export const useDownloadList = () => useSyncExternalStore(subscribe, getSnapshot, getSnapshot)

export const useDownloadIds = () => useSyncExternalStore(subscribeStructure, getStructureSnapshot, getStructureSnapshot)

export const useDownloadTask = (id: string) => {
  const subscribe = useCallback((listener: () => void) => subscribeTask(id, listener), [id])
  const getSnapshot = useCallback(() => getTaskSnapshot(id), [id])
  return useSyncExternalStore(subscribe, getSnapshot, getSnapshot)
}

export const useDownloadCount = () => useSyncExternalStore(subscribeCount, getCountSnapshot, getCountSnapshot)
