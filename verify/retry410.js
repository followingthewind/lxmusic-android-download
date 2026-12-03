// 验证：下载遇到 410 时自动重新获取链接并重试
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

const urlCalls = []
const downloadUrls = []

const files = new Map()
const dirs = new Set()
const toAbs = p => String(p).replace(/\/+/g, '/')
const fakeFs = {
  existsFile: async p => files.has(toAbs(p)) || dirs.has(toAbs(p)),
  mkdir: async p => { dirs.add(toAbs(p)) },
  unlink: async p => { files.delete(toAbs(p)) },
  writeFile: async(p, d) => { files.set(toAbs(p), String(d)) },
  readFile: async p => files.get(toAbs(p)),
}

// 第 1 次下载返回 410，第 2 次成功
let dlCount = 0
let jobSeq = 1
const rnfs = {
  ExternalDirectoryPath: '/fake/external',
  DocumentDirectoryPath: '/fake/doc',
  downloadFile(opts) {
    const jobId = jobSeq++
    downloadUrls.push(opts.fromUrl)
    dlCount++
    const thisAttempt = dlCount
    const promise = new Promise(resolve => {
      setTimeout(() => {
        if (thisAttempt === 1) {
          resolve({ jobId, statusCode: 410, bytesWritten: 0 })
        } else {
          opts.progress?.({ jobId, bytesWritten: 1024, contentLength: 1024 })
          files.set(toAbs(opts.toFile), 'AUDIO')
          resolve({ jobId, statusCode: 200, bytesWritten: 1024 })
        }
      }, 20)
    })
    return { jobId, promise }
  },
  stopDownload() {},
}

const setting = {
  'download.fileName': '歌名 - 歌手',
  'download.quality': '320k',
  'download.path': '',
  'download.saveLrc': false,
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
  '@/plugins/storage': { getData: async() => null, saveData: async() => {} },
  '@/utils/common': {
    filterFileName: n => n.replace(/[\\/:*?#"<>|]/g, ''),
    sizeFormate: s => `${(s / 1024).toFixed(2)}KB`,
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
      const u = `http://fake/${encodeURIComponent(musicInfo.name)}.${quality}.mp3?ts=${Date.now()}_${urlCalls.length}`
      say(`  [net] getMusicUrl ${musicInfo.name} isRefresh=${isRefresh} -> ${u.slice(-14)}`)
      return u
    },
    getLyricInfo: async() => ({ lyric: '' }),
  },
}

const origLoad = Module._load
Module._load = function (request, parent, isMain) {
  if (request === './metadata') return { getDownloadMetadata: async info => ({ album: info.meta?.albumName }) }

  if (Object.prototype.hasOwnProperty.call(stubs, request)) return stubs[request]
  return origLoad.call(this, request, parent, isMain)
}

require('./hooks')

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
  console.log('== 首次下载返回 410，应自动重取链接重试 ==')
  await core.addTasks([mkMusic('m1', '晴天')], '320k')
  await wait(500)

  const task = downloadState.list.find(t => t.id.startsWith('m1'))
  assert('任务最终为 completed', task && task.status === 'completed', `实际=${task && task.status}`)
  assert('共获取了 2 次链接', urlCalls.length === 2, `实际=${urlCalls.length}`)
  assert('两次都传 isRefresh=true', urlCalls.every(c => c.isRefresh === true))
  assert('两次链接不同（非复用）', downloadUrls.length === 2 && downloadUrls[0] !== downloadUrls[1])
  assert('进度为 100', task && task.progress === 100)

  console.log('== 连续 410 超过重试上限应报错 ==')
  dlCount = 0
  urlCalls.length = 0
  downloadUrls.length = 0
  // 让所有尝试都失败
  let allFail = 0
  rnfs.downloadFile = function(opts) {
    const jobId = jobSeq++
    downloadUrls.push(opts.fromUrl)
    allFail++
    return { jobId, promise: new Promise(r => setTimeout(() => r({ jobId, statusCode: 410, bytesWritten: 0 }), 10)) }
  }
  await core.addTasks([mkMusic('m2', '七里香')], '320k')
  await wait(600)
  const t2 = downloadState.list.find(t => t.id.startsWith('m2'))
  assert('最终状态为 error', t2 && t2.status === 'error', `实际=${t2 && t2.status}`)
  assert('尝试了 3 次（1 次 + 2 次重试）', allFail === 3, `实际=${allFail}`)
  assert('错误信息含 410', t2 && /410/.test(t2.statusText), t2 && t2.statusText)

  const failed = results.filter(([, c]) => !c)
  console.log(`\n${failed.length ? 'FAILED ' + failed.length : 'ALL PASS'} (${results.length} 项)`)
  process.exit(failed.length ? 1 : 0)
})().catch(err => {
  console.error('测试异常:', err)
  process.exit(1)
})
