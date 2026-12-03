// 验证：默认下载路径为公共 Music 目录，无权限时回退私有目录并提示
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

// 权限结果可切换
let permissionResult = true
const toasts = []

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

const downloadTargets = []
let jobSeq = 1
const rnfs = {
  ExternalDirectoryPath: '/storage/emulated/0/Android/data/cn.toside.music.mobile/files',
  ExternalStorageDirectoryPath: '/storage/emulated/0',
  DocumentDirectoryPath: '/data/user/0/cn.toside.music.mobile/files',
  downloadFile(opts) {
    const jobId = jobSeq++
    downloadTargets.push(opts.toFile)
    return {
      jobId,
      promise: new Promise(resolve => {
        setTimeout(() => {
          opts.progress?.({ jobId, bytesWritten: 1024, contentLength: 1024 })
          files.set(toAbs(opts.toFile), 'AUDIO')
          resolve({ jobId, statusCode: 200, bytesWritten: 1024 })
        }, 10)
      }),
    }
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
  'react-native': { NativeModules: { UtilsModule: { reserveDownloadFile: async p => { const abs = toAbs(p); if (files.has(abs) || dirs.has(abs)) return false; files.set(abs, ''); return true } } } },
  'react-native-fs': rnfs,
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
    toast: msg => { toasts.push(msg); say('  [toast]', msg) },
    requestStoragePermission: async() => permissionResult,
    checkStoragePermissions: async() => permissionResult,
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
    getMusicUrl: async({ musicInfo, quality }) => `http://fake/${encodeURIComponent(musicInfo.name)}.${quality}.mp3`,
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

const mkMusic = (id, name) => ({
  id, name, singer: '周杰伦', source: 'kw',
  meta: { _qualitys: { '128k': {}, '320k': {}, flac: {} }, qualitys: ['128k', '320k', 'flac'] },
  interval: '03:00', img: null, lrc: null,
})
const wait = ms => new Promise(r => setTimeout(r, ms))

;(async() => {
  console.log('== A. 有权限：启动静默检查后默认路径为公共 Music ==')
  permissionResult = true
  const core = require(path.join(SRC, 'core/download/index.ts'))
  // 模拟 init 里的静默检查
  const grantedSilently = await core.checkStoragePermissionSilently()
  assert('静默检查返回已授权', grantedSilently === true)
  const p1 = core.getSavePath()
  assert('默认路径为 /storage/emulated/0/Music', p1 === '/storage/emulated/0/Music', p1)

  console.log('== B. 下载文件落在 Music 目录 ==')
  downloadTargets.length = 0
  await core.addTasks([mkMusic('m1', '晴天')], '320k')
  await wait(200)
  assert('落盘目录为公共 Music', downloadTargets.length > 0 && downloadTargets[0].startsWith('/storage/emulated/0/Music/'), downloadTargets[0])

  console.log('== C. 无权限：回退到私有目录并提示 ==')
  // 清模块缓存，模拟重启后首次申请被拒
  for (const k of Object.keys(require.cache)) {
    if (k.includes('/src/src/core/download/') || k.includes('/src/src/store/download/')) delete require.cache[k]
  }
  permissionResult = false
  toasts.length = 0
  const core2 = require(path.join(SRC, 'core/download/index.ts'))
  await core2.checkStoragePermissionSilently()
  const p2 = core2.getSavePath()
  assert('回退路径在应用私有目录下', p2 === '/storage/emulated/0/Android/data/cn.toside.music.mobile/files/Music', p2)
  assert('回退路径不是公共 Music', !p2.startsWith('/storage/emulated/0/Music'))

  const granted = await core2.ensureStoragePermission()
  assert('ensureStoragePermission 返回 false', granted === false)
  assert('弹出了权限被拒提示', toasts.some(m => m.includes('存储权限')), JSON.stringify(toasts))

  console.log('== D. 被拒后下载仍可进行（落到私有目录）==')
  downloadTargets.length = 0
  await core2.addTasks([mkMusic('m2', '七里香')], '320k')
  await wait(200)
  assert('落盘到私有目录', downloadTargets.length > 0 && downloadTargets[0].includes('/Android/data/cn.toside.music.mobile/files/Music/'), downloadTargets[0])

  console.log('== E. 自定义路径优先于默认路径 ==')
  setting['download.path'] = '/storage/emulated/0/MyMusic'
  assert('自定义路径生效', core2.getSavePath() === '/storage/emulated/0/MyMusic', core2.getSavePath())
  setting['download.path'] = ''

  const failed = results.filter(([, c]) => !c)
  console.log(`\n${failed.length ? 'FAILED ' + failed.length : 'ALL PASS'} (${results.length} 项)`)
  process.exit(failed.length ? 1 : 0)
})().catch(err => {
  console.error('测试异常:', err)
  process.exit(1)
})
