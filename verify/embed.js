require('./hooks')

const path = require('path')
const Module = require('module')
const fsReal = require('fs')

const SRC = path.resolve(__dirname, '../src/src')
const TMP = path.resolve(__dirname, 'tmpfs')
fsReal.rmSync(TMP, { recursive: true, force: true })
fsReal.mkdirSync(TMP, { recursive: true })

const log = []
const say = (...a) => { log.push(a.join(' ')); console.log(...a) }

/* ---------- 内存文件系统 ---------- */
const files = new Map()
const dirs = new Set(['/'])
const toAbs = p => path.isAbsolute(p) ? p : path.join(TMP, p)
const fakeFs = {
  existsFile: async(p) => files.has(toAbs(p)) || dirs.has(toAbs(p)),
  mkdir: async(p) => {
    const abs = toAbs(p)
    if (dirs.has(abs)) throw Object.assign(new Error('EEXIST'), { code: 'EEXIST' })
    dirs.add(abs)
  },
  unlink: async(p) => {
    const abs = toAbs(p)
    if (!files.delete(abs)) throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' })
  },
  writeFile: async(p, data) => { files.set(toAbs(p), String(data)) },
  readFile: async(p) => files.get(toAbs(p)),
}

/* ---------- RNFS 假实现：按 4 段推进进度 ---------- */
const jobs = new Map()
let jobSeq = 1
const rnfs = {
  ExternalDirectoryPath: '/fake/external',
  ExternalStorageDirectoryPath: '/fake/sdcard',
  DocumentDirectoryPath: '/fake/doc',
  downloadFile(opts) {
    const jobId = jobSeq++
    const total = 1024 * 1024
    const steps = [0.05, 0.3, 0.62, 1]
    jobs.set(jobId, { stopped: false, opts })
    const promise = new Promise((resolve, reject) => {
      let i = 0
      const tick = () => {
        const job = jobs.get(jobId)
        if (!job) return reject(new Error('job missing'))
        if (job.stopped) return reject(new Error('stopped'))
        const frac = steps[i++]
        job.opts.progress?.({ jobId, bytesWritten: Math.round(total * frac), contentLength: total })
        if (i < steps.length) setTimeout(tick, 60)
        else {
          files.set(toAbs(opts.toFile), 'AUDIO')
          resolve({ jobId, statusCode: 200, bytesWritten: total })
        }
      }
      setTimeout(tick, 30)
    })
    return { jobId, promise }
  },
  stopDownload(jobId) {
    const job = jobs.get(jobId)
    if (job) job.stopped = true
  },
}

/* ---------- 模块打桩 ---------- */
const setting = {
  'download.fileName': '歌名 - 歌手',
  'download.quality': '320k',
  'download.path': '',
  'download.saveLrc': true,
  'download.embedLyric': true,
  'download.embedCover': true,
  'list.addMusicLocationType': 'top',
}
const stubs = {
  'react-native': { NativeModules: { UtilsModule: { reserveDownloadFile: async p => { const abs = toAbs(p); if (files.has(abs) || dirs.has(abs)) return false; files.set(abs, ''); return true } } } },
  'react-native-fs': rnfs,
  '@/utils/fs': fakeFs,
  '@/store/setting/state': { __esModule: true, default: { setting } },
  '@/config/constant': { storageDataPrefix: { downloadList: '@download_list' } },
  '@/plugins/storage': {
    getData: async() => harness.restore,
    saveData: async(k, v) => { harness.saved = { key: k, value: v } },
  },
  '@/utils/common': {
    filterFileName: (n) => n.replace(/[\\/:*?#"<>|]/g, ''),
    sizeFormate: (s) => `${(s / 1024 / 1024).toFixed(2)}MB`,
  },
  '@/utils/tools': {
    formatMusicName: (f, name, singer) => f.replace('歌手', singer).replace('歌名', name),
    toast: (msg) => say('  [toast]', msg),
    requestStoragePermission: async() => true,
  },
  '@/core/music/utils': (() => {
    const Q = require(path.join(SRC, 'core/music/quality.js'))
    const available = m => Q.filterAvailable(m.meta._qualitys, global.lx.qualityList[m.source])
    return {
      getAvailableQualities: available,
      getPlayQuality: (q,m) => Q.pickPlayQuality(q,available(m)),
      getBatchDownloadQuality: (q,m,s) => Q.pickBatchQuality(q,available(m),s),
    }
  })(),
  './tags': {
    embedTags: async(filePath, ext, opts) => {
      embedCalls.push({ filePath, ext, opts })
      if (embedShouldFail) throw new Error('模拟写入失败')
      files.set(toAbs(filePath), 'TAGGED')
    },
    isEmbedSupported: (ext) => ['mp3', 'flac'].includes(String(ext).toLowerCase()),
  },
  '@/core/music/online': {
    getMusicUrl: async({ musicInfo, quality }) => `http://fake/${encodeURIComponent(musicInfo.name)}.${quality}.mp3`,
    getLyricInfo: async({ musicInfo }) => {
      say(`  [net] getLyricInfo ${musicInfo.name}`)
      return { lyric: `[00:00.00]${musicInfo.name} - ${musicInfo.singer}` }
    },
    // 模拟音乐源封面接口；picSourceUrl 为 null 表示该源确实无封面
    getPicUrl: async({ musicInfo }) => {
      picSourceCalls.push(musicInfo.name)
      return picSourceUrl
    },
  },
}

const results = []
let embedCalls = []
let embedShouldFail = false
let picSourceCalls = []
let picSourceUrl = 'http://fake/cover-from-source.jpg'
const assert = (name, cond, extra) => {
  results.push([name, cond])
  console.log(`  ${cond ? 'PASS' : 'FAIL'}  ${name}${extra ? '  ' + extra : ''}`)
}

const origLoad = Module._load
Module._load = function (request, parent, isMain) {
  if (request === './metadata') return { getDownloadMetadata: async info => ({ album: info.meta?.albumName }) }

  if (Object.prototype.hasOwnProperty.call(stubs, request)) return stubs[request]
  return origLoad.call(this, request, parent, isMain)
}

/* ---------- 全局环境 ---------- */
const { createStateEventHub } = require(path.join(SRC, 'event/stateEvent.ts'))
const messages = require(path.join(SRC, 'lang/zh-cn.json'))
const harness = { restore: null, saved: null }
global.state_event = createStateEventHub()
global.i18n = { t: (key, val) => {
  let msg = messages[key] ?? `<<MISSING:${key}>>`
  if (val) for (const [k, v] of Object.entries(val)) msg = msg.split(`{${k}}`).join(String(v))
  return msg
} }
global.lx = { qualityList: {} }
global.fetch = async() => ({
  ok: true,
  headers: { get: () => 'image/jpeg' },
  arrayBuffer: async() => new Uint8Array([0xff, 0xd8, 0xff, 0xd9]).buffer,
})


/* ---------- 驱动 ---------- */
const core = require(path.join(SRC, 'core/download/index.ts'))
const downloadState = require(path.join(SRC, 'store/download/state.ts')).default
const downloadAction = require(path.join(SRC, 'store/download/action.ts')).default

// 默认不带 picUrl —— 真实列表数据里封面通常为空，需靠音乐源接口获取
const mk = (id, name, singer) => ({
  id, source: 'kw', name, singer,
  meta: { musicId: id, albumName: '专辑', _qualitys: { '320k': {}, flac: {}, flac24bit: {} } },
})
const wait = ms => new Promise(r => setTimeout(r, ms))

// 让下载立即成功
rnfs.downloadFile = () => ({
  jobId: 999,
  promise: Promise.resolve({ statusCode: 200, bytesWritten: 1024 }),
})

;(async() => {
  console.log('== A. 下载完成后嵌入标签 ==')
  const m = mk('embed-1', '晴天', '周杰伦')
  const tasks = core.createTasks([m], '320k')
  downloadAction.addTasks(tasks)
  assert('任务已加入', tasks.length === 1)
  const task = tasks[0]
  const filePath = task.metadata.filePath

  embedCalls = []
  picSourceCalls = []
  picSourceUrl = 'http://fake/cover-from-source.jpg'
  embedShouldFail = false
  await core.start([task.id])
  await wait(150)

  assert('任务状态 completed', task.status === 'completed', `实际=${task.status}`)
  assert('封面通过音乐源实时获取', picSourceCalls.includes('晴天'), `调用=${picSourceCalls.join(',')}`)
  assert('封面 URL 缓存回 meta', task.metadata.musicInfo.meta.picUrl === picSourceUrl, String(task.metadata.musicInfo.meta.picUrl))
  assert('封面数据传入嵌入', embedCalls[0] && embedCalls[0].opts.cover instanceof Uint8Array)
  assert('调用了 embedTags', embedCalls.length === 1, `次数=${embedCalls.length}`)
  assert('嵌入路径正确', embedCalls[0] && embedCalls[0].filePath === filePath, embedCalls[0] && embedCalls[0].filePath)
  assert('嵌入格式为 mp3', embedCalls[0] && embedCalls[0].ext === 'mp3')
  assert('传入标题', embedCalls[0] && embedCalls[0].opts.title === '晴天')
  assert('传入歌手', embedCalls[0] && embedCalls[0].opts.artist === '周杰伦')
  assert('传入歌词', embedCalls[0] && embedCalls[0].opts.lyric && embedCalls[0].opts.lyric.includes('晴天'))
  assert('嵌入歌词标记 success', task.embedLyric === 'success', `实际=${task.embedLyric}`)
  assert('嵌入封面标记 success', task.embedCover === 'success', `实际=${task.embedCover}`)
  assert('无嵌入错误', !task.embedError, String(task.embedError))

  console.log('== B. 嵌入失败时标记 ==')
  const m2 = mk('embed-2', '七里香', '周杰伦')
  const tasks2 = core.createTasks([m2], 'flac')
  downloadAction.addTasks(tasks2)
  const task2 = tasks2[0]
  embedCalls = []
  embedShouldFail = true
  await core.start([task2.id])
  await wait(150)

  assert('任务仍 completed', task2.status === 'completed', `实际=${task2.status}`)
  assert('标记写入失败', task2.embedError && task2.embedError.includes('模拟写入失败'), String(task2.embedError))

  console.log('== C. 不支持的格式跳过嵌入 ==')
  const m3 = mk('embed-3', '稻香', '周杰伦')
  const tasks3 = core.createTasks([m3], '320k')
  downloadAction.addTasks(tasks3)
  const task3 = tasks3[0]
  task3.metadata.ext = 'wav'
  embedCalls = []
  embedShouldFail = false
  await core.start([task3.id])
  await wait(150)

  assert('任务 completed', task3.status === 'completed')
  assert('未调用 embedTags', embedCalls.length === 0, `次数=${embedCalls.length}`)

  console.log('== D. 音乐源也无封面时才标记无封面 ==')
  const m4 = mk('embed-4', '无封面歌', '测试')
  const tasks4 = core.createTasks([m4], '320k')
  downloadAction.addTasks(tasks4)
  const task4 = tasks4[0]
  embedCalls = []
  picSourceCalls = []
  picSourceUrl = null // 音乐源也返回空
  embedShouldFail = false
  await core.start([task4.id])
  await wait(150)

  assert('任务仍 completed', task4.status === 'completed', `实际=${task4.status}`)
  assert('确实请求了音乐源', picSourceCalls.includes('无封面歌'), `调用=${picSourceCalls.join(',')}`)
  assert('标记封面 failed', task4.embedCover === 'failed', `实际=${task4.embedCover}`)
  assert('错误信息为无封面', task4.embedError && task4.embedError.includes('封面'), String(task4.embedError))

  const failed = results.filter(([, c]) => !c)
  console.log(`\n${failed.length ? 'FAILED ' + failed.length : 'ALL PASS'} (${results.length} 项)`)
  process.exit(failed.length ? 1 : 0)
})().catch(err => { console.error('异常:', err); process.exit(1) })
