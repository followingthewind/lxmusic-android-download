// 复现 native RNFS.read 读不满时的分块错位 bug
// Android 源码: inputStream.read(buffer,0,length) 不保证读满 length 字节
// 当前 replaceWithNewHeader 用 pos += size(请求长度) 前进 → 漏掉未读字节 → 数据错位
const path = require('path')
const fs = require('fs')
const os = require('os')
const Module = require('module')

const ROOT = path.resolve(__dirname, '../src')
const SRC = path.join(ROOT, 'src')
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'chunkbug-'))

// 模拟 native: 每次 read 最多给 MAX_READ 字节（远小于请求的 2MB）
const MAX_READ = 100 * 1024
const rnfs = {
  stat: async p => ({ size: fs.statSync(p).size }),
  read: async(p, length, position) => {
    const n = Math.min(length, MAX_READ) // native 读不满
    const fd = fs.openSync(p, 'r')
    const buf = Buffer.alloc(n)
    const got = fs.readSync(fd, buf, 0, n, position)
    fs.closeSync(fd)
    return buf.slice(0, got).toString('base64')
  },
  writeFile: async(p, d, e) => fs.writeFileSync(p, e === 'base64' ? Buffer.from(d, 'base64') : String(d)),
  appendFile: async(p, d, e) => fs.appendFileSync(p, e === 'base64' ? Buffer.from(d, 'base64') : String(d)),
  moveFile: async(a, b) => fs.renameSync(a, b),
  unlink: async p => { if (fs.existsSync(p)) fs.unlinkSync(p) },
}
const stubs = {
  'react-native-fs': rnfs,
  '@/utils/fs': {},
  'react-native-quick-base64': {
    toByteArray: b => new Uint8Array(Buffer.from(b, 'base64')),
    fromByteArray: a => Buffer.from(a).toString('base64'),
    byteLength: b => {
      let len = b.length
      while (len > 0 && b[len - 1] === '=') len--
      return Math.floor(len * 3 / 4)
    },
  },
}
const orig = Module._load
Module._load = function (r, p, m) {
  if (Object.prototype.hasOwnProperty.call(stubs, r)) return stubs[r]
  return orig.call(this, r, p, m)
}
require(path.join(__dirname, 'hooks.js'))

const { embedTags } = require(path.join(SRC, 'core/download/tags.ts'))

const parseFlac = buf => {
  if (buf.slice(0, 4).toString() !== 'fLaC') return null
  let p = 4, isLast = false
  while (!isLast && p + 4 <= buf.length) {
    const h = buf[p]
    isLast = (h & 0x80) !== 0
    const len = (buf[p + 1] << 16) | (buf[p + 2] << 8) | buf[p + 3]
    p += 4 + len
  }
  return buf.slice(p)
}

;(async() => {
  const audio = Buffer.alloc(2 * 1024 * 1024 + 500) // > 2MB，跨多个块
  for (let i = 0; i < audio.length; i++) audio[i] = i & 0xff
  const si = Buffer.alloc(34, 0)
  const flac = Buffer.concat([Buffer.from('fLaC'), Buffer.from([0x80, 0, 0, 34]), si, audio])
  const p = path.join(tmp, 'a.flac')
  fs.writeFileSync(p, flac)

  await embedTags(p, 'flac', { title: '测试', artist: '歌手', lyric: '[00:00.00]歌词' })

  const outBuf = fs.readFileSync(p)
  const outAudio = parseFlac(outBuf)
  const same = outAudio && outAudio.equals(audio)
  console.log(`音频数据保真(读不满场景): ${same ? 'PASS' : 'FAIL'}`)
  console.log(`原始音频 ${audio.length} 字节, 输出音频 ${outAudio ? outAudio.length : 0} 字节`)
  if (!same && outAudio) {
    let diff = -1
    for (let i = 0; i < Math.min(audio.length, outAudio.length); i++) {
      if (audio[i] !== outAudio[i]) { diff = i; break }
    }
    console.log(`首个差异位置: ${diff}`)
  }
  // 同时校验中文歌词/元数据未损坏（用户反馈的乱码症状）
  const lyricOk = outBuf.includes(Buffer.from('[00:00.00]歌词', 'utf8'))
  console.log(`中文歌词完整: ${lyricOk ? 'PASS' : 'FAIL'}`)
  fs.rmSync(tmp, { recursive: true, force: true })
  process.exit(same && lyricOk ? 0 : 1)
})().catch(e => { console.error(e); process.exit(2) })
