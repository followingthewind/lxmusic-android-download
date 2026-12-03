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
  'react-native-fs': rnfs,
  'react-native': { NativeModules: { UtilsModule: { reserveDownloadFile: async p => {
    const abs = toAbs(p)
    if (files.has(abs) || dirs.has(abs)) return false
    files.set(abs, '')
    return true
  } } } },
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
  const strict = require('assert')
  let active = 0, peak = 0, releases = []
  const entered = []
  stubs['./tags'].embedTags = async(filePath) => {
    active++; peak = Math.max(peak, active); entered.push(filePath)
    await new Promise(resolve => releases.push(resolve))
    files.set(toAbs(filePath), 'TAGGED')
    active--
  }
  setting['download.saveLrc'] = false
  setting['download.embedCover'] = false
  const songs = [mk('serial-a','SerialA','S'),mk('serial-b','SerialB','S'),mk('serial-c','SerialC','S')]
  const tasks = core.createTasks(songs,'320k')
  downloadAction.addTasks(tasks)
  core.start(tasks.map(t=>t.id))
  await wait(60)
  strict.equal(entered.length,1);strict.equal(peak,1)
  strict(tasks.every(t=>t.processing))
  await core.clearCompleted()
  strict(tasks.every(t=>downloadState.list.includes(t)))
  console.log('PASS embedding concurrency=1; queued/active tasks excluded from clearCompleted')
  let removed=false
  const removing=core.remove([tasks[0].id],true).then(()=>{removed=true})
  await wait(10);strict(!removed)
  releases.shift()();await removing
  strict(!files.has(tasks[0].metadata.filePath))
  await wait(20);strict.equal(entered.length,2);strict.equal(peak,1)
  console.log('PASS removing active embed waits for commit, then deletes final file')
  const removingQueued=core.remove([tasks[2].id],true)
  releases.shift()();await removingQueued;await wait(20)
  strict.equal(entered.length,2)
  strict(!files.has(tasks[2].metadata.filePath))
  strict(!tasks[1].processing)
  strict.equal(peak,1)
  console.log('PASS queued cancellation skips embedding; no resurrected file; peak concurrency remains 1')
  const Q=require(path.join(SRC,'core/download/serialQueue.ts')).createSerialQueue()
  await strict.rejects(Q(async()=>{throw Error('test')}))
  strict.equal(await Q(async()=>42),42)
  console.log('PASS failed serial job does not block subsequent jobs')
})().catch(err=>{console.error(err);process.exitCode=1})
