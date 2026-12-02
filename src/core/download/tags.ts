import { ID3Writer } from 'browser-id3-writer'
import RNFS from 'react-native-fs'
import { fromByteArray, toByteArray, byteLength } from 'react-native-quick-base64'
import settingState from '@/store/setting/state'
import { chunkSizeBytes } from './chunkSize'

/**
 * 音频标签嵌入（流式，低内存）
 *
 * mp3: 用 browser-id3-writer 生成 ID3v2.3 标签（TIT2/TPE1/APIC/USLT）
 * flac: 手工生成 Vorbis Comment 块与 PICTURE 块
 *
 * 关键：不能在 native 层用 FileSystem.readFile(path, 'base64') 读整个文件——
 * 一首 ~80MB 的 FLAC 会一次性分配 107MB 字符串，在手机 ~68MB 可用堆下直接 OOM，
 * 且异常发生在 native 线程池，JS try/catch 抓不到。这里改为：
 *   1) 只读取文件头部（metadata 区，通常 < 64KB）到内存并解析
 *   2) 生成新的头部标签字节
 *   3) 建临时文件，先写新标签，再把原文件的音频部分按 CHUNK_SIZE 分块拷贝过去
 *   4) moveFile 原子替换，中途失败则删除临时文件、原文件保持完好
 *
 * base64 编解码统一用 react-native-quick-base64 的 native 实现（fromByteArray/toByteArray），
 * 与未分块的旧版完全一致——旧版已验证中文歌词不乱码。切勿改回手写 JS base64：
 * 手写实现对 header 里含 0x00 的 ID3/Vorbis 字节编码有误，会造成中文/日文/韩文乱码。
 */

/** 头部读取上限：足以容纳所有 metadata 块（含大封面），且内存可控 */
const HEAD_SIZE = 1024 * 1024 // 1MB
/** 每次文件处理开始时读取设置，处理中不改变块大小。默认 20 MiB（中等档）。 */
const getChunkSize = () => chunkSizeBytes(settingState.setting['download.chunkSize'])

export interface EmbedOptions {
  title: string
  artist: string
  /** 原始 LRC 文本，含时间轴 */
  lyric?: string
  /** 封面二进制数据 */
  cover?: Uint8Array
  /** 封面 MIME 类型，如 image/jpeg */
  coverMime?: string
}

/* ─────────────────────────── 流式 IO ─────────────────────────── */

/** 分块读取指定区间为字节数组（避免一次性把整文件转 base64） */
const readRange = async(path: string, position: number, length: number) => {
  const out: Uint8Array[] = []
  const chunkSize = getChunkSize()
  let read = 0
  while (read < length) {
    const size = Math.min(chunkSize, length - read)
    const base64 = await RNFS.read(path, size, position + read, 'base64')
    if (!base64) throw new Error('Unexpected end of file while reading metadata')
    const bytes = toByteArray(base64)
    if (!bytes.length) throw new Error('Empty metadata read')
    out.push(bytes)
    read += bytes.length
  }
  return concatBytes(out)
}

/** 只读文件头部，用于解析 metadata */
const readHead = async(path: string) => {
  const { size } = await RNFS.stat(path)
  return readRange(path, 0, Math.min(HEAD_SIZE, size))
}

/**
 * 用临时文件原子替换：先写新头部，再分块拷贝 [audioOffset, fileSize) 的音频数据
 * 中途任何异常都会清理临时文件，原文件不受影响
 */
const replaceWithNewHeader = async(
  path: string,
  header: Uint8Array,
  audioOffset: number,
  fileSize: number,
) => {
  const tmpPath = `${path}.tagtmp${Date.now()}`
  const chunkSize = getChunkSize()
  try {
    // header 用 native base64 编码（nativebase64header 标记），和未分块旧版一致——这是中文歌词不乱码的关键
    await RNFS.writeFile(tmpPath, fromByteArray(header), 'base64')
    let pos = audioOffset
    while (pos < fileSize) {
      const size = Math.min(chunkSize, fileSize - pos)
      const base64 = await RNFS.read(path, size, pos, 'base64')
      if (!base64) throw new Error('Unexpected end of audio while copying')
      // native RNFS.read 的 inputStream.read(buffer,0,length) 不保证读满，
      // 用 byteLength 得到实际读取字节数；但 base64 字符串本身是完整的，直接原样追加即可
      const bytesRead = byteLength(base64)
      if (!bytesRead || bytesRead > size) throw new Error('Invalid audio chunk length')
      await RNFS.appendFile(tmpPath, base64, 'base64')
      pos += bytesRead
    }
    if (pos !== fileSize) throw new Error('Incomplete audio copy')
    const expectedSize = header.length + fileSize - audioOffset
    const { size: actualSize } = await RNFS.stat(tmpPath)
    if (Number(actualSize) !== expectedSize) throw new Error('Temporary audio file size mismatch')
    await RNFS.moveFile(tmpPath, path)
  } catch (err) {
    // 清理临时文件，原文件保持完好
    try { await RNFS.unlink(tmpPath) } catch (_) { /* ignore */ }
    throw err
  }
}

/* ─────────────────────────── mp3 ─────────────────────────── */

/** 解析已有 ID3v2 标签的总字节数（含 10 字节头），无标签返回 0 */
const getId3TagSize = (data: Uint8Array) => {
  if (data.length < 10) return 0
  if (data[0] !== 0x49 || data[1] !== 0x44 || data[2] !== 0x33) return 0 // 'ID3'
  if (data[3] > 4 || data[4] > 255) return 0 // 版本合法性粗校验
  const size = ((data[6] & 0x7f) << 21) | ((data[7] & 0x7f) << 14) | ((data[8] & 0x7f) << 7) | (data[9] & 0x7f)
  return 10 + size
}

const embedMp3 = async(path: string, options: EmbedOptions) => {
  const { size: fileSize } = await RNFS.stat(path)
  const head = await readHead(path)
  const audioOffset = getId3TagSize(head)

  // 生成纯 ID3 标签：传空 buffer，addTag() 只返回标签字节（含 padding）
  const writer = new ID3Writer(new ArrayBuffer(0))

  if (options.title) writer.setFrame('TIT2', options.title)
  // TPE1 要求字符串数组
  if (options.artist) writer.setFrame('TPE1', [options.artist])
  if (options.lyric) {
    writer.setFrame('USLT', {
      description: '',
      language: 'chi',
      lyrics: options.lyric,
    })
  }
  if (options.cover && options.cover.length) {
    const coverBuffer = options.cover.buffer.slice(
      options.cover.byteOffset,
      options.cover.byteOffset + options.cover.byteLength,
    ) as ArrayBuffer
    writer.setFrame('APIC', {
      // 3 = CoverFront（正面封面）
      type: 3 as any,
      data: coverBuffer,
      description: '',
      useUnicodeEncoding: false,
    })
  }

  const tagBytes = new Uint8Array(writer.addTag())
  await replaceWithNewHeader(path, tagBytes, audioOffset, fileSize)
}

/* ─────────────────────────── flac ─────────────────────────── */

const FLAC_MAGIC = 'fLaC'
const BLOCK_STREAMINFO = 0
const BLOCK_VORBIS_COMMENT = 4
const BLOCK_PICTURE = 6

interface FlacBlock {
  type: number
  /** 是否最后一个 metadata block */
  isLast: boolean
  data: Uint8Array
}

const readUint32BE = (b: Uint8Array, o: number) =>
  ((b[o] << 24) >>> 0) + (b[o + 1] << 16) + (b[o + 2] << 8) + b[o + 3]

const readUint32LE = (b: Uint8Array, o: number) =>
  (b[o]) + (b[o + 1] << 8) + (b[o + 2] << 16) + ((b[o + 3] << 24) >>> 0)

const readUint24BE = (b: Uint8Array, o: number) => (b[o] << 16) + (b[o + 1] << 8) + b[o + 2]

const writeUint32LE = (b: Uint8Array, o: number, v: number) => {
  b[o] = v & 0xff
  b[o + 1] = (v >>> 8) & 0xff
  b[o + 2] = (v >>> 16) & 0xff
  b[o + 3] = (v >>> 24) & 0xff
}

const writeUint32BE = (b: Uint8Array, o: number, v: number) => {
  b[o] = (v >>> 24) & 0xff
  b[o + 1] = (v >>> 16) & 0xff
  b[o + 2] = (v >>> 8) & 0xff
  b[o + 3] = v & 0xff
}

const utf8Encode = (str: string) => {
  if (typeof TextEncoder !== 'undefined') return new TextEncoder().encode(str)
  // RN 环境兜底
  const bytes: number[] = []
  for (let i = 0; i < str.length; i++) {
    let c = str.charCodeAt(i)
    if (c < 0x80) bytes.push(c)
    else if (c < 0x800) {
      bytes.push(0xc0 | (c >> 6), 0x80 | (c & 0x3f))
    } else if (c >= 0xd800 && c <= 0xdbff) {
      const c2 = str.charCodeAt(++i)
      c = 0x10000 + ((c & 0x3ff) << 10) + (c2 & 0x3ff)
      bytes.push(0xf0 | (c >> 18), 0x80 | ((c >> 12) & 0x3f), 0x80 | ((c >> 6) & 0x3f), 0x80 | (c & 0x3f))
    } else {
      // 三字节 UTF-8：第 2 字节必须 & 0x3f 掩码，否则 c>>6 的高位会污染字节，
      // 导致真机 Hermes（无 TextEncoder，走此兜底）中文歌词写进文件后乱码。
      bytes.push(0xe0 | (c >> 12), 0x80 | ((c >> 6) & 0x3f), 0x80 | (c & 0x3f))
    }
  }
  return new Uint8Array(bytes)
}

const utf8Decode = (bytes: Uint8Array) => {
  if (typeof TextDecoder !== 'undefined') return new TextDecoder().decode(bytes)
  let out = ''
  for (let i = 0; i < bytes.length;) {
    const b = bytes[i]
    if (b < 0x80) { out += String.fromCharCode(b); i++ }
    else if (b < 0xe0) { out += String.fromCharCode(((b & 0x1f) << 6) | (bytes[i + 1] & 0x3f)); i += 2 }
    else if (b < 0xf0) {
      out += String.fromCharCode(((b & 0x0f) << 12) | ((bytes[i + 1] & 0x3f) << 6) | (bytes[i + 2] & 0x3f))
      i += 3
    } else {
      const cp = ((b & 0x07) << 18) | ((bytes[i + 1] & 0x3f) << 12) | ((bytes[i + 2] & 0x3f) << 6) | (bytes[i + 3] & 0x3f)
      out += String.fromCodePoint(cp)
      i += 4
    }
  }
  return out
}

const concatBytes = (parts: Uint8Array[]) => {
  let len = 0
  for (const p of parts) len += p.length
  const out = new Uint8Array(len)
  let off = 0
  for (const p of parts) {
    out.set(p, off)
    off += p.length
  }
  return out
}

/**
 * 解析 FLAC 的 metadata block 链
 * 返回所有块与音频数据起始偏移
 */
const parseFlacBlocks = (data: Uint8Array) => {
  // 校验 "fLaC"
  if (
    data[0] !== 0x66 || data[1] !== 0x4c ||
    data[2] !== 0x61 || data[3] !== 0x43
  ) {
    throw new Error('not a flac file')
  }

  const blocks: FlacBlock[] = []
  let offset = 4
  let isLast = false
  while (!isLast && offset + 4 <= data.length) {
    const header = data[offset]
    isLast = (header & 0x80) !== 0
    const type = header & 0x7f
    const length = readUint24BE(data, offset + 1)
    const start = offset + 4
    // 防止损坏文件的块长度越界，导致把音频数据误当作 metadata 块
    if (start + length > data.length) throw new Error('Incomplete FLAC metadata block')
    blocks.push({
      type,
      isLast,
      data: data.subarray(start, start + length),
    })
    offset = start + length
  }

  if (!isLast || !blocks.length || blocks[0].type !== 0 || blocks[0].data.length !== 34) {
    throw new Error('Invalid or incomplete FLAC metadata chain')
  }
  return { blocks, audioOffset: offset }
}

/**
 * 构造 Vorbis Comment 块数据
 * 格式：vendorLength(4LE) + vendor + count(4LE) + 每条 [length(4LE) + "KEY=value"]
 */
const buildVorbisComment = (existing: Uint8Array | null, fields: [string, string][]) => {
  let vendor: Uint8Array<ArrayBufferLike> = utf8Encode('lx-music-mobile')
  const kept: Uint8Array[] = []

  if (existing && existing.length) {
    const vendorLen = readUint32LE(existing, 0)
    vendor = existing.subarray(4, 4 + vendorLen)
    if (4 + vendorLen + 4 > existing.length) {
      // 损坏数据兜底
    } else {
      const count = readUint32LE(existing, 4 + vendorLen)
      let p = 8 + vendorLen
      for (let i = 0; i < count && p + 4 <= existing.length; i++) {
        const len = readUint32LE(existing, p)
        if (p + 4 + len > existing.length) break
        const comment = existing.subarray(p + 4, p + 4 + len)
        p += 4 + len
        const eq = comment.indexOf(0x3d) // '='
        const key = eq > 0 ? utf8Decode(comment.subarray(0, eq)).toUpperCase() : ''
        // 保留除 TITLE/ARTIST/LYRICS 之外的其他字段（如 ALBUM、DATE）
        const replacedKeys = fields.map(([name]) => name)
        if (replacedKeys.includes('LYRICS')) replacedKeys.push('UNSYNCEDLYRICS')
        if (key && !replacedKeys.includes(key)) {
          kept.push(comment)
        }
      }
    }
  }

  const comments: Uint8Array[] = kept.slice()
  for (const [k, v] of fields) {
    if (!v) continue
    comments.push(utf8Encode(`${k}=${v}`))
  }

  const parts: Uint8Array[] = []
  const vendorLenBuf = new Uint8Array(4)
  writeUint32LE(vendorLenBuf, 0, vendor.length)
  parts.push(vendorLenBuf, vendor)

  const countBuf = new Uint8Array(4)
  writeUint32LE(countBuf, 0, comments.length)
  parts.push(countBuf)

  for (const c of comments) {
    const lenBuf = new Uint8Array(4)
    writeUint32LE(lenBuf, 0, c.length)
    parts.push(lenBuf, c)
  }

  return concatBytes(parts)
}

/**
 * 构造 FLAC PICTURE 块数据
 * 格式：type(4BE) + mimeLen(4BE) + mime + descLen(4BE) + desc + w(4BE) + h(4BE) + depth(4BE) + colors(4BE) + dataLen(4BE) + data
 */
const buildPictureBlock = (cover: Uint8Array, mime: string) => {
  const mimeBytes = utf8Encode(mime)
  const descBytes = utf8Encode('')
  const header = new Uint8Array(4 + 4 + mimeBytes.length + 4 + descBytes.length + 16 + 4)
  let p = 0
  writeUint32BE(header, p, 3); p += 4        // picture type: front cover
  writeUint32BE(header, p, mimeBytes.length); p += 4
  header.set(mimeBytes, p); p += mimeBytes.length
  writeUint32BE(header, p, descBytes.length); p += 4
  header.set(descBytes, p); p += descBytes.length
  writeUint32BE(header, p, 0); p += 4        // width 未知
  writeUint32BE(header, p, 0); p += 4        // height 未知
  writeUint32BE(header, p, 0); p += 4        // color depth 未知
  writeUint32BE(header, p, 0); p += 4        // colors 未知
  writeUint32BE(header, p, cover.length); p += 4
  return concatBytes([header, cover])
}

/** 按 metadata 块声明长度读完整头部，不能把 1 MiB 截断点误当音频起点。 */
const readFlacMetadata = async(path: string, fileSize: number) => {
  const parts = [await readRange(path, 0, 4)]
  if (String.fromCharCode(...parts[0]) !== 'fLaC') throw new Error('not a flac file')
  let pos = 4
  let last = false
  while (!last) {
    if (pos + 4 > fileSize) throw new Error('Incomplete FLAC metadata header')
    const header = await readRange(path, pos, 4)
    const length = readUint24BE(header, 1)
    last = (header[0] & 0x80) !== 0
    if (pos + 4 + length > fileSize) throw new Error('FLAC metadata exceeds file size')
    // 异常/超大 metadata 拒绝处理，保持原文件，防止无界内存分配。
    if (pos + 4 + length > 64 * 1024 * 1024) throw new Error('FLAC metadata exceeds 64 MiB limit')
    parts.push(header, await readRange(path, pos + 4, length))
    pos += 4 + length
  }
  return concatBytes(parts)
}

const embedFlac = async(path: string, options: EmbedOptions) => {
  const { size: fileSize } = await RNFS.stat(path)
  const head = await readFlacMetadata(path, Number(fileSize))
  const { blocks, audioOffset } = parseFlacBlocks(head)

  // 提取已有的 Vorbis Comment
  const vorbisBlock = blocks.find(b => b.type === BLOCK_VORBIS_COMMENT)
  const fields: [string, string][] = [
    ['TITLE', options.title],
    ['ARTIST', options.artist],
  ]
  if (options.lyric) fields.push(['LYRICS', options.lyric])
  const vorbisData = buildVorbisComment(vorbisBlock ? vorbisBlock.data : null, fields)

  // 组装新块列表：保留 STREAMINFO 与其他未知块，替换/新增 VORBIS_COMMENT、PICTURE
  const newBlocks: { type: number, data: Uint8Array }[] = []
  let vorbisInserted = false

  for (const block of blocks) {
    if (block.type === BLOCK_VORBIS_COMMENT) {
      if (!vorbisInserted) {
        newBlocks.push({ type: BLOCK_VORBIS_COMMENT, data: vorbisData })
        vorbisInserted = true
      }
      continue
    }
    if (block.type === BLOCK_PICTURE && options.cover?.length) {
      // 只有取得新封面时才替换；仅嵌歌词或封面获取失败时保留旧封面。
      continue
    }
    newBlocks.push({ type: block.type, data: block.data })
  }

  if (!vorbisInserted) {
    // VORBIS_COMMENT 必须紧跟 STREAMINFO 之后
    newBlocks.splice(1, 0, { type: BLOCK_VORBIS_COMMENT, data: vorbisData })
  }
  if (options.cover && options.cover.length) {
    newBlocks.push({ type: BLOCK_PICTURE, data: buildPictureBlock(options.cover, options.coverMime || 'image/jpeg') })
  }

  // 序列化头部：fLaC + 各块头（type + 24bit 长度 + last 标志）
  const parts: Uint8Array[] = [utf8Encode(FLAC_MAGIC)]
  newBlocks.forEach((block, index) => {
    const isLast = index === newBlocks.length - 1
    const header = new Uint8Array(4)
    header[0] = block.type | (isLast ? 0x80 : 0)
    const len = block.data.length
    header[1] = (len >>> 16) & 0xff
    header[2] = (len >>> 8) & 0xff
    header[3] = len & 0xff
    parts.push(header, block.data)
  })

  const newHeader = concatBytes(parts)
  // 音频数据不进内存，直接分块从原文件搬到临时文件
  await replaceWithNewHeader(path, newHeader, audioOffset, fileSize)
}

/* ─────────────────────────── 入口 ─────────────────────────── */

/**
 * 把封面与歌词写入音频文件标签
 * @param path 音频文件路径
 * @param ext 扩展名（mp3 / flac）
 * @param options 标签内容
 */
export const embedTags = async(path: string, ext: string, options: EmbedOptions) => {
  const lower = ext.toLowerCase()
  if (lower === 'mp3') {
    await embedMp3(path, options)
    return
  }
  if (lower === 'flac') {
    await embedFlac(path, options)
    return
  }
  throw new Error(`unsupported format: ${ext}`)
}

export const isEmbedSupported = (ext: string) => ['mp3', 'flac'].includes(ext.toLowerCase())
