// 验证：删除任务后必须立即落盘，重启后不能复活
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

/* ---------- 持久化：真实的内存存储，模拟磁盘 ---------- */
const store = new Map()
const saveLog = []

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

let jobSeq = 1
const rnfs = {
  ExternalDirectoryPath: '/storage/emulated/0/Android/data/cn.toside.music.mobile/files',
  ExternalStorageDirectoryPath: '/storage/emulated/0',
  DocumentDirectoryPath: '/data/user/0/cn.toside.music.mobile/files',
  downloadFile(opts) {
    const jobId = jobSeq++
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
  '@/plugins/storage': {
    getData: async k => store.has(k) ? JSON.parse(store.get(k)) : null,
    saveData: async(k, v) => {
      // 深拷贝，模拟真实序列化，避免引用共享掩盖 bug
      store.set(k, JSON.stringify(v))
      saveLog.push({ key: k, count: v.length, ids: v.map(t => t.id) })
    },
  },
  '@/utils/common': {
    filterFileName: n => n.replace(/[\\/:*?#"<>|]/g, ''),
    sizeFormate: s => `${(s / 1024).toFixed(2)}KB`,
  },
  '@/utils/tools': {
    formatMusicName: (f, name, singer) => f.replace('歌手', singer).replace('歌名', name),
    toast: msg => say('  [toast]', msg),
    requestStoragePermission: async() => true,
    checkStoragePermissions: async() => true,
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

// 重新加载模块，模拟应用重启
const reloadCore = () => {
  for (const k of Object.keys(require.cache)) {
    if (k.includes('/src/src/core/download/') || k.includes('/src/src/store/download/')) delete require.cache[k]
  }
  return {
    core: require(path.join(SRC, 'core/download/index.ts')),
    state: require(path.join(SRC, 'store/download/state.ts')).default,
  }
}

;(async() => {
  let { core, state } = reloadCore()

  console.log('== A. 添加任务后立即落盘 ==')
  await core.addTasks([mkMusic('m1', '晴天'), mkMusic('m2', '七里香')], '320k')
  await wait(300)
  const afterAdd = JSON.parse(store.get('@download_list') || '[]')
  assert('添加后持久化有 2 条', afterAdd.length === 2, `实际=${afterAdd.length}`)

  console.log('== B. 删除一个任务后立即落盘（核心 bug）==')
  const beforeRemove = saveLog.length
  await core.remove(['m1_320k_mp3'], true)
  await wait(100)
  const afterRemove = JSON.parse(store.get('@download_list') || '[]')
  assert('内存列表剩 1 条', state.list.length === 1, `实际=${state.list.length}`)
  assert('持久化也只剩 1 条', afterRemove.length === 1, `实际=${afterRemove.length}`)
  assert('持久化里没有被删的任务', !afterRemove.some(t => t.id === 'm1_320k_mp3'), JSON.stringify(afterRemove.map(t => t.id)))
  assert('删除触发了保存', saveLog.length > beforeRemove)

  console.log('== C. 模拟重启，任务不应复活 ==')
  ;({ core, state } = reloadCore())
  await core.init()
  await wait(100)
  assert('重启后列表只有 1 条', state.list.length === 1, `实际=${state.list.length} 条: ${state.list.map(t => t.id)}`)
  assert('被删的任务没有复活', !state.list.some(t => t.id === 'm1_320k_mp3'))

  console.log('== D. 全部删除后重启，列表应为空 ==')
  await core.remove(state.list.map(t => t.id), true)
  await wait(100)
  assert('持久化为空数组', JSON.parse(store.get('@download_list') || '[]').length === 0)
  ;({ core, state } = reloadCore())
  await core.init()
  await wait(100)
  assert('重启后列表为空', state.list.length === 0, `实际=${state.list.length}`)

  console.log('== E. 清除已完成后重启，不应复活 ==')
  await core.addTasks([mkMusic('m3', '夜曲')], '320k')
  await wait(300)
  assert('任务已完成', state.list.length === 1 && state.list[0].status === 'completed', state.list[0] && state.list[0].status)
  await core.clearCompleted()
  await wait(100)
  ;({ core, state } = reloadCore())
  await core.init()
  await wait(100)
  assert('清除已完成并重启后列表为空', state.list.length === 0, `实际=${state.list.length}`)

  console.log('== F. 删除时不删文件，任务也不应复活 ==')
  await core.addTasks([mkMusic('m4', '稻香')], '320k')
  await wait(300)
  const id4 = state.list[0].id
  await core.remove([id4], false)
  await wait(100)
  ;({ core, state } = reloadCore())
  await core.init()
  await wait(100)
  assert('保留文件删除后也不复活', !state.list.some(t => t.id === id4), JSON.stringify(state.list.map(t => t.id)))

  const failed = results.filter(([, c]) => !c)
  console.log(`\n${failed.length ? 'FAILED ' + failed.length : 'ALL PASS'} (${results.length} 项)`)
  process.exit(failed.length ? 1 : 0)
})().catch(err => {
  console.error('测试异常:', err)
  process.exit(1)
})
