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
    const avail = (musicInfo) => Q.filterAvailable(musicInfo.meta._qualitys, global.lx.qualityList[musicInfo.source])
    return {
      QUALITY_RANK: Q.QUALITY_RANK,
      TRY_QUALITYS_LIST: ['master', 'atmos_plus', 'atmos', 'hires', 'flac24bit', 'flac', '320k'],
      getAvailableQualities: avail,
      getPlayQuality: (q, m) => Q.pickPlayQuality(q, avail(m)),
      getBatchDownloadQuality: (q, m, s) => Q.pickBatchQuality(q, avail(m), s),
    }
  })(),
  './tags': {
    embedTags: async() => {},
    isEmbedSupported: (ext) => ['mp3', 'flac'].includes(String(ext).toLowerCase()),
  },
  '@/core/music/online': {
    getMusicUrl: async({ musicInfo, quality }) => {
      say(`  [net] getMusicUrl ${musicInfo.name} quality=${quality}`)
      return `http://fake/${encodeURIComponent(musicInfo.name)}.${quality}.mp3`
    },
    getLyricInfo: async({ musicInfo }) => {
      say(`  [net] getLyricInfo ${musicInfo.name}`)
      return { lyric: `[00:00.00]${musicInfo.name} - ${musicInfo.singer}` }
    },
  },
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

/* ---------- 驱动 ---------- */
const core = require(path.join(SRC, 'core/download/index.ts'))
const downloadState = require(path.join(SRC, 'store/download/state.ts')).default
const downloadAction = require(path.join(SRC, 'store/download/action.ts')).default

const mk = (id, name, singer, qualitys) => ({
  id, source: 'kw', name, singer,
  meta: { musicId: id, albumName: '专辑', _qualitys: qualitys },
})

const wait = ms => new Promise(r => setTimeout(r, ms))
const snapshot = (label) => {
  say(`\n== ${label} ==`)
  for (const t of downloadState.list) {
    say(`  ${t.status.padEnd(9)} ${String(t.progress).padStart(6)}% ${(t.statusText || '').padEnd(6)} ${t.metadata.fileName}  speed="${t.speed}"  ${t.downloaded}/${t.total}`)
  }
}

;(async() => {
  say('== 1. 音质降级（请求 flac24bit，源只给 320k）==')
  global.lx.qualityList.kw = ['128k', '320k']
  const tasks = core.createTasks([mk('m1', '晴天/测试', '周杰伦', { '128k': {}, '320k': {} })], 'flac24bit')
  say('  quality =', tasks[0].metadata.quality, '| ext =', tasks[0].metadata.ext)
  say('  fileName =', tasks[0].metadata.fileName)
  say('  filePath =', tasks[0].metadata.filePath)

  say('\n== 2. 添加任务并下载 ==')
  await core.addTasks([mk('m1', '晴天/测试', '周杰伦', { '128k': {}, '320k': {} })], 'flac24bit')
  await wait(700)
  snapshot('下载完成后')
  say('  磁盘文件:', [...files.keys()])
  say('  lrc 内容:', files.get('/fake/sdcard/Music/晴天测试 - 周杰伦.lrc'))

  say('\n== 3. 去重：重复添加同一首 ==')
  await core.addTasks([mk('m1', '晴天/测试', '周杰伦', { '128k': {}, '320k': {} })], 'flac24bit')

  say('\n== 4. 并发上限 3 ==')
  global.lx.qualityList.kw = ['128k', '320k', 'flac']
  const many = ['a', 'b', 'c', 'd', 'e'].map(n => mk(`m_${n}`, `歌${n}`, '歌手', { '320k': {} }))
  await core.addTasks(many, '320k')
  const running = downloadState.list.filter(t => t.status == 'run').length
  say('  同时 run 的任务数 =', running, '(应为 3)')
  await wait(1200)
  snapshot('5 首全部完成后')

  say('\n== 5. 暂停 / 继续 ==')
  const p = mk('m_p', '暂停测试', '歌手', { '320k': {} })
  await core.addTasks([p], '320k')
  await wait(80)
  core.pause([`${p.id}_320k_mp3`])
  await wait(400)
  const pausedTask = downloadState.list.find(t => t.id == `${p.id}_320k_mp3`)
  say('  暂停后状态 =', pausedTask.status, pausedTask.statusText, 'progress =', pausedTask.progress)
  core.start([pausedTask.id])
  await wait(800)
  say('  继续后状态 =', pausedTask.status, 'progress =', pausedTask.progress)

  say('\n== 6. 删除任务（含文件）==')
  await core.remove([`${p.id}_320k_mp3`], true)
  say('  列表含该任务?', downloadState.list.some(t => t.id == `${p.id}_320k_mp3`))
  say('  磁盘文件还在?', files.has('/fake/sdcard/Music/暂停测试 - 歌手.mp3'))

  say('\n== 7. 清除已完成 ==')
  await core.clearCompleted()
  snapshot('清除已完成之后')

  say('\n== 8. 重启恢复：未完成任务置为暂停 ==')
  harness.restore = [
    { id: 'x_320k_mp3', isComplate: false, status: 'run', statusText: '下载中', downloaded: 10, total: 100, progress: 10, speed: '1 KB/s',
      metadata: { musicInfo: mk('x', '旧任务', '歌手', { '320k': {} }), url: null, quality: '320k', ext: 'mp3', fileName: '旧任务 - 歌手.mp3', filePath: '/fake/sdcard/Music/旧任务 - 歌手.mp3' } },
  ]
  await core.init()
  snapshot('恢复之后')
  say('  持久化写入:', harness.saved ? harness.saved.key : '(尚未触发)')

  say('\n== 9. 本地歌曲不允许下载 ==')
  await core.addTasks([{ id: 'l1', source: 'local', name: '本地歌', singer: 'x', meta: {} }], '320k')

  say('\n== 10. 批量下载音质策略（higher/lower/highest）==')
  global.lx.qualityList.kw = ['128k', '320k', 'flac', 'flac24bit', 'hires']
  const batch = [
    mk('bh', '有HiRes', 'S', { hires: {}, flac: {}, '320k': {} }),
    mk('bl', '只有320k', 'S', { '320k': {}, '128k': {} }),
  ]
  for (const st of ['higher', 'lower', 'highest']) {
    const t = core.createTasks(batch, 'hires', true, st)
    say(`  ${st}: 歌1=${t[0].metadata.quality} 歌2=${t[1].metadata.quality}`)
  }
  const single = core.createTasks([batch[1]], 'hires', false, 'higher')
  say(`  单曲降级(非批量): ${single[0].metadata.quality}`)

  say('\n== 11. 全9档任务与多音质文件防覆盖 ==')
  const assert = require('assert')
  const rank = require(path.join(SRC, 'core/music/quality.js')).QUALITY_RANK
  global.lx.qualityList.kw = [...rank]
  const allQualities = Object.fromEntries(rank.map(q => [q, {}]))
  const multi = mk('audit_multi', '多音质同名测试', '歌手', allQualities)
  for (const q of rank) {
    const task = core.createTasks([multi], q)[0]
    assert.equal(task.metadata.quality, q)
    assert.equal(task.metadata.ext, ['128k','192k','320k'].includes(q) ? 'mp3' : 'flac')
  }
  await core.addTasks([multi], 'flac')
  await core.addTasks([multi], 'master')
  await core.addTasks([multi], 'atmos_plus')
  const multiTasks = downloadState.list.filter(t => t.metadata.musicInfo.id === multi.id)
  assert.equal(multiTasks.length, 3)
  assert.equal(new Set(multiTasks.map(t => t.metadata.filePath)).size, 3)
  await wait(800)
  for (const task of multiTasks) {
    assert.equal(task.status, 'completed')
    assert(files.has(task.metadata.filePath))
  }
  say('  PASS 全9档选档/扩展名，FLAC+master+atmos_plus 三文件独立完成')
})().catch(err => { console.error(err); process.exitCode = 1 })
