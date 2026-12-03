import RNFS from 'react-native-fs'
import { NativeModules } from 'react-native'

import { storageDataPrefix } from '@/config/constant'
import settingState from '@/store/setting/state'
import downloadAction from '@/store/download/action'
import downloadState from '@/store/download/state'
import { getData, saveData } from '@/plugins/storage'
import { getMusicUrl, getLyricInfo, getPicUrl } from '@/core/music/online'
import { getPlayQuality, getBatchDownloadQuality, getAvailableQualities } from '@/core/music/utils'
import { filterFileName } from '@/utils/common'
import { formatMusicName, toast, requestStoragePermission, checkStoragePermissions } from '@/utils/tools'
import { existsFile, mkdir, unlink, writeFile } from '@/utils/fs'
import { embedTags, isEmbedSupported } from './tags'
import { getDownloadMetadata } from './metadata'
import { buildEmbeddedLyric } from './embedLyric'
import { createSerialQueue } from './serialQueue'

/**
 * 同时下载的最大任务数
 */
const MAX_RUNNING = 3

/**
 * 存储权限状态
 * 默认 false，首次添加下载任务时检查/申请；申请失败则回退到应用私有目录
 */
let storagePermissionGranted = false
let permissionChecked = false

const runningJobs = new Map<string, number>()
interface DownloadAttempt { canceled: boolean, cancel: () => void, canceledUrl: Promise<undefined>, done: Promise<void>, finish: () => void }
const attempts = new Map<string, DownloadAttempt>()
const removalVersions = new Map<string, number>()
// 文件后处理（歌词落盘、封面/歌词嵌入）独立串行，最多同时处理一个文件。
const enqueueEmbedding = createSerialQueue()
const enqueueAdding = createSerialQueue()
const finalizingJobs = new Map<string, Promise<void>>()
const deletingIds = new Set<string>()
interface Removal { phase: 'open' | 'closed', task: LX.Download.ListItem | undefined, deleteFile: boolean, done: Promise<void> }
const removals = new Map<string, Removal>()
// Only paths actually opened by this task belong to it. Allocated display paths
// are not evidence of ownership (a different process may create them later).
const ownedFiles = new WeakMap<LX.Download.ListItem, Set<string>>()
const fileRecord = (task: LX.Download.ListItem) => task.metadata as LX.Download.ListItem['metadata'] & { ownedDownloadFiles?: string[] }
const ownFile = (task: LX.Download.ListItem, path: string) => {
  let files = ownedFiles.get(task)
  if (!files) ownedFiles.set(task, files = new Set())
  files.add(path)
  fileRecord(task).ownedDownloadFiles = [...files]
}
const deleteOwnedFiles = async(task: LX.Download.ListItem) => {
  const files = ownedFiles.get(task)
  if (!files) return
  for (const path of files) {
    try { await unlink(path) } catch (err) {
      // Missing files are already deleted; permission/IO errors must reach callers.
      if (await existsFile(path)) throw err
    }
    // Native unlink may resolve false instead of rejecting on a failed delete.
    if (await existsFile(path)) throw new Error(`download file deletion failed: ${path}`)
    files.delete(path)
    fileRecord(task).ownedDownloadFiles = [...files]
  }
}
const saveThrottleDelay = 800
let saveTimer: ReturnType<typeof setTimeout> | null = null

const getExt = (quality: LX.Quality): LX.Download.FileExt => {
  switch (quality) {
    case 'ape':
      return 'ape'
    case 'flac':
    case 'flac24bit':
    case 'hires':
    case 'atmos':
    case 'atmos_plus':
    case 'master':
      return 'flac'
    case 'wav':
      return 'wav'
    case '128k':
    case '192k':
    case '320k':
    default:
      return 'mp3'
  }
}

/**
 * 默认下载目录：公共存储的 Music 文件夹
 * 无存储权限时回退到应用私有目录，避免下载直接失败
 */
const getDefaultSavePath = () => {
  const externalRoot = RNFS.ExternalStorageDirectoryPath
  if (externalRoot && storagePermissionGranted) return `${externalRoot}/Music`
  const privateDir = RNFS.ExternalDirectoryPath || RNFS.DocumentDirectoryPath
  return `${privateDir}/Music`
}

/**
 * 公共目录不可写时的回退目录（应用私有）
 */
export const getFallbackSavePath = () => {
  const privateDir = RNFS.ExternalDirectoryPath || RNFS.DocumentDirectoryPath
  return `${privateDir}/Music`
}

export const getSavePath = () => {
  const custom = settingState.setting['download.path']
  if (custom?.trim()) return custom.trim()
  return getDefaultSavePath()
}

/**
 * 静默检查存储权限（不弹窗）
 * 启动时调用，保证设置页展示的默认路径与实际落盘位置一致
 */
export const checkStoragePermissionSilently = async() => {
  if (permissionChecked) return storagePermissionGranted
  try {
    storagePermissionGranted = await checkStoragePermissions()
  } catch (err) {
    storagePermissionGranted = false
  }
  return storagePermissionGranted
}

/**
 * 检查并按需申请存储权限
 * 首次调用时向系统申请；被拒则保持回退到私有目录，并提示用户
 * @returns 是否可写入公共 Music 目录
 */
let permissionRequest: Promise<boolean> | null = null
export const ensureStoragePermission = async(): Promise<boolean> => {
  if (permissionRequest) return permissionRequest
  if (permissionChecked) return storagePermissionGranted
  permissionRequest = (async() => {
    const granted = await checkStoragePermissionSilently()
    const result = granted || await requestStoragePermission()
    storagePermissionGranted = result === true
    permissionChecked = true
    if (!storagePermissionGranted) toast(global.i18n.t('download_tip_permission_denied'))
    return storagePermissionGranted
  })()
  const activeRequest = permissionRequest
  const clear = () => { if (permissionRequest === activeRequest) permissionRequest = null }
  void activeRequest.then(clear, clear)
  return activeRequest
}

/**
 * 逐级创建目录（原生 mkdir 不支持递归）
 */
const ensureDir = async(dir: string) => {
  const parts = dir.split('/').filter(Boolean)
  let current = ''
  for (const part of parts) {
    current += `/${part}`
    if (await existsFile(current)) continue
    try {
      await mkdir(current)
    } catch (err) {
      if (!await existsFile(current)) throw err
    }
  }
}

const STATUS_TEXT = {
  run: 'download_status_run',
  waiting: 'download_status_waiting',
  pause: 'download_status_pause',
  error: 'download_status_error',
  completed: 'download_status_completed',
} as const

const saveListThrottle = () => {
  if (saveTimer) return
  saveTimer = setTimeout(() => {
    saveTimer = null
    void saveData(storageDataPrefix.downloadList, downloadState.list)
  }, saveThrottleDelay)
}

/**
 * 立即保存列表（不节流）
 * 用于删除、清空等必须马上落盘的操作，避免应用被杀死后旧数据复活
 */
const saveListNow = () => {
  if (saveTimer) {
    clearTimeout(saveTimer)
    saveTimer = null
  }
  void saveData(storageDataPrefix.downloadList, downloadState.list)
}

const setStatus = (task: LX.Download.ListItem, status: LX.Download.DownloadTaskStatus, statusText?: string) => {
  if (getTask(task.id) !== task) return
  task.status = status
  task.statusText = statusText ?? global.i18n.t(STATUS_TEXT[status])
  downloadAction.updateTask(task)
  saveListThrottle()
}

const progressUpdateTime = new Map<string, number>()
const setProgress = (task: LX.Download.ListItem, progress: LX.Download.ProgressInfo) => {
  if (getTask(task.id) !== task) return
  task.progress = progress.progress
  task.speed = progress.speed
  task.downloaded = progress.downloaded
  task.total = progress.total
  const now = Date.now()
  const last = progressUpdateTime.get(task.id) ?? 0
  if (now - last < 200) return
  progressUpdateTime.set(task.id, now)
  downloadAction.updateTask(task)
}
/**
 * 构建下载任务
 */
export const createTasks = (
  musicInfos: LX.Music.MusicInfoOnline[],
  quality: LX.Quality,
  isBatch = false,
  strategy: LX.BatchQualityFallback = 'higher',
): LX.Download.ListItem[] => {
  const fileNameFormat = settingState.setting['download.fileName']
  const tasks: LX.Download.ListItem[] = []
  for (const musicInfo of musicInfos) {
    const available = getAvailableQualities(musicInfo)
    // 单曲：目标不可用时向低降级；批量：按用户设置的策略处理
    const targetQuality = available.length === 0
      ? quality
      : isBatch
        ? getBatchDownloadQuality(quality, musicInfo, strategy)
        : (available.includes(quality) ? quality : getPlayQuality(quality, musicInfo))
    const ext = getExt(targetQuality)
    const id = `${musicInfo.id}_${targetQuality}_${ext}`
    const fileName = filterFileName(`${formatMusicName(fileNameFormat, musicInfo.name, musicInfo.singer)}.${ext}`)
    tasks.push({
      id,
      isComplate: false,
      status: 'waiting',
      statusText: global.i18n.t('download_status_waiting'),
      downloaded: 0,
      total: 0,
      progress: 0,
      speed: '',
      metadata: {
        musicInfo,
        url: null,
        quality: targetQuality,
        ext,
        fileName,
        filePath: `${getSavePath()}/${fileName}`,
      },
    })
  }
  return tasks
}

const getTask = (id: string) => downloadState.list.find(t => t.id == id)

const checkStartTask = () => {
  if (runningJobs.size >= MAX_RUNNING) return
  for (const task of downloadState.list) {
    if (runningJobs.size >= MAX_RUNNING) break
    if (task.status != 'waiting') continue
    void startTask(task)
  }
}

const downloadLyric = async(task: LX.Download.ListItem) => {
  if (!settingState.setting['download.saveLrc']) return
  try {
    const lyricInfo = await getLyricInfo({
      musicInfo: task.metadata.musicInfo,
      isRefresh: false,
      allowToggleSource: true,
    })
    if (!lyricInfo.lyric) return
    const lrcPath = task.metadata.filePath.substring(0, task.metadata.filePath.lastIndexOf('.')) + '.lrc'
    const reserve = NativeModules.UtilsModule?.reserveDownloadFile as ((path: string) => Promise<boolean>) | undefined
    if (!reserve) throw new Error('Native exclusive lyric reservation unavailable')
    if (!await reserve(lrcPath)) return
    ownFile(task, lrcPath)
    await writeFile(lrcPath, lyricInfo.lyric, 'utf8')
  } catch (err) {
    console.log('save lyric failed', err)
  }
}

/**
 * 下载封面图片
 * 封面是独立 URL，失败不影响音频本身
 */
const downloadCover = async(url: string) => {
  const res = await fetch(url)
  if (!res.ok) throw new Error(`cover http ${res.status}`)
  const buf = await res.arrayBuffer()
  if (!buf.byteLength) throw new Error('empty cover')
  const contentType = res.headers.get('content-type') ?? ''
  let mime = 'image/jpeg'
  if (contentType.includes('png')) mime = 'image/png'
  else if (contentType.includes('webp')) mime = 'image/webp'
  else if (contentType.includes('gif')) mime = 'image/gif'
  return { data: new Uint8Array(buf), mime }
}

/**
 * 基础元数据自动写入，封面/歌词按设置独立处理。
 * 详情查询失败回退已有数据，标签写入失败标记任务但保留可用音频。
 */
const embedTagsToFile = async(task: LX.Download.ListItem) => {
  const wantLyric = settingState.setting['download.embedLyric']
  const wantCover = settingState.setting['download.embedCover']
  // Basic tags are always written for supported audio formats.
  if (!isEmbedSupported(task.metadata.ext) && !wantLyric && !wantCover) return

  // 嵌入期间主状态显示「嵌入中」，结束后无论成功/失败都恢复「下载完成」。
  // status 始终为 completed，只切换 statusText，避免影响完成计数与「清除已完成」。
  const showEmbedding = () => { setStatus(task, 'completed', global.i18n.t('download_status_embedding')) }
  const showCompleted = () => { setStatus(task, 'completed', global.i18n.t('download_status_completed')) }
  showEmbedding()

  try {
    const ext = task.metadata.ext
    if (!isEmbedSupported(ext)) {
      const msg = global.i18n.t('download_embed_unsupported', { ext })
      if (wantLyric) task.embedLyric = 'failed'
      if (wantCover) task.embedCover = 'failed'
      task.embedError = msg
      return
    }

    // 歌词
    let lyric: string | undefined
    if (wantLyric) {
      task.embedLyric = 'running'
      try {
        const lyricInfo = await getLyricInfo({
          musicInfo: task.metadata.musicInfo,
          isRefresh: false,
          allowToggleSource: true,
        })
        lyric = buildEmbeddedLyric({
          lyric: lyricInfo.lyric,
          tlyric: settingState.setting['download.embedLyricTranslation'] ? lyricInfo.tlyric : undefined,
          rlyric: settingState.setting['download.embedLyricRoma'] ? lyricInfo.rlyric : undefined,
        })
        if (!lyric) {
          task.embedLyric = 'failed'
          task.embedError = global.i18n.t('download_embed_lyric_empty')
        }
      } catch (err: any) {
        task.embedLyric = 'failed'
        task.embedError = `${global.i18n.t('download_embed_lyric_failed')}${err?.message ? ` (${err.message})` : ''}`
        console.log('embed lyric fetch failed', err)
      }
    }

    // 封面：列表数据里的 meta.picUrl 通常为空，必须通过音乐源接口实时获取
    let cover: { data: Uint8Array, mime: string } | undefined
    if (wantCover) {
      task.embedCover = 'running'
      try {
        let picUrl = task.metadata.musicInfo.meta?.picUrl
        if (!picUrl) {
          // 走统一的封面获取链路：内部会调音乐源 getPic，并缓存到 meta.picUrl
          picUrl = await getPicUrl({
            musicInfo: task.metadata.musicInfo,
            isRefresh: false,
          })
        }
        if (!picUrl) {
          task.embedCover = 'failed'
          task.embedError = global.i18n.t('download_embed_cover_empty')
        } else {
          cover = await downloadCover(picUrl)
          // 缓存回任务，避免后续重复请求
          task.metadata.musicInfo.meta.picUrl = picUrl
        }
      } catch (err: any) {
        task.embedCover = 'failed'
        task.embedError = `${global.i18n.t('download_embed_cover_failed')}${err?.message ? ` (${err.message})` : ''}`
        console.log('embed cover download failed', err)
      }
    }

    const current = () => !deletingIds.has(task.id) && getTask(task.id) === task
    if (!current()) return
    const metadata = await getDownloadMetadata(task.metadata.musicInfo, current).catch(() => ({ album: task.metadata.musicInfo.meta.albumName }))
    if (!current()) return

    try {
      await embedTags(task.metadata.filePath, ext, {
        ...metadata,
        title: task.metadata.musicInfo.name,
        artist: task.metadata.musicInfo.singer,
        album: metadata.album ?? task.metadata.musicInfo.meta.albumName,
        lyric,
        cover: cover?.data,
        coverMime: cover?.mime,
      })
      if (wantLyric && lyric) task.embedLyric = 'success'
      if (wantCover && cover) task.embedCover = 'success'
    } catch (err: any) {
      // 写标签失败：文件本身完好，仅标记失败
      if (wantLyric && lyric) task.embedLyric = 'failed'
      if (wantCover && cover) task.embedCover = 'failed'
      task.embedError = `${global.i18n.t('download_embed_write_failed')}${err?.message ? ` (${err.message})` : ''}`
      console.log('embed tags failed', err)
    }
  } finally {
    // 嵌入结束：有任一项失败则第一行显示「嵌入失败 (原因)」，否则恢复「下载成功」
    const embedFailed = !!task.embedError || task.embedLyric === 'failed' || task.embedCover === 'failed'
    if (embedFailed) {
      const reason = task.embedError
      setStatus(task, 'completed', `${global.i18n.t('download_embed_failed_tag')}${reason ? ` (${reason})` : ''}`)
    } else showCompleted()
  }
}

/**
 * 链接失效类状态码：直链带时效签名，过期后返回 410/403 等，需要重新获取链接
 */
const URL_EXPIRED_STATUS = new Set([403, 404, 410, 416])
const MAX_URL_RETRY = 2

const startTask = async(task: LX.Download.ListItem) => {
  if (runningJobs.has(task.id) || deletingIds.has(task.id)) return
  let finish!: () => void
  let cancelUrl!: () => void
  const attempt: DownloadAttempt = {
    canceled: false,
    canceledUrl: new Promise<undefined>(resolve => { cancelUrl = () => { resolve(undefined) } }),
    cancel: () => { attempt.canceled = true; cancelUrl() },
    done: new Promise<void>(resolve => { finish = resolve }),
    finish: () => { finish() },
  }
  attempts.set(task.id, attempt)
  const current = () => attempts.get(task.id) === attempt && !attempt.canceled && getTask(task.id) === task && !deletingIds.has(task.id)
  setStatus(task, 'run')
  runningJobs.set(task.id, -1)

  try {
    let retried = 0
    // 每次尝试都重新获取链接，避免复用已过期的直链
    while (true) {
      const url = await Promise.race([attempt.canceledUrl, getMusicUrl({
        musicInfo: task.metadata.musicInfo,
        quality: task.metadata.quality,
        // 下载必须强制取新链接：音乐源直链带时效签名，复用缓存链接会 410
        isRefresh: true,
        allowToggleSource: true,
        isCanceled: () => !current(),
      })])
      if (!current()) return
      if (!url) throw new Error('empty url')

      const currentTask = getTask(task.id)
      if (!currentTask || currentTask.status == 'pause' || deletingIds.has(task.id)) {
        runningJobs.delete(task.id)
        return
      }
      currentTask.metadata.url = url
      // The allocated directory belongs to this task, even after settings change.
      const directory = currentTask.metadata.filePath.substring(0, currentTask.metadata.filePath.lastIndexOf('/'))
      await deleteOwnedFiles(task)
      if (!current()) return
      await ensureDir(directory)
      if (!current()) return
      const reserve = NativeModules.UtilsModule?.reserveDownloadFile as ((path: string) => Promise<boolean>) | undefined
      if (!reserve) throw new Error('Native exclusive download reservation unavailable')
      const original = currentTask.metadata.fileName
      const dot = original.lastIndexOf('.')
      let suffix = 0
      while (current()) {
        const name = suffix ? `${original.slice(0, dot)}_${suffix}${original.slice(dot)}` : original
        const path = `${directory}/${name}`
        const reserved = await reserve(path)
        // Reservation is non-cancelable. Record ownership before observing a
        // cancellation so remove can clean up a late-created empty file.
        if (reserved) {
          ownFile(task, path)
          currentTask.metadata.fileName = name
          currentTask.metadata.filePath = path
        }
        if (!current()) return
        if (reserved) break
        suffix++
      }
      if (!current()) return

      let lastBytes = 0
      let lastTime = Date.now()
      const { jobId, promise } = RNFS.downloadFile({
        fromUrl: url,
        toFile: currentTask.metadata.filePath,
        headers: {
          'User-Agent': 'Mozilla/5.0 (Linux; Android 10; Pixel 3) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/79.0.3945.79 Mobile Safari/537.36',
        },
        connectionTimeout: 30000,
        readTimeout: 60000,
        progressDivider: 1,
        progress: (res) => {
          if (!current()) return
          const now = Date.now()
          const diff = now - lastTime
          let speed = ''
          if (diff >= 500) {
            const bytes = res.bytesWritten - lastBytes
            speed = `${(bytes / 1024 / diff * 1000).toFixed(0)} KB/s`
            lastBytes = res.bytesWritten
            lastTime = now
          }
          const total = res.contentLength > 0 ? res.contentLength : 0
          setProgress(currentTask, {
            progress: total ? Math.min(99.99, Number(((res.bytesWritten / total) * 100).toFixed(2))) : 0,
            speed: speed || currentTask.speed,
            downloaded: res.bytesWritten,
            total,
          })
        },
      })
      runningJobs.set(task.id, jobId)

      const result = await promise
      if (!current()) return
      runningJobs.set(task.id, -1)

      const finishedTask = getTask(task.id)
      if (!finishedTask || deletingIds.has(task.id)) return
      if (finishedTask.status == 'pause') return

      const statusCode = result.statusCode ?? 0
      if (statusCode >= 200 && statusCode < 300) {
        finishedTask.progress = 100
        finishedTask.speed = ''
        finishedTask.total = finishedTask.total || result.bytesWritten
        finishedTask.downloaded = result.bytesWritten
        finishedTask.isComplate = true
        finishedTask.processing = true
        setStatus(finishedTask, 'completed', global.i18n.t('download_status_embedding_waiting'))
        // 下载队列继续工作，但所有文件后处理只允许并发 1。
        const job = enqueueEmbedding(async() => {
          if (deletingIds.has(task.id) || getTask(task.id) !== finishedTask) return
          await downloadLyric(finishedTask)
          if (deletingIds.has(task.id)) return
          await embedTagsToFile(finishedTask)
        }).catch((err: any) => {
          finishedTask.embedError = String(err?.message ?? err)
          finishedTask.embedLyric = 'failed'
          finishedTask.statusText = `${global.i18n.t('download_embed_failed_tag')} (${finishedTask.embedError})`
        }).finally(() => {
          finishedTask.processing = false
          finalizingJobs.delete(task.id)
          if (deletingIds.has(task.id) || getTask(task.id) !== finishedTask) return
          if (!finishedTask.embedError && finishedTask.embedLyric !== 'failed' && finishedTask.embedCover !== 'failed') {
            finishedTask.statusText = global.i18n.t('download_status_completed')
          }
          downloadAction.updateTask(finishedTask)
          saveListThrottle()
        })
        finalizingJobs.set(task.id, job)
        return
      }

      // 链接过期（如 410 Gone）：重新获取链接后重试，而不是直接报错
      if (URL_EXPIRED_STATUS.has(statusCode) && retried < MAX_URL_RETRY) {
        await deleteOwnedFiles(task)
        if (!current()) return
        retried++
        console.log(`download url expired (http ${statusCode}), refetch ${retried}/${MAX_URL_RETRY}`, finishedTask.metadata.fileName)
        finishedTask.progress = 0
        finishedTask.downloaded = 0
        finishedTask.total = 0
        finishedTask.speed = ''
        setStatus(finishedTask, 'run')
        continue
      }

      throw new Error(`http ${statusCode}`)
    }
  } catch (err: any) {
    if (!current()) return
    const errorTask = getTask(task.id)
    if (!errorTask) return
    if (errorTask.status == 'pause') return
    console.log('download failed', errorTask.metadata.fileName, err)
    setStatus(errorTask, 'error', `${global.i18n.t('download_status_error')}${err?.message ? ` (${err.message})` : ''}`)
  } finally {
    if (attempts.get(task.id) === attempt) {
      attempts.delete(task.id)
      runningJobs.delete(task.id)
    }
    attempt.finish()
    checkStartTask()
  }
}

/**
 * 添加下载任务
 */
export const addTasks = async(musicInfos: LX.Music.MusicInfo[], quality?: LX.Quality) => {
  const versions = new Map(musicInfos.map(info => [info.id, removalVersions.get(info.id) ?? 0]))
  return enqueueAdding(async() => {
    const onlineList = musicInfos.filter(m => m.source != 'local')
    if (!onlineList.length) {
      toast(global.i18n.t('download_tip_not_online'))
      return
    }
    // 创建任务前先确认存储权限，决定落盘到公共 Music 目录还是私有目录
    await ensureStoragePermission()
    const targetQuality = quality ?? settingState.setting['download.quality']
    const isBatch = onlineList.length > 1
    const strategy = settingState.setting['download.batchQualityFallback'] ?? 'higher'
    const existsIds = new Set(downloadState.list.map(t => t.id))
    const tasks = createTasks(onlineList, targetQuality, isBatch, strategy).filter(task => {
      if (!existsIds.has(task.id)) return true
      const exist = getTask(task.id)
      // 已出错的任务允许重新添加
      return exist ? exist.status == 'error' : false
    })
    if (!tasks.length) {
      toast(global.i18n.t('download_tip_exists'))
      return
    }
    // 多音质无损文件扩展名相同；保留已有文件与队列目标，避免互相覆盖。
    const replacingIds = new Set(tasks.map(task => task.id))
    const reservedNames = new Set(downloadState.list.filter(task => !replacingIds.has(task.id)).map(task => task.metadata.fileName))
    for (const task of tasks) {
      const directory = task.metadata.filePath.substring(0, task.metadata.filePath.lastIndexOf('/'))
      const original = task.metadata.fileName
      const dot = original.lastIndexOf('.')
      const base = original.slice(0, dot)
      const extension = original.slice(dot)
      let name = original
      let suffix = 1
      while (reservedNames.has(name) || await existsFile(`${directory}/${name}`)) {
        name = `${base}_${suffix++}${extension}`
      }
      task.metadata.fileName = name
      task.metadata.filePath = `${directory}/${name}`
      reservedNames.add(name)
    }
    const validTasks = tasks.filter(task => !deletingIds.has(task.id) && (removalVersions.get(task.metadata.musicInfo.id) ?? 0) === versions.get(task.metadata.musicInfo.id))
    if (!validTasks.length) return
    downloadAction.addTasks(validTasks, settingState.setting['list.addMusicLocationType'])
    saveListNow()
    toast(global.i18n.t('download_add_success', { num: tasks.length }))
    checkStartTask()
  })
}

/**
 * 开始/继续任务
 */
export const start = (ids: string[]) => {
  const idSet = new Set(ids)
  for (const task of downloadState.list) {
    if (!idSet.has(task.id)) continue
    if (task.status != 'pause' && task.status != 'error') continue
    task.downloaded = 0
    task.progress = 0
    task.speed = ''
    setStatus(task, 'waiting')
  }
  checkStartTask()
}

/**
 * 暂停任务
 */
export const pause = (ids: string[]) => {
  const idSet = new Set(ids)
  for (const task of downloadState.list) {
    if (!idSet.has(task.id)) continue
    const jobId = runningJobs.get(task.id)
    const attempt = attempts.get(task.id)
    if (attempt) attempt.cancel()
    if (jobId != null && jobId >= 0) RNFS.stopDownload(jobId)
    if (task.status == 'completed') continue
    task.speed = ''
    setStatus(task, 'pause')
  }
  checkStartTask()
}

/**
 * 移除任务（可选同时删除已下载文件）
 */
// 同一 ID 的所有调用共享完成屏障；删除文件意图只允许 false -> true。
const removeOne = async(id: string, isDeleteFile: boolean) => {
  const existing = removals.get(id)
  if (existing) {
    if (existing.phase === 'closed' && isDeleteFile && !existing.deleteFile) {
      // List removal is already committed. This is a new, file-only operation
      // against the captured task, never against a replacement with the same ID.
      existing.deleteFile = true
      deletingIds.add(id)
      existing.done = existing.done.then(async() => {
        try {
          if (existing.task) await deleteOwnedFiles(existing.task)
        } finally {
          deletingIds.delete(id)
          saveListNow()
          checkStartTask()
        }
      })
      return existing.done
    }
    existing.deleteFile ||= isDeleteFile
    return existing.done
  }
  const task = getTask(id)
  if (!task && isDeleteFile) throw new Error('download task already removed; file deletion intent is closed')
  const removal: Removal = { phase: 'open', task, deleteFile: isDeleteFile, done: Promise.resolve() }
  removals.set(id, removal)
  deletingIds.add(id)
  if (task) removalVersions.set(task.metadata.musicInfo.id, (removalVersions.get(task.metadata.musicInfo.id) ?? 0) + 1)
  const attempt = attempts.get(id)
  attempt?.cancel()
  const jobId = runningJobs.get(id)
  const finalizing = finalizingJobs.get(id)
  removal.done = (async() => {
    try {
      // The bridge can throw synchronously. The same finally releases the lock
      // on both bridge failure and asynchronous writer/filesystem failure.
      if (jobId != null && jobId >= 0) {
        try { RNFS.stopDownload(jobId) } catch (err) {
          if (task && task.status !== 'completed') setStatus(task, 'pause')
          throw err
        }
      }
      await attempt?.done
      await finalizing
      if (!task || getTask(id) !== task) return
      if (removal.deleteFile) await deleteOwnedFiles(task)
      // Close intent and remove the list entry without an intervening await.
      // A late false->true caller must complete a separate file-only operation.
      removal.phase = 'closed'
      if (getTask(id) === task) downloadAction.removeTasks([id])
    } finally {
      removal.phase = 'closed'
      deletingIds.delete(id)
      progressUpdateTime.delete(id)
      saveListNow()
      checkStartTask()
    }
  })()
  const clean = () => {
    const done = removal.done
    const settled = () => {
      if (removals.get(id) !== removal) return
      // A post-close file-only operation extends the barrier and lock.
      if (removal.done !== done) { clean(); return }
      removals.delete(id)
    }
    void done.then(settled, settled)
  }
  clean()
  return removal.done
}

export const remove = async(ids: string[], isDeleteFile: boolean = true) => {
  await Promise.all([...new Set(ids)].map(async id => removeOne(id, isDeleteFile)))
}

export const clearCompleted = async() => {
  const ids = downloadState.list.filter(t => t.status == 'completed' && !t.processing).map(t => t.id)
  if (!ids.length) return
  await remove(ids, false)
}

let isInited = false
/**
 * 初始化下载列表（重启后把未完成的任务置为暂停）
 */
export const init = async() => {
  if (isInited) return
  isInited = true
  const list = await getData<LX.Download.ListItem[]>(storageDataPrefix.downloadList)
  if (!Array.isArray(list) || !list.length) return
  let changed = false
  for (const task of list) {
    if (!task.metadata) continue
    const recordedFiles = fileRecord(task).ownedDownloadFiles
    if (Array.isArray(recordedFiles)) {
      for (const path of recordedFiles) if (typeof path === 'string') ownFile(task, path)
    } else if (task.isComplate && task.metadata.filePath) {
      // Legacy completed audio has completion evidence; an allocated/paused
      // path or an unrelated sidecar does not.
      ownFile(task, task.metadata.filePath)
    }
    if (task.processing) {
      task.processing = false
      task.embedError = global.i18n.t('download_embed_interrupted')
      if (task.embedLyric === 'running') task.embedLyric = 'failed'
      if (task.embedCover === 'running') task.embedCover = 'failed'
      task.statusText = `${global.i18n.t('download_embed_failed_tag')} (${task.embedError})`
      changed = true
    }
    if (task.status == 'run' || task.status == 'waiting') {
      task.status = 'pause'
      task.statusText = global.i18n.t('download_status_pause')
      task.speed = ''
      changed = true
    }
  }
  downloadAction.setList(list)
  // 状态被修正过就同步落盘，避免每次启动都重复修正
  if (changed) saveListNow()
}
