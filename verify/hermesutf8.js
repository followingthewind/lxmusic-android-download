// 模拟 Hermes：删除全局 TextEncoder/TextDecoder，强制走 tags.ts 手写兜底
const path = require('path')
const fs = require('fs')
const os = require('os')
const Module = require('module')
require('./hooks.js') // 注册 .ts 转译 + @/ 解析

delete global.TextEncoder
delete global.TextDecoder
console.log('TextEncoder in global:', typeof global.TextEncoder, '| TextDecoder:', typeof global.TextDecoder)

const ROOT = path.resolve(__dirname, '../src')
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'hermesutf8-'))

const rnfs = {
  stat: async p => ({ size: fs.statSync(p).size }),
  read: async(p, length, position) => {
    const fd = fs.openSync(p, 'r')
    try { const b = Buffer.alloc(length); const n = fs.readSync(fd, b, 0, length, position); return b.slice(0, n).toString('base64') }
    finally { fs.closeSync(fd) }
  },
  writeFile: async(p, data, enc) => fs.writeFileSync(p, enc === 'base64' ? Buffer.from(data, 'base64') : String(data)),
  appendFile: async(p, data, enc) => fs.appendFileSync(p, enc === 'base64' ? Buffer.from(data, 'base64') : String(data)),
  moveFile: async(a, b) => fs.renameSync(a, b),
  unlink: async p => { if (fs.existsSync(p)) fs.unlinkSync(p) },
}
const stubs = {
  '@/utils/fs': { writeFile: async()=>{}, readFile: async()=>undefined },
  'react-native-fs': rnfs,
  'react-native-quick-base64': {
    toByteArray: b64 => new Uint8Array(Buffer.from(b64, 'base64')),
    fromByteArray: arr => Buffer.from(arr).toString('base64'),
    byteLength: b64 => { let n=b64.length; while(n>0&&b64[n-1]==='=')n--; return Math.floor(n*3/4) },
  },
}
const origLoad = Module._load
Module._load = function(request) {
  if (request === 'react-native') return { NativeModules: { UtilsModule: { replaceTagFile: async(a,b) => fs.renameSync(a,b) } } }

  if (stubs[request]) return stubs[request]
  return origLoad.apply(this, arguments)
}

const { embedTags } = require(path.join(ROOT, 'src/core/download/tags.ts'))

;(async () => {
  const streamInfo = Buffer.alloc(34, 0)
  const metaHeader = Buffer.from([0x80, 0x00, 0x00, 34])
  const audio = Buffer.concat([Buffer.from([0xff,0xf8,0x69,0x00]), Buffer.alloc(100, 0x11)])
  const flacPath = path.join(tmp, 'song.flac')
  fs.writeFileSync(flacPath, Buffer.concat([Buffer.from('fLaC'), metaHeader, streamInfo, audio]))

  const lyric = '[00:01.00]晴天\n[00:03.00]故事的小黄花 从出生那年就飘着\n[00:05.00]日本語の歌詞テスト\n[00:07.00]한국어 가사'
  await embedTags(flacPath, 'flac', { title: '晴天', artist: '周杰伦', lyric })

  const out = fs.readFileSync(flacPath)
  const txt = out.toString('utf8')
  const i = txt.indexOf('LYRICS=')
  console.log('写入后能否搜到 LYRICS= :', i >= 0)
  if (i >= 0) {
    const chunk = out.slice(i + 7, i + 7 + 200)
    console.log('歌词 UTF-8 解码:', JSON.stringify(chunk.toString('utf8')))
  }
  console.log('含「晴天」:', txt.includes('晴天'), '| 含「小黄花」:', txt.includes('小黄花'), '| 含「日本語」:', txt.includes('日本語'), '| 含「한국어」:', txt.includes('한국어'))
})().catch(e => { console.error('ERR', e); process.exit(1) })
