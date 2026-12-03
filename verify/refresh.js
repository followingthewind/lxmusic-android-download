// 验证：下载时必须强制取新链接（isRefresh=true），不能复用缓存链接（会 410）
const path = require('path')
const Module = require('module')

const ROOT = path.resolve(__dirname, '../src')
const SRC = path.join(ROOT, 'src')

const results = []
const say = (...a) => console.log(...a)
const assert = (name, cond, extra) => {
  results.push([name, cond])
  console.log(`  ${cond ? 'PASS' : 'FAIL'}  ${name}${extra ? '  ' + extra : ''}`)
}

/* ---------- 捕获 core 传给 getMusicUrl 的参数 ---------- */
const urlCalls = []
const downloadUrls = []

/* ---------- 假文件系统 ---------- */
const files = new Map()
const dirs = new Set()
const toAbs = p => String(p).replace(/\/+/g, '/')
const fakeFs = {
  existsFile: async p => files.has(toAbs(p)) || dirs.has(toAbs(p)),
  mkdir: async p => {
    const abs = toAbs(p)
    if (dirs.has(abs)) throw Object.assign(new Error('EEXIST'), { code: 'EEXIST' })
    dirs.add(abs)
  },
  unlink: async p => {
    const abs = toAbs(p)
    if (!files.delete(abs)) throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' })
  },
  writeFile: async(p, d) => { files.set(toAbs(p), String(d)) },
  readFile: async p => files.get(toAbs(p)),
}

/* ---------- RNFS 假实现 ---------- */
let jobSeq = 1
const rnfs = {
  ExternalDirectoryPath: '/fake/external',
  DocumentDirectoryPath: '/fake/doc',
  downloadFile(opts) {
    const jobId = jobSeq++
    downloadUrls.push(opts.fromUrl)
    const total = 1024 * 1024
    const promise = new Promise(resolve => {
      let i = 0
      const steps = [0.5, 1]
      const tick = () => {
        const frac = steps[i++]
        opts.progress?.({ jobId, bytesWritten: Math.round(total * frac), contentLength: total })
        if (i < steps.length) setTimeout(tick, 15)
        else {
          files.set(toAbs(opts.toFile), 'AUDIO')
          resolve({ jobId, statusCode: 200, bytesWritten: total })
        }
      }
      setTimeout(tick, 15)
    })
    return { jobId, promise }
  },
  stopDownload() {},
}

/* ---------- 模块打桩 ---------- */
const setting = {
  'download.fileName': '歌名 - 歌手',
  'download.quality': '320k',
  'download.path': '',
  'download.saveLrc': false,
  'list.addMusicLocationType': 'top',
}
const stubs = {
  'react-native': { NativeModules: { UtilsModule: { reserveDownloadFile: async p => { const abs = toAbs(p); if (files.has(abs) || dirs.has(abs)) return false; files.set(abs, ''); return true } } } },
  'react-native-fs': rnfs,
  '@/utils/fs': fakeFs,
  '@/store/setting/state': { __esModule: true, default: { setting } },
  '@/config/constant': { storageDataPrefix: { downloadList: '@download_list' } },
  '@/plugins/storage': {
    getData: async() => null,
    saveData: async() => {},
  },
  '@/utils/common': {
    filterFileName: n => n.replace(/[\\/:*?#"<>|]/g, ''),
    sizeFormate: s => `${(s / 1024 / 1024).toFixed(2)}MB`,
  },
  '@/utils/tools': {
    formatMusicName: (f, name, singer) => f.replace('歌手', singer).replace('歌名', name),
    toast: msg => say('  [toast]', msg),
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
    embedTags: async() => {},
    isEmbedSupported: (ext) => ['mp3', 'flac'].includes(String(ext).toLowerCase()),
  },
  '@/core/music/online': {
    getMusicUrl: async({ musicInfo, quality, isRefresh }) => {
      urlCalls.push({ name: musicInfo.name, quality, isRefresh })
      say(`  [net] getMusicUrl ${musicInfo.name} quality=${quality} isRefresh=${isRefresh}`)
      // 每次返回带新时间戳的链接，模拟时效签名
      return `http://fake/${encodeURIComponent(musicInfo.name)}.${quality}.mp3?ts=${Date.now()}_${urlCalls.length}`
    },
    getLyricInfo: async() => ({ lyric: '[00:00.00]test' }),
  },
}

const origLoad = Module._load
Module._load = function (request, parent, isMain) {
  if (request === './metadata') return { getDownloadMetadata: async info => ({ album: info.meta?.albumName }) }

  if (Object.prototype.hasOwnProperty.call(stubs, request)) return stubs[request]
  return origLoad.call(this, request, parent, isMain)
}

require('./hooks')

/* ---------- 全局环境 ---------- */
const { createStateEventHub } = require(path.join(SRC, 'event/stateEvent.ts'))
const messages = require(path.join(SRC, 'lang/zh-cn.json'))
global.state_event = createStateEventHub()
global.i18n = { t: (key, val) => {
  let msg = messages[key] ?? `<<MISSING:${key}>>`
  if (val) for (const [k, v] of Object.entries(val)) msg = msg.split(`{${k}}`).join(String(v))
  return msg
} }
global.lx = { qualityList: { kw: ['128k', '320k', 'flac'] } }

const core = require(path.join(SRC, 'core/download/index.ts'))
const downloadState = require(path.join(SRC, 'store/download/state.ts')).default

const mkMusic = (id, name) => ({
  id, name, singer: '周杰伦', source: 'kw',
  meta: { _qualitys: { '128k': {}, '320k': {}, flac: {} }, qualitys: ['128k', '320k', 'flac'] },
  interval: '03:00', img: null, lrc: null,
})

const wait = ms => new Promise(r => setTimeout(r, ms))

;(async() => {
  console.log('== A. 下载任务必须传 isRefresh=true ==')
  await core.addTasks([mkMusic('m1', '晴天')], '320k')
  await wait(400)

  const c1 = urlCalls.find(c => c.name === '晴天')
  assert('调用了 getMusicUrl', !!c1)
  assert('isRefresh 为 true（强制取新链接）', c1 && c1.isRefresh === true, `实际=${c1 && c1.isRefresh}`)
  assert('音质为 320k', c1 && c1.quality === '320k')

  console.log('== B. 实际下载用的是本次新获取的链接 ==')
  assert('发生了下载', downloadUrls.length >= 1)
  assert('下载 URL 含本次时间戳签名', downloadUrls.length >= 1 && /ts=\d+_\d+/.test(downloadUrls[0]), downloadUrls[0])

  console.log('== C. 第二次下载同样强制刷新 ==')
  urlCalls.length = 0
  downloadUrls.length = 0
  await core.addTasks([mkMusic('m2', '七里香')], '320k')
  await wait(400)
  const c2 = urlCalls.find(c => c.name === '七里香')
  assert('第二次仍传 isRefresh=true', c2 && c2.isRefresh === true, `实际=${c2 && c2.isRefresh}`)

  console.log('== D. 失败重试时重新取链接 ==')
  urlCalls.length = 0
  downloadUrls.length = 0
  await core.addTasks([mkMusic('m3', '夜曲')], '320k')
  await wait(400)
  const t3 = downloadState.list.find(t => t.id.startsWith('m3'))
  assert('任务已建立', !!t3)
  if (t3) {
    t3.status = 'error'
    await core.start([t3.id])
    await wait(400)
    const retry = urlCalls.filter(c => c.name === '夜曲')
    assert('重试时重新获取了链接', retry.length >= 1, `共 ${retry.length} 次`)
    assert('重试也传 isRefresh=true', retry.length > 0 && retry.every(c => c.isRefresh === true))
  }

  const failed = results.filter(([, c]) => !c)
  console.log(`\n${failed.length ? 'FAILED ' + failed.length : 'ALL PASS'} (${results.length} 项)`)
  process.exit(failed.length ? 1 : 0)
})().catch(err => {
  console.error('测试异常:', err)
  process.exit(1)
})
