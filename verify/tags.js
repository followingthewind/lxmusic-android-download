// 验证标签嵌入：mp3 用真实 ID3 解析，flac 用真实块结构解析
const path = require('path')
const fs = require('fs')
const os = require('os')
const Module = require('module')

const ROOT = path.resolve(__dirname, '../src')
const SRC = path.join(ROOT, 'src')

const results = []
const assert = (name, cond, extra) => {
  results.push([name, cond])
  console.log(`  ${cond ? 'PASS' : 'FAIL'}  ${name}${extra ? '  ' + extra : ''}`)
}

/* ── 用真实临时目录，直接读写二进制 ── */
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'tagtest-'))
const files = new Map()
const dirs = new Set()

const fakeFs = {
  existsFile: async p => files.has(p) || dirs.has(p),
  mkdir: async p => { dirs.add(p) },
  unlink: async p => { files.delete(p) },
  writeFile: async(p, data, enc) => {
    if (enc === 'base64') fs.writeFileSync(p, Buffer.from(data, 'base64'))
    else fs.writeFileSync(p, String(data))
  },
  readFile: async(p, enc) => {
    if (!fs.existsSync(p)) return undefined
    return enc === 'base64' ? fs.readFileSync(p).toString('base64') : fs.readFileSync(p, 'utf8')
  },
}

/* ── 构造一个最小但合法的 mp3（含 ID3 头 + 若干 MPEG 帧）── */
const makeMp3 = () => {
  // 一段静音 MPEG1 Layer3 帧头，重复若干次
  const frameHeader = Buffer.from([0xff, 0xfb, 0x90, 0x00])
  const frame = Buffer.concat([frameHeader, Buffer.alloc(413, 0)])
  return Buffer.concat([frame, frame, frame])
}

/* ── 构造一个最小但合法的 flac（fLaC + STREAMINFO + 音频数据）── */
const makeFlac = () => {
  const streamInfo = Buffer.alloc(34, 0)
  streamInfo.writeUInt16BE(4096, 0)   // min block size
  streamInfo.writeUInt16BE(4096, 2)   // max block size
  // last=1, type=0(STREAMINFO), len=34 —— 最后一个（也是唯一一个）metadata 块
  const header = Buffer.from([0x80, 0x00, 0x00, 34])
  // 音频帧数据（随便一段字节）
  const audio = Buffer.from([0xff, 0xf8, 0x69, 0x00, 0x11, 0x22, 0x33, 0x44])
  return Buffer.concat([Buffer.from('fLaC'), header, streamInfo, audio])
}

/* ── RNFS 桩：模拟分块读写，直接操作真实临时文件 ── */
const rnfs = {
  stat: async p => ({ size: fs.statSync(p).size }),
  read: async(p, length, position) => {
    const fd = fs.openSync(p, 'r')
    try {
      const buf = Buffer.alloc(length)
      const n = fs.readSync(fd, buf, 0, length, position)
      return buf.slice(0, n).toString('base64')
    } finally { fs.closeSync(fd) }
  },
  writeFile: async(p, data, enc) => {
    fs.writeFileSync(p, enc === 'base64' ? Buffer.from(data, 'base64') : String(data))
  },
  appendFile: async(p, data, enc) => {
    fs.appendFileSync(p, enc === 'base64' ? Buffer.from(data, 'base64') : String(data))
  },
  moveFile: async(from, to) => { fs.renameSync(from, to) },
  unlink: async p => { if (fs.existsSync(p)) fs.unlinkSync(p) },
}

const stubs = {
  '@/utils/fs': fakeFs,
  'react-native-fs': rnfs,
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
Module._load = function (request, parent, isMain) {
  if (request === 'react-native') return { NativeModules: { UtilsModule: { replaceTagFile: async(a,b) => fs.renameSync(a,b) } } }

  if (Object.prototype.hasOwnProperty.call(stubs, request)) return stubs[request]
  return origLoad.call(this, request, parent, isMain)
}
require('./hooks')

const { embedTags, isEmbedSupported } = require(path.join(SRC, 'core/download/tags.ts'))

/* ── 简易 ID3v2.3 解析，用于校验 mp3 结果 ── */
const parseId3 = buf => {
  if (buf.slice(0, 3).toString() !== 'ID3') return null
  const version = buf[3]
  const size = ((buf[6] & 0x7f) << 21) | ((buf[7] & 0x7f) << 14) | ((buf[8] & 0x7f) << 7) | (buf[9] & 0x7f)
  const tagEnd = 10 + size
  const frames = []
  let p = 10
  while (p + 10 <= tagEnd) {
    const id = buf.slice(p, p + 4).toString()
    if (!/^[A-Z0-9]{4}$/.test(id)) break
    const fsize = buf.readUInt32BE(p + 4)
    const body = buf.slice(p + 10, p + 10 + fsize)
    frames.push({ id, body })
    p += 10 + fsize
  }
  return { version, size, frames, tagEnd, audio: buf.slice(tagEnd) }
}

/* ── 简易 FLAC 块解析 ── */
const parseFlac = buf => {
  if (buf.slice(0, 4).toString() !== 'fLaC') return null
  const blocks = []
  let p = 4
  let isLast = false
  while (!isLast && p + 4 <= buf.length) {
    const h = buf[p]
    isLast = (h & 0x80) !== 0
    const type = h & 0x7f
    const len = (buf[p + 1] << 16) | (buf[p + 2] << 8) | buf[p + 3]
    blocks.push({ type, data: buf.slice(p + 4, p + 4 + len), isLast })
    p += 4 + len
  }
  return { blocks, audio: buf.slice(p) }
}

const COVER_JPEG = Buffer.concat([
  Buffer.from([0xff, 0xd8, 0xff, 0xe0]), // JPEG 魔数
  Buffer.from('fakejpegdata'),
  Buffer.from([0xff, 0xd9]),
])

;(async() => {
  console.log('== A. 格式支持判断 ==')
  assert('mp3 支持', isEmbedSupported('mp3') === true)
  assert('flac 支持', isEmbedSupported('flac') === true)
  assert('MP3 大写也支持', isEmbedSupported('MP3') === true)
  assert('wav 不支持', isEmbedSupported('wav') === false)
  assert('ape 不支持', isEmbedSupported('ape') === false)

  console.log('== B. mp3 嵌入标题/歌手/歌词/封面 ==')
  const mp3Path = path.join(tmp, 'a.mp3')
  const origMp3 = makeMp3()
  fs.writeFileSync(mp3Path, origMp3)

  await embedTags(mp3Path, 'mp3', {
    title: '晴天',
    artist: '周杰伦',
    lyric: '[00:00.00]故事的小黄花',
    cover: new Uint8Array(COVER_JPEG),
    coverMime: 'image/jpeg',
  })

  const taggedMp3 = fs.readFileSync(mp3Path)
  const id3 = parseId3(taggedMp3)
  assert('写入了 ID3 标签', id3 !== null)
  assert('ID3 版本为 2.3', id3 && id3.version === 3, `实际=${id3 && id3.version}`)

  const frameIds = id3 ? id3.frames.map(f => f.id) : []
  assert('含 TIT2 标题帧', frameIds.includes('TIT2'), frameIds.join(','))
  assert('含 TPE1 歌手帧', frameIds.includes('TPE1'))
  assert('含 USLT 歌词帧', frameIds.includes('USLT'))
  assert('含 APIC 封面帧', frameIds.includes('APIC'))

  // 标题内容（UTF-16 with BOM，首字节 0x01）
  const tit2 = id3 && id3.frames.find(f => f.id === 'TIT2')
  assert('标题帧 encoding=1(UTF-16)', tit2 && tit2.body[0] === 1, `实际=${tit2 && tit2.body[0]}`)
  const tit2Text = tit2 ? tit2.body.slice(1).toString('utf16le').replace(/^\uFEFF/, '') : ''
  assert('标题内容正确', tit2Text.includes('晴天'), JSON.stringify(tit2Text))

  // 歌词内容：browser-id3-writer 写 UTF-16LE + BOM，结构 ff fe(描述BOM) 00 00(描述NUL) ff fe(歌词BOM) + 歌词
  const uslt = id3 && id3.frames.find(f => f.id === 'USLT')
  assert('歌词帧 encoding=1(UTF-16)', uslt && uslt.body[0] === 1, `实际=${uslt && uslt.body[0]}`)
  assert('歌词语言为 chi', uslt && uslt.body.slice(1, 4).toString() === 'chi')
  // UTF-16 的 NUL 终止是两个连续 0 字节，从 encoding(1)+lang(3)=4 开始，跳过 BOM+描述+NUL+BOM
  let up = 4
  if (uslt && uslt.body[up] === 0xff && uslt.body[up + 1] === 0xfe) up += 2 // 描述 BOM
  while (up + 1 < uslt.body.length && !(uslt.body[up] === 0 && uslt.body[up + 1] === 0)) up += 2
  up += 2 // 描述 NUL 终止
  if (uslt && uslt.body[up] === 0xff && uslt.body[up + 1] === 0xfe) up += 2 // 歌词 BOM
  const usltText = uslt ? uslt.body.slice(up).toString('utf16le').replace(/\0+$/, '') : ''
  assert('歌词内容正确(UTF-16)', usltText.includes('故事的小黄花'),
    JSON.stringify(usltText.slice(0, 40)))

  // 封面：APIC body = enc(1) + mime\0 + type(1) + desc\0 + data
  const apic = id3 && id3.frames.find(f => f.id === 'APIC')
  let apicMime = ''
  let apicData = Buffer.alloc(0)
  if (apic) {
    const b = apic.body
    const mimeEnd = b.indexOf(0, 1)
    apicMime = b.slice(1, mimeEnd).toString()
    const typeByte = b[mimeEnd + 1]
    const descEnd = b.indexOf(0, mimeEnd + 2)
    apicData = b.slice(descEnd + 1)
    assert('封面类型为 3（正面）', typeByte === 3, `实际=${typeByte}`)
  }
  assert('封面 MIME 自动识别为 jpeg', apicMime === 'image/jpeg', apicMime)
  assert('封面数据完整', apicData.length === COVER_JPEG.length && apicData.equals(COVER_JPEG), `${apicData.length} vs ${COVER_JPEG.length}`)

  console.log('== C. mp3 音频数据未被破坏 ==')
  assert('原始音频数据保留', id3 && id3.audio.equals(origMp3), `${id3 && id3.audio.length} vs ${origMp3.length}`)

  console.log('== D. 重复嵌入不会累积旧标签 ==')
  await embedTags(mp3Path, 'mp3', {
    title: '晴天',
    artist: '周杰伦',
    lyric: '[00:00.00]故事的小黄花',
  })
  const again = parseId3(fs.readFileSync(mp3Path))
  const tit2Count = again ? again.frames.filter(f => f.id === 'TIT2').length : 0
  assert('TIT2 只有一个', tit2Count === 1, `实际=${tit2Count}`)
  assert('二次嵌入后音频仍完整', again && again.audio.equals(origMp3))

  console.log('== E. flac 嵌入 ==')
  const flacPath = path.join(tmp, 'b.flac')
  const origFlac = makeFlac()
  fs.writeFileSync(flacPath, origFlac)

  await embedTags(flacPath, 'flac', {
    title: '七里香',
    artist: '周杰伦',
    lyric: '[00:00.00]窗外的麻雀',
    cover: new Uint8Array(COVER_JPEG),
    coverMime: 'image/jpeg',
  })

  const taggedFlac = fs.readFileSync(flacPath)
  const flac = parseFlac(taggedFlac)
  assert('仍是合法 flac', flac !== null)
  const types = flac ? flac.blocks.map(b => b.type) : []
  assert('保留 STREAMINFO 块', types.includes(0), types.join(','))
  assert('含 VORBIS_COMMENT 块', types.includes(4))
  assert('含 PICTURE 块', types.includes(6))
  assert('STREAMINFO 紧跟 fLaC', types[0] === 0, types.join(','))
  assert('VORBIS_COMMENT 在 STREAMINFO 之后', types.indexOf(4) === 1, types.join(','))

  // 解析 Vorbis Comment
  const vc = flac && flac.blocks.find(b => b.type === 4)
  let comments = []
  if (vc) {
    const d = vc.data
    const vendorLen = d.readUInt32LE(0)
    const count = d.readUInt32LE(4 + vendorLen)
    let p = 8 + vendorLen
    for (let i = 0; i < count; i++) {
      const len = d.readUInt32LE(p)
      comments.push(d.slice(p + 4, p + 4 + len).toString('utf8'))
      p += 4 + len
    }
  }
  assert('含 TITLE', comments.some(c => c.startsWith('TITLE=') && c.includes('七里香')), JSON.stringify(comments.filter(c=>c.startsWith('TITLE'))))
  assert('含 ARTIST', comments.some(c => c.startsWith('ARTIST=') && c.includes('周杰伦')))
  assert('含 LYRICS', comments.some(c => c.startsWith('LYRICS=') && c.includes('窗外的麻雀')))

  // 解析 PICTURE
  const pic = flac && flac.blocks.find(b => b.type === 6)
  let picMime = ''
  let picData = Buffer.alloc(0)
  if (pic) {
    const d = pic.data
    const mimeLen = d.readUInt32BE(4)
    picMime = d.slice(8, 8 + mimeLen).toString()
    const descLen = d.readUInt32BE(8 + mimeLen)
    const dataLenPos = 8 + mimeLen + 4 + descLen + 16
    const dataLen = d.readUInt32BE(dataLenPos)
    picData = d.slice(dataLenPos + 4, dataLenPos + 4 + dataLen)
  }
  assert('PICTURE MIME 为 jpeg', picMime === 'image/jpeg', picMime)
  assert('PICTURE 数据完整', picData.length === COVER_JPEG.length && picData.equals(COVER_JPEG), `${picData.length}`)

  console.log('== F. flac 音频数据未被破坏 ==')
  const origAudio = origFlac.slice(4 + 4 + 34)
  assert('音频帧保留', flac && flac.audio.equals(origAudio), `${flac && flac.audio.length} vs ${origAudio.length}`)

  console.log('== G. flac 重复嵌入 ==')
  await embedTags(flacPath, 'flac', {
    title: '七里香',
    artist: '周杰伦',
    lyric: '[00:00.00]窗外的麻雀',
  })
  const flac2 = parseFlac(fs.readFileSync(flacPath))
  const t2 = flac2 ? flac2.blocks.filter(b => b.type === 4).length : 0
  const p2 = flac2 ? flac2.blocks.filter(b => b.type === 6).length : 0
  assert('VORBIS_COMMENT 只有一个', t2 === 1, `实际=${t2}`)
  assert('无新封面时保留旧 PICTURE', p2 === 1, `实际=${p2}`)
  assert('二次嵌入后音频仍完整', flac2 && flac2.audio.equals(origAudio))

  console.log('== H2. CJK 多语言歌词/元数据不乱码 ==')
  const cjkCases = [
    { name: '中文', title: '晴天', artist: '周杰伦', lyric: '[00:00.00]故事的小黄花\n[00:04.00]从出生那年就飘着' },
    { name: '日文', title: '残酷な天使のテーゼ', artist: '高橋洋子', lyric: '[00:00.00]蒼い風がいま\n[00:05.00]胸のドアを叩いても' },
    { name: '韩文', title: '노래', artist: '가수', lyric: '[00:00.00]노래 가사입니다\n[00:05.00]한글 테스트' },
  ]
  for (const c of cjkCases) {
    const p = path.join(tmp, `cjk-${c.name}.mp3`)
    fs.writeFileSync(p, makeMp3())
    await embedTags(p, 'mp3', { title: c.title, artist: c.artist, lyric: c.lyric })
    const parsed = parseId3(fs.readFileSync(p))
    const t = parsed.frames.find(f => f.id === 'TIT2')
    const a = parsed.frames.find(f => f.id === 'TPE1')
    const u = parsed.frames.find(f => f.id === 'USLT')
    const utf16 = b => b.slice(1).toString('utf16le').replace(/^\uFEFF/, '').replace(/\0+$/, '')
    const titleText = t ? utf16(t.body) : ''
    const artistText = a ? utf16(a.body) : ''
    let q = 4
    if (u) {
      if (u.body[q] === 0xff && u.body[q + 1] === 0xfe) q += 2
      while (q + 1 < u.body.length && !(u.body[q] === 0 && u.body[q + 1] === 0)) q += 2
      q += 2
      if (u.body[q] === 0xff && u.body[q + 1] === 0xfe) q += 2
    }
    const lyricText = u ? u.body.slice(q).toString('utf16le').replace(/\0+$/, '') : ''
    assert(`${c.name} 标题不乱码`, titleText === c.title, JSON.stringify(titleText))
    assert(`${c.name} 歌手不乱码`, artistText === c.artist, JSON.stringify(artistText))
    assert(`${c.name} 歌词不乱码`, lyricText === c.lyric, JSON.stringify(lyricText.slice(0, 30)))
    assert(`${c.name} 全部帧 UTF-16`, [t, a, u].every(f => f && f.body[0] === 1))
  }

  console.log('== H. 非法输入 ==')
  let threw = false
  try {
    fs.writeFileSync(path.join(tmp, 'bad.flac'), Buffer.from('NOTFLAC'))
    await embedTags(path.join(tmp, 'bad.flac'), 'flac', { title: 'x', artist: 'y' })
  } catch (e) { threw = true }
  assert('非 flac 文件抛错', threw)

  threw = false
  try {
    await embedTags(mp3Path, 'wav', { title: 'x', artist: 'y' })
  } catch (e) { threw = true }
  assert('不支持的格式抛错', threw)

  console.log('== I. 大文件分块拷贝（OOM 场景回归）==')
  // 构造一个音频数据 > HEAD_SIZE(1MB) 的 flac，模拟 ~几 MB 的歌
  const bigAudio = Buffer.alloc(6 * 1024 * 1024 + 12345) // 6MB+，超过 2MB 分块，验证多块拷贝
  for (let i = 0; i < bigAudio.length; i++) bigAudio[i] = i & 0xff // 可校验的规律数据
  const si = Buffer.alloc(34, 0)
  const bigFlac = Buffer.concat([
    Buffer.from('fLaC'),
    Buffer.from([0x80, 0, 0, 34]), // STREAMINFO, last
    si,
    bigAudio,
  ])
  const bigPath = path.join(tmp, 'big.flac')
  fs.writeFileSync(bigPath, bigFlac)

  // spy: 记录每次 RNFS.read 请求的 length，确认从不超过 CHUNK_SIZE(2MB)
  const readLens = []
  const origRead = rnfs.read
  rnfs.read = async(p, length, position) => {
    readLens.push(length)
    return origRead(p, length, position)
  }

  await embedTags(bigPath, 'flac', {
    title: '大文件',
    artist: '测试',
    lyric: '[00:00.00]分块拷贝',
  })

  const maxRead = Math.max(...readLens)
  assert('每次 read 请求 <= 默认20MB', maxRead <= 20 * 1024 * 1024, `最大=${maxRead}`)
  assert('分块数已减少（加速）', readLens.length >= 3 && readLens.length <= 5, `次数=${readLens.length}`)

  const bigOut = fs.readFileSync(bigPath)
  const bigParsed = parseFlac(bigOut)
  assert('大文件仍是合法 flac', bigParsed !== null)
  assert('大文件音频数据完全保真', bigParsed && bigParsed.audio.equals(bigAudio),
    `${bigParsed && bigParsed.audio.length} vs ${bigAudio.length}`)
  rnfs.read = origRead

  // MP3 大文件同样验证
  const bigMp3Audio = Buffer.alloc(5 * 1024 * 1024 + 777)
  for (let i = 0; i < bigMp3Audio.length; i++) bigMp3Audio[i] = (i * 7) & 0xff
  const bigMp3Path = path.join(tmp, 'big.mp3')
  fs.writeFileSync(bigMp3Path, bigMp3Audio)
  await embedTags(bigMp3Path, 'mp3', { title: '大文件', artist: '测试' })
  const bigMp3Out = fs.readFileSync(bigMp3Path)
  const bigMp3Parsed = parseId3(bigMp3Out)
  assert('大 mp3 音频数据完全保真', bigMp3Parsed && bigMp3Parsed.audio.equals(bigMp3Audio),
    `${bigMp3Parsed && bigMp3Parsed.audio.length} vs ${bigMp3Audio.length}`)

  fs.rmSync(tmp, { recursive: true, force: true })

  const failed = results.filter(([, c]) => !c)
  console.log(`\n${failed.length ? 'FAILED ' + failed.length : 'ALL PASS'} (${results.length} 项)`)
  process.exit(failed.length ? 1 : 0)
})().catch(err => {
  console.error('测试异常:', err)
  process.exit(1)
})
