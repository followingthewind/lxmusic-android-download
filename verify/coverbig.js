/**
 * 针对性实验：大封面 + 中文歌词，走完整 embedTags 链路（mp3 / flac），
 * 检查歌词是否被封面破坏、封面是否完整、音频是否保真。
 */
const path = require('path')
const fs = require('fs')
const os = require('os')
const Module = require('module')

const ROOT = path.resolve(__dirname, '../src')
const SRC = path.join(ROOT, 'src')

// 先装 hooks（TS 转译 + '@/' 解析）
require('./hooks')

// ── 真实临时目录做 IO ──
const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'coverbig-'))
const RNFS = {
  stat: async p => ({ size: fs.statSync(p).size }),
  read: async (p, len, pos) => {
    const fd = fs.openSync(p, 'r')
    const buf = Buffer.alloc(len)
    const n = fs.readSync(fd, buf, 0, len, pos || 0)
    fs.closeSync(fd)
    return buf.subarray(0, n).toString('base64')
  },
  writeFile: async (p, data, enc) => {
    const buf = enc === 'base64' ? Buffer.from(data, 'base64') : Buffer.from(String(data), enc || 'utf8')
    fs.writeFileSync(p, buf)
  },
  appendFile: async (p, data, enc) => {
    const buf = enc === 'base64' ? Buffer.from(data, 'base64') : Buffer.from(String(data), enc || 'utf8')
    fs.appendFileSync(p, buf)
  },
  moveFile: async (a, b) => fs.renameSync(a, b),
  unlink: async p => { try { fs.unlinkSync(p) } catch {} },
}

const stubs = {
  'react-native-fs': { __esModule: true, default: RNFS, ...RNFS },
  'react-native-quick-base64': {
    toByteArray: b64 => new Uint8Array(Buffer.from(b64, 'base64')),
    fromByteArray: arr => Buffer.from(arr).toString('base64'),
    byteLength: b64 => {
      let len = b64.length
      while (len > 0 && b64[len - 1] === '=') len--
      return Math.floor(len * 3 / 4)
    },
  },
}
const origLoad = Module._load
Module._load = function (req, parent, isMain) {
  if (req === 'react-native') return { NativeModules: { UtilsModule: { replaceTagFile: async(a,b) => fs.renameSync(a,b) } } }

  if (Object.prototype.hasOwnProperty.call(stubs, req)) return stubs[req]
  return origLoad.call(this, req, parent, isMain)
}

const { embedTags } = require(path.join(SRC, 'core/download/tags.ts'))

// ── 素材 ──
const makeAudio = size => {
  const a = Buffer.alloc(size)
  for (let i = 0; i < size; i++) a[i] = (i * 31 + 7) & 0xff
  return a
}
const makeBigJpeg = size => {
  const b = Buffer.alloc(size)
  b[0] = 0xff; b[1] = 0xd8; b[2] = 0xff
  for (let i = 3; i < size; i++) b[i] = (i * 131 + 17) & 0xff
  return b
}
// 最小合法 FLAC：fLaC + STREAMINFO(34B) + 音频
const makeFlac = audioSize => {
  const streaminfo = Buffer.alloc(34) // 全 0 也够解析块结构
  const blockHdr = Buffer.from([0x80, 0x00, 0x00, 34]) // type=0, last=1, len=34
  return Buffer.concat([Buffer.from('fLaC'), blockHdr, streaminfo, makeAudio(audioSize)])
}

// ── ID3 解析 ──
const parseId3 = buf => {
  if (buf.length < 10 || buf.toString('ascii', 0, 3) !== 'ID3') return null
  const size = (buf[6] << 21) | (buf[7] << 14) | (buf[8] << 7) | buf[9]
  const tagEnd = 10 + size
  const frames = []
  let p = 10
  while (p + 10 <= tagEnd) {
    const id = buf.toString('ascii', p, p + 4)
    if (!/^[A-Z0-9]{4}$/.test(id)) break
    const fsize = buf.readUInt32BE(p + 4)
    if (p + 10 + fsize > tagEnd) break
    frames.push({ id, body: buf.subarray(p + 10, p + 10 + fsize) })
    p += 10 + fsize
  }
  return { tagEnd, frames }
}

const decodeUslt = body => {
  const enc = body[0]
  let p = 4 // enc(1)+lang(3)
  if (enc === 1 || enc === 2) {
    // UTF-16: BOM(2) desc(UTF16, 以 00 00 结尾) BOM(2) lyrics
    if (body[p] === 0xff && body[p + 1] === 0xfe) p += 2
    else if (body[p] === 0xfe && body[p + 1] === 0xff) p += 2
    let descEnd = p
    while (descEnd + 1 < body.length && !(body[descEnd] === 0 && body[descEnd + 1] === 0)) descEnd += 2
    let lp = descEnd + 2
    if (body[lp] === 0xff && body[lp + 1] === 0xfe) lp += 2
    else if (body[lp] === 0xfe && body[lp + 1] === 0xff) lp += 2
    return { enc, lyrics: body.subarray(lp).toString('utf16le') }
  }
  // enc=0 latin1 / enc=3 utf8
  const descEnd = body.indexOf(0, p)
  const lp = descEnd + 1
  return { enc, lyrics: enc === 3 ? body.subarray(lp).toString('utf8') : body.subarray(lp).toString('latin1') }
}

// ── FLAC 解析 ──
const parseFlac = buf => {
  if (buf.toString('ascii', 0, 4) !== 'fLaC') return null
  const blocks = []
  let off = 4, last = false
  while (!last && off + 4 <= buf.length) {
    const h = buf[off]
    last = (h & 0x80) !== 0
    const type = h & 0x7f
    const len = (buf[off + 1] << 16) | (buf[off + 2] << 8) | buf[off + 3]
    blocks.push({ type, data: buf.subarray(off + 4, off + 4 + len) })
    off += 4 + len
  }
  return { blocks, audioOffset: off }
}
const parseVorbis = data => {
  const vendorLen = data.readUInt32LE(0)
  let p = 4 + vendorLen
  const count = data.readUInt32LE(p); p += 4
  const out = []
  for (let i = 0; i < count; i++) {
    const len = data.readUInt32LE(p); p += 4
    out.push(data.subarray(p, p + len).toString('utf8'))
    p += len
  }
  return out
}

let pass = 0, fail = 0
const assert = (name, ok, detail = '') => {
  if (ok) { pass++; console.log(`  PASS ${name}`) }
  else { fail++; console.log(`  FAIL ${name}  ${detail}`) }
}

const lyric = '晴天 - 周杰伦\n[00:00.00]故事的小黄花\n[00:12.34]从出生那年就飘着\n[00:20.00]童年的荡秋千\n[00:30.00]随记忆一直晃到现在\n[00:40.00]刮风这天我试过握着你手'
const title = '晴天'
const artist = '周杰伦'
const AUDIO = 2 * 1024 * 1024

;(async () => {
  console.log('=== MP3 链路 ===')
  for (const coverSize of [0, 100 * 1024, 200 * 1024, 500 * 1024]) {
    const label = coverSize === 0 ? '无封面' : `封面${Math.round(coverSize / 1024)}KB`
    const p = path.join(tmpRoot, `a_${coverSize}.mp3`)
    const audio = makeAudio(AUDIO)
    fs.writeFileSync(p, audio)
    const cover = coverSize ? makeBigJpeg(coverSize) : undefined
    await embedTags(p, 'mp3', { title, artist, lyric, cover: cover ? new Uint8Array(cover) : undefined, coverMime: 'image/jpeg' })
    const out = fs.readFileSync(p)
    const id3 = parseId3(out)
    assert(`[mp3 ${label}] ID3 头`, !!id3)
    const u = id3 && id3.frames.find(f => f.id === 'USLT')
    assert(`[mp3 ${label}] USLT 存在`, !!u)
    if (u) {
      const d = decodeUslt(u.body)
      assert(`[mp3 ${label}] 歌词逐字一致`, d.lyrics === lyric, `enc=${d.enc} len ${d.lyrics.length}/${lyric.length} head=${JSON.stringify(d.lyrics.slice(0, 20))}`)
    }
    if (coverSize) {
      const ap = id3.frames.find(f => f.id === 'APIC')
      assert(`[mp3 ${label}] APIC 存在`, !!ap)
      if (ap) {
        let q = 1
        const mimeEnd = ap.body.indexOf(0, q)
        q = mimeEnd + 1
        q += 1 // picture type
        const descEnd = ap.body.indexOf(0, q)
        const data = ap.body.subarray(descEnd + 1)
        assert(`[mp3 ${label}] 封面字节完整`, data.length === cover.length && Buffer.compare(Buffer.from(data), cover) === 0, `${data.length}/${cover.length}`)
      }
    }
    const audioOut = out.subarray(id3.tagEnd)
    assert(`[mp3 ${label}] 音频保真`, Buffer.compare(audioOut, audio) === 0, `${audioOut.length}/${audio.length}`)
  }

  console.log('\n=== FLAC 链路 ===')
  for (const coverSize of [0, 100 * 1024, 200 * 1024, 500 * 1024]) {
    const label = coverSize === 0 ? '无封面' : `封面${Math.round(coverSize / 1024)}KB`
    const p = path.join(tmpRoot, `a_${coverSize}.flac`)
    const flac = makeFlac(AUDIO)
    fs.writeFileSync(p, flac)
    const cover = coverSize ? makeBigJpeg(coverSize) : undefined
    await embedTags(p, 'flac', { title, artist, lyric, cover: cover ? new Uint8Array(cover) : undefined, coverMime: 'image/jpeg' })
    const out = fs.readFileSync(p)
    const fl = parseFlac(out)
    assert(`[flac ${label}] 块结构`, !!fl)
    const vc = fl.blocks.find(b => b.type === 4)
    assert(`[flac ${label}] VORBIS_COMMENT 存在`, !!vc)
    if (vc) {
      const comments = parseVorbis(vc.data)
      const lyr = comments.find(c => c.startsWith('LYRICS='))
      assert(`[flac ${label}] 歌词逐字一致`, lyr && lyr.slice(7) === lyric, lyr ? `len ${lyr.slice(7).length}/${lyric.length} head=${JSON.stringify(lyr.slice(7, 27))}` : 'missing')
      const t = comments.find(c => c.startsWith('TITLE='))
      assert(`[flac ${label}] 标题正确`, t && t.slice(6) === title, t ? JSON.stringify(t) : 'missing')
    }
    if (coverSize) {
      const pic = fl.blocks.find(b => b.type === 6)
      assert(`[flac ${label}] PICTURE 存在`, !!pic)
      if (pic) {
        const d = pic.data
        const dataLen = d.readUInt32BE(d.length - 4 - cover.length + cover.length - 4 + 0) // 简化：从尾部反推
        // 直接按结构解析：mime
        let q = 4 // type
        const mimeLen = d.readUInt32BE(q); q += 4
        const mime = d.subarray(q, q + mimeLen).toString('ascii'); q += mimeLen
        const descLen = d.readUInt32BE(q); q += 4
        q += descLen
        q += 16 // w,h,depth,colors
        const len = d.readUInt32BE(q); q += 4
        const data = d.subarray(q, q + len)
        assert(`[flac ${label}] 封面字节完整`, len === cover.length && Buffer.compare(data, cover) === 0, `${len}/${cover.length} mime=${mime}`)
      }
    }
    const audioOut = out.subarray(fl.audioOffset)
    assert(`[flac ${label}] 音频保真`, Buffer.compare(audioOut, makeAudio(AUDIO)) === 0, `${audioOut.length}`)
  }

  console.log(`\n结果: ${pass} PASS, ${fail} FAIL`)
  process.exit(fail ? 1 : 0)
})().catch(e => { console.error(e); process.exit(1) })
