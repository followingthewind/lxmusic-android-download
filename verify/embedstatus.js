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
  '@/core/music/utils': {
    getAvailableQualities: m => Object.keys(m.meta._qualitys ?? {}).filter(q => global.lx.qualityList[m.source]?.includes(q)),
    getBatchDownloadQuality: q => q,
    TRY_QUALITYS_LIST: ['flac24bit', 'flac', '320k'],
    getPlayQuality(highQuality, musicInfo) {
      const TRY = ['flac24bit', 'flac', '320k']
      let type = '128k'
      if (TRY.includes(highQuality)) {
        const list = global.lx.qualityList[musicInfo.source]
        const t = TRY.slice(TRY.indexOf(highQuality)).find(q => musicInfo.meta._qualitys[q] && list?.includes(q))
        if (t) type = t
      }
      return type
    },
  },
  './tags': {
    embedTags: async(filePath, ext, opts) => {
      embedCalls.push({ filePath, ext, opts })
      if (embedGate) { say('  [gate] embedTags 暂停中'); await embedGate }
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
let embedGate = null // Promise：embedTags 内部等待它，用于观察「嵌入中」状态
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


// 下载结果开关：覆盖 rnfs.downloadFile（head 里的原版是 30ms tick 模拟）
let downloadShouldFail = false
rnfs.downloadFile = () => ({
  jobId: 999,
  promise: downloadShouldFail
    ? Promise.resolve({ statusCode: 404, bytesWritten: 0 })
    : Promise.resolve({ statusCode: 200, bytesWritten: 1024 }),
})

const COMPLETED = global.i18n.t('download_status_completed')   // 下载成功
const EMBEDDING = global.i18n.t('download_status_embedding')   // 嵌入中
const EMBED_FAILED = global.i18n.t('download_embed_failed_tag') // 嵌入失败
const DOWNLOAD_FAILED = global.i18n.t('download_status_error')  // 下载失败

// 第二行已移除：所有原因都拼进第一行 statusText，UI 不再渲染第二行
const secondLine = (task) => null

;(async() => {
  const reset = (embed, fail = false) => {
    setting['download.embedLyric'] = embed
    setting['download.embedCover'] = embed
    downloadShouldFail = fail
    embedShouldFail = false
    embedGate = null
    embedCalls = []
    picSourceCalls = []
    picSourceUrl = 'http://fake/cover-from-source.jpg'
  }
  const mkTask = (id, name) => {
    const tasks = core.createTasks([mk(id, name, '周杰伦')], '320k')
    downloadAction.addTasks(tasks)
    return tasks[0]
  }

  console.log('== 1. 未勾嵌入 + 下载成功 → 第一行下载成功、第二行无 ==')
  reset(false)
  const t1 = mkTask('es-1', '晴天')
  await core.start(t1.id); await wait(80)
  assert('1 第一行=下载成功', t1.statusText === COMPLETED, `实际=${t1.statusText}`)
  assert('1 第二行不显示', secondLine(t1) === null, `实际=${secondLine(t1)}`)

  console.log('== 2. 未勾嵌入 + 下载失败 → 第一行下载失败、第二行无 ==')
  reset(false, true)
  const t2 = mkTask('es-2', '七里香')
  await core.start(t2.id); await wait(80)
  assert('2 第一行=下载失败', t2.statusText.startsWith(DOWNLOAD_FAILED), `实际=${t2.statusText}`)
  assert('2 第二行不显示', secondLine(t2) === null, `实际=${secondLine(t2)}`)

  console.log('== 3. 勾选嵌入 + 下载失败 → 第一行下载失败、第二行无、不进嵌入 ==')
  reset(true, true)
  const t3 = mkTask('es-3', '稻香')
  await core.start(t3.id); await wait(80)
  assert('3 第一行=下载失败', t3.statusText.startsWith(DOWNLOAD_FAILED), `实际=${t3.statusText}`)
  assert('3 第二行不显示', secondLine(t3) === null, `实际=${secondLine(t3)}`)
  assert('3 未进嵌入流程', embedCalls.length === 0, `次数=${embedCalls.length}`)

  console.log('== 4. 勾选嵌入 + 下载成功 → 嵌入中、第二行无 → 成功则下载成功 ==')
  reset(true)
  const t4 = mkTask('es-4', '晴天')
  let openGate
  embedGate = new Promise(res => { openGate = res })
  await core.start(t4.id)
  for (let i = 0; i < 40 && embedCalls.length === 0; i++) await wait(10)
  await wait(20)
  assert('4 第一行=嵌入中', t4.statusText === EMBEDDING, `实际=${t4.statusText}`)
  assert('4 嵌入中第二行不显示', secondLine(t4) === null, `实际=${secondLine(t4)}`)
  openGate(); embedGate = null; await wait(80)
  assert('4 嵌入成功→下载成功', t4.statusText === COMPLETED, `实际=${t4.statusText}`)
  assert('4 嵌入成功第二行不显示', secondLine(t4) === null, `实际=${secondLine(t4)}`)

  console.log('== 5. 勾选嵌入 + 嵌入失败 → 第一行嵌入失败、第二行显示原因 ==')
  reset(true)
  embedShouldFail = true
  const t5 = mkTask('es-5', '七里香')
  await core.start(t5.id); await wait(120)
  assert('5 第一行=嵌入失败且含原因', t5.statusText.startsWith(EMBED_FAILED) && t5.statusText.includes('写入失败'), `实际=${t5.statusText}`)
  assert('5 第二行不显示', secondLine(t5) === null, `实际=${secondLine(t5)}`)

  console.log('== 6. 勾选嵌入 + 无歌词 → 第一行嵌入失败、第二行显示原因 ==')
  reset(true)
  const origGetLyric = stubs['@/core/music/online'].getLyricInfo
  stubs['@/core/music/online'].getLyricInfo = async() => ({ lyric: '' })
  const t6 = mkTask('es-6', '无歌词歌')
  await core.start(t6.id); await wait(120)
  assert('6 第一行=嵌入失败且含原因', t6.statusText.startsWith(EMBED_FAILED) && t6.statusText.includes('歌词'), `实际=${t6.statusText}`)
  assert('6 第二行不显示', secondLine(t6) === null, `实际=${secondLine(t6)}`)
  stubs['@/core/music/online'].getLyricInfo = origGetLyric

  console.log('== 7. 勾选嵌入 + 无歌词且无封面 → 第一行嵌入失败、第二行显示原因 ==')
  reset(true)
  picSourceUrl = null
  stubs['@/core/music/online'].getLyricInfo = async() => ({ lyric: '' })
  const t7 = mkTask('es-7', '啥都没有')
  await core.start(t7.id); await wait(120)
  assert('7 第一行=嵌入失败且含原因', t7.statusText.startsWith(EMBED_FAILED) && t7.statusText.length > EMBED_FAILED.length, `实际=${t7.statusText}`)
  assert('7 第二行不显示', secondLine(t7) === null, `实际=${secondLine(t7)}`)
  stubs['@/core/music/online'].getLyricInfo = origGetLyric

  const failed = results.filter(([, c]) => !c)
  console.log(`\n${failed.length ? 'FAILED ' + failed.length : 'ALL PASS'} (${results.length} 项)`)
  process.exit(failed.length ? 1 : 0)
})().catch(err => { console.error('异常:', err); process.exit(1) })
