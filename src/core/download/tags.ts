import { ID3Writer } from 'browser-id3-writer'
import RNFS from 'react-native-fs'
import { NativeModules } from 'react-native'
import { fromByteArray, toByteArray, byteLength } from 'react-native-quick-base64'
import settingState from '@/store/setting/state'
import { chunkSizeBytes } from './chunkSize'
import type { DownloadMetadata } from './metadata'

/**
 * 音频标签嵌入（流式，低内存）
 *
 * mp3: 保留已有 ID3v2.3/v2.4 帧，仅用 browser-id3-writer 生成指定替换帧
 * flac: 手工生成 Vorbis Comment 块与 PICTURE 块
 *
 * 关键：不能在 native 层用 FileSystem.readFile(path, 'base64') 读整个文件——
 * 一首 ~80MB 的 FLAC 会一次性分配 107MB 字符串，在手机 ~68MB 可用堆下直接 OOM，
 * 且异常发生在 native 线程池，JS try/catch 抓不到。这里改为：
 *   1) 只读取文件头部（metadata 区，通常 < 64KB）到内存并解析
 *   2) 生成新的头部标签字节
 *   3) 建临时文件，先写新标签，再把原文件的音频部分按 CHUNK_SIZE 分块拷贝过去
 *   4) UtilsModule 严格同目录 rename 替换，绝不调用 RNFS.moveFile 的 copy fallback
 *
 * base64 编解码统一用 react-native-quick-base64 的 native 实现（fromByteArray/toByteArray），
 * 与未分块的旧版完全一致——旧版已验证中文歌词不乱码。切勿改回手写 JS base64：
 * 手写实现对 header 里含 0x00 的 ID3/Vorbis 字节编码有误，会造成中文/日文/韩文乱码。
 */

/** 每次文件处理开始时读取设置，处理中不改变块大小。默认 20 MiB（中等档）。 */
const getChunkSize = () => chunkSizeBytes(settingState.setting['download.chunkSize'])

export interface EmbedOptions extends DownloadMetadata {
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
    if (!bytes.length || bytes.length > size) throw new Error('Invalid metadata read length')
    out.push(bytes)
    read += bytes.length
  }
  return concatBytes(out)
}

/**
 * 用临时文件原子替换：先写新头部，再分块拷贝 [audioOffset, fileSize) 的音频数据
 * 写入阶段失败清理不完整临时文件；提交阶段失败保留完整临时文件与原件
 */
const replaceWithNewHeader = async(
  path: string,
  header: Uint8Array,
  audioOffset: number,
  fileSize: number,
) => {
  if (!Number.isSafeInteger(fileSize) || !Number.isSafeInteger(audioOffset) || audioOffset < 0 || audioOffset > fileSize) {
    throw new Error('Invalid audio offset or file size')
  }
  const atomicReplace = NativeModules.UtilsModule?.replaceTagFile
  if (typeof atomicReplace !== 'function') throw new Error('Native strict tag replacement unavailable')
  const tmpPath = `${path}.tagtmp${Date.now()}-${Math.random().toString(36).slice(2)}`
  let complete = false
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
    complete = true
    await atomicReplace(tmpPath, path)
  } catch (err) {
    // A failed/ambiguous commit must never delete the only complete replacement.
    if (!complete) {
      try { await RNFS.unlink(tmpPath) } catch (_) { /* ignore */ }
    } else {
      throw new Error(`Tag replacement failed or unacknowledged; recover original/replacement at ${path} or ${tmpPath}; ${String(err)}`)
    }
    throw err
  }
}

/* ─────────────────────────── mp3 ─────────────────────────── */

/** Strict parsing: keep raw frames in their original version, never reinterpret text. */
const syncSafe = (b: Uint8Array, p: number) => {
  if (p + 4 > b.length || (b[p] | b[p + 1] | b[p + 2] | b[p + 3]) & 0x80) throw new Error('Invalid ID3 synchsafe size')
  return b[p] * 0x200000 + b[p + 1] * 0x4000 + b[p + 2] * 0x80 + b[p + 3]
}

const writeSyncSafe = (b: Uint8Array, p: number, size: number) => {
  b[p] = (size >>> 21) & 0x7f
  b[p + 1] = (size >>> 14) & 0x7f
  b[p + 2] = (size >>> 7) & 0x7f
  b[p + 3] = size & 0x7f
}

const id3Frames = (data: Uint8Array, version: number) => {
  const frames: Array<{ id: string, bytes: Uint8Array }> = []
  let pos = 10
  while (pos < data.length) {
    if (!data[pos]) {
      if (data.subarray(pos).some(b => b !== 0)) throw new Error('Invalid ID3 padding')
      break
    }
    if (pos + 10 > data.length) throw new Error('Truncated ID3 frame header')
    const id = String.fromCharCode(...data.subarray(pos, pos + 4))
    if (!/^[A-Z0-9]{4}$/.test(id)) throw new Error('Invalid ID3 frame identifier')
    const size = version === 4 ? syncSafe(data, pos + 4) : readUint32BE(data, pos + 4)
    if (!size || pos + 10 + size > data.length) throw new Error('Invalid ID3 frame size')
    frames.push({ id, bytes: data.subarray(pos, pos + 10 + size) })
    pos += 10 + size
  }
  return frames
}

const readId3 = async(path: string, fileSize: number) => {
  const head = await readRange(path, 0, Math.min(10, fileSize))
  if (String.fromCharCode(...head.subarray(0, 3)) !== 'ID3') {
    return { version: 3, audioOffset: 0, frames: [] as ReturnType<typeof id3Frames> }
  }
  if (head.length !== 10 || ![3, 4].includes(head[3]) || head[4] !== 0) throw new Error('Unsupported or truncated ID3 header')
  // Unsynchronisation, extended headers (including CRC), experimental tags and
  // footers need version-specific rewriting. Fail closed rather than lose frames.
  if (head[5] !== 0) throw new Error('Unsupported ID3 header flags')
  const audioOffset = 10 + syncSafe(head, 6)
  if (audioOffset > fileSize || audioOffset > 64 * 1024 * 1024) throw new Error('ID3 metadata exceeds file size or 64 MiB limit')
  const data = await readRange(path, 0, audioOffset)
  return { version: head[3], audioOffset, frames: id3Frames(data, head[3]) }
}

// 帧有分组/压缩/加密/unsync 等标志时不猜测 payload；原样保留。
const apicType = (bytes: Uint8Array): number | undefined => {
  if (bytes[8] || bytes[9]) return undefined
  const data = bytes.subarray(10)
  if (data.length < 4 || data[0] > 3) return undefined
  const mimeEnd = data.indexOf(0, 1)
  if (mimeEnd < 2 || mimeEnd + 2 >= data.length) return undefined
  const type = data[mimeEnd + 1]
  const start = mimeEnd + 2
  if (data[0] === 0 || data[0] === 3) {
    const end = data.indexOf(0, start)
    if (end < 0 || end + 1 >= data.length) return undefined
  } else {
    let end = start
    while (end + 1 < data.length && (data[end] || data[end + 1])) end += 2
    if (end + 2 >= data.length) return undefined
  }
  return type
}

const cleanText = (value: unknown) => typeof value === 'string' && value.trim() ? value.trim() : undefined
const positiveNumber = (value: unknown): number | undefined => typeof value === 'number' && Number.isSafeInteger(value) && value > 0 ? value : undefined
const numbered = (number: unknown, total: unknown, previous?: string) => {
  const parts = previous?.split('/') ?? []
  const oldNumber = parts[0] && /^\d+$/.test(parts[0]) ? positiveNumber(Number(parts[0])) : undefined
  const oldTotal = parts[1] && /^\d+$/.test(parts[1]) ? positiveNumber(Number(parts[1])) : undefined
  const n = positiveNumber(number) ?? oldNumber
  const t = positiveNumber(total) ?? oldTotal
  if (!positiveNumber(number) && !positiveNumber(total)) return undefined
  return n ? `${n}${t && t >= n ? `/${t}` : ''}` : undefined
}
const readTextFrame = (frame: Uint8Array | undefined) => {
  if (!frame || frame[8] || frame[9]) return undefined
  const data = frame.subarray(10)
  if (data[0] === 0 || data[0] === 3) return String.fromCharCode(...data.subarray(1, Math.min(data.length, 80))).replace(/\0+$/, '')
  if (data[0] === 1 && data.length >= 3 && ((data[1] === 0xff && data[2] === 0xfe) || (data[1] === 0xfe && data[2] === 0xff))) {
    const little = data[1] === 0xff
    let value = ''
    for (let i = 3; i + 1 < Math.min(data.length, 160); i += 2) value += String.fromCharCode(little ? data[i] | data[i + 1] << 8 : data[i] << 8 | data[i + 1])
    return value.replace(/\0+$/, '')
  }
  return undefined
}
const validDate = (value: unknown) => {
  const date = cleanText(value)
  if (!date || !/^\d{4}(?:-\d{2}(?:-\d{2})?)?$/.test(date)) return undefined
  const [year, month = 1, day = 1] = date.split('-').map(Number)
  const parsed = new Date(0)
  parsed.setUTCFullYear(year, month - 1, day)
  return year > 0 && parsed.getUTCFullYear() === year && parsed.getUTCMonth() === month - 1 && parsed.getUTCDate() === day ? date : undefined
}
// UTF-16LE with BOM is valid for text frames in both ID3v2.3 and v2.4.
const textFrame = (id: string, value: string, version: number) => {
  const bytes = new Uint8Array(13 + value.length * 2)
  for (let i = 0; i < 4; i++) bytes[i] = id.charCodeAt(i)
  if (version === 4) writeSyncSafe(bytes, 4, bytes.length - 10)
  else writeUint32BE(bytes, 4, bytes.length - 10)
  bytes.set([1, 0xff, 0xfe], 10)
  for (let i = 0; i < value.length; i++) {
    const unit = value.charCodeAt(i)
    bytes[13 + i * 2] = unit & 0xff
    bytes[14 + i * 2] = unit >>> 8
  }
  return { id, bytes }
}
const embedMp3 = async(path: string, options: EmbedOptions) => {
  const { size: fileSize } = await RNFS.stat(path)
  const { version, audioOffset, frames } = await readId3(path, Number(fileSize))

  // 只用 writer 编码新帧；已有帧由下方合并保留，不能用此标签直接覆盖旧标签
  const writer = new ID3Writer(new ArrayBuffer(0))

  const title = cleanText(options.title)
  const artist = cleanText(options.artist)
  if (title) writer.setFrame('TIT2', title)
  // TPE1 要求字符串数组
  if (artist) writer.setFrame('TPE1', [artist])
  if (options.lyric) {
    writer.setFrame('USLT', {
      description: '',
      language: 'chi',
      lyrics: options.lyric,
    })
  }
  if (options.cover?.length) {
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

  const generated = id3Frames(new Uint8Array(writer.addTag()), 3)
  const extra: Array<[string, unknown]> = [
    ['TALB', options.album], ['TPE2', options.albumArtist],
    ['TRCK', numbered(options.trackNumber, options.trackTotal, readTextFrame(frames.find(frame => frame.id === 'TRCK')?.bytes))],
    ['TPOS', numbered(options.discNumber, options.discTotal, readTextFrame(frames.find(frame => frame.id === 'TPOS')?.bytes))],
    ['TCON', options.genre], ['TCOM', options.composer], ['TEXT', options.lyricist],
    ['TCOP', options.copyright],
  ]
  const date = validDate(options.date)
  if (date) extra.push([version === 4 ? 'TDRC' : 'TYER', version === 4 ? date : date.slice(0, 4)])
  const isrc = cleanText(options.isrc)?.toUpperCase()
  if (isrc && /^[A-Z]{2}[A-Z0-9]{3}\d{7}$/.test(isrc)) extra.push(['TSRC', isrc])
  const extraFrames = extra.flatMap(([id, value]) => {
    const text = cleanText(value)
    return text ? [textFrame(id, text, version)] : []
  })
  const replaced = new Set([...generated, ...extraFrames].map(frame => frame.id))
  const kept = frames.filter(frame => !replaced.has(frame.id) || (frame.id === 'APIC' && apicType(frame.bytes) !== 3)).map(frame => frame.bytes)
  const added = generated.map(frame => {
    const bytes = frame.bytes.slice()
    // Writer's UTF-16+BOM payloads are valid in both v2.3 and v2.4.
    // Only frame length encoding changes; never relabel existing v2.4 frames.
    if (version === 4) writeSyncSafe(bytes, 4, bytes.length - 10)
    return bytes
  })
  const body = concatBytes([...kept, ...added, ...extraFrames.map(frame => frame.bytes)])
  if (body.length > 0x0fffffff) throw new Error('ID3 tag too large')
  const header = new Uint8Array([0x49, 0x44, 0x33, version, 0, 0, 0, 0, 0, 0])
  writeSyncSafe(header, 6, body.length)
  await replaceWithNewHeader(path, concatBytes([header, body]), audioOffset, Number(fileSize))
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
    if (b < 0x80) { out += String.fromCharCode(b); i++ } else if (b < 0xe0) { out += String.fromCharCode(((b & 0x1f) << 6) | (bytes[i + 1] & 0x3f)); i += 2 } else if (b < 0xf0) {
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

  if (!isLast || !blocks.length || blocks[0].type !== BLOCK_STREAMINFO || blocks[0].data.length !== 34) {
    throw new Error('Invalid or incomplete FLAC metadata chain')
  }
  return { blocks, audioOffset: offset }
}

/**
 * 构造 Vorbis Comment 块数据
 * 格式：vendorLength(4LE) + vendor + count(4LE) + 每条 [length(4LE) + "KEY=value"]
 */
const buildVorbisComment = (existing: Uint8Array | null, fields: Array<[string, string]>) => {
  let vendor: Uint8Array<ArrayBufferLike> = utf8Encode('lx-music-mobile')
  const kept: Uint8Array[] = []

  const replacedKeys = new Set(fields.map(([name]) => name))
  if (replacedKeys.has('LYRICS')) replacedKeys.add('UNSYNCEDLYRICS')
  if (replacedKeys.has('TRACKTOTAL')) replacedKeys.add('TOTALTRACKS')
  if (replacedKeys.has('DISCTOTAL')) replacedKeys.add('TOTALDISCS')
  if (existing) {
    if (existing.length < 8) throw new Error('Invalid Vorbis comment header')
    const vendorLen = readUint32LE(existing, 0)
    if (vendorLen > existing.length - 8) throw new Error('Invalid Vorbis vendor length')
    vendor = existing.subarray(4, 4 + vendorLen)
    const count = readUint32LE(existing, 4 + vendorLen)
    let p = 8 + vendorLen
    if (count > Math.floor((existing.length - p) / 4)) throw new Error('Invalid Vorbis comment count')
    for (let i = 0; i < count; i++) {
      if (p + 4 > existing.length) throw new Error('Truncated Vorbis comment length')
      const len = readUint32LE(existing, p)
      p += 4
      if (len > existing.length - p) throw new Error('Truncated Vorbis comment')
      const comment = existing.subarray(p, p + len)
      p += len
      const eq = comment.indexOf(0x3d)
      const key = eq > 0 ? utf8Decode(comment.subarray(0, eq)).toUpperCase() : ''
      // Keep even unknown/nonstandard comments rather than silently dropping data.
      if (!replacedKeys.has(key)) kept.push(comment)
    }
    if (p !== existing.length) throw new Error('Unexpected trailing Vorbis metadata')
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
  writeUint32BE(header, p, 3); p += 4 // picture type: front cover
  writeUint32BE(header, p, mimeBytes.length); p += 4
  header.set(mimeBytes, p); p += mimeBytes.length
  writeUint32BE(header, p, descBytes.length); p += 4
  header.set(descBytes, p); p += descBytes.length
  writeUint32BE(header, p, 0); p += 4 // width 未知
  writeUint32BE(header, p, 0); p += 4 // height 未知
  writeUint32BE(header, p, 0); p += 4 // color depth 未知
  writeUint32BE(header, p, 0); p += 4 // colors 未知
  writeUint32BE(header, p, cover.length); p += 4
  return concatBytes([header, cover])
}

// 完整校验 PICTURE 的变长字段；无法确认结构的块保留原字节。
const pictureType = (data: Uint8Array): number | undefined => {
  if (data.length < 32) return undefined
  const mimeLength = readUint32BE(data, 4)
  let pos = 8 + mimeLength
  if (pos + 4 > data.length) return undefined
  const descriptionLength = readUint32BE(data, pos)
  pos += 4 + descriptionLength
  if (pos + 20 > data.length) return undefined
  const length = readUint32BE(data, pos + 16)
  if (pos + 20 + length !== data.length) return undefined
  return readUint32BE(data, 0)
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
  const fields: Array<[string, string]> = []
  const values: Array<[string, unknown]> = [
    ['TITLE', options.title], ['ARTIST', options.artist], ['ALBUM', options.album],
    ['ALBUMARTIST', options.albumArtist], ['GENRE', options.genre],
    ['COMPOSER', options.composer], ['LYRICIST', options.lyricist],
    ['COPYRIGHT', options.copyright], ['DATE', validDate(options.date)], ['LYRICS', options.lyric],
  ]
  for (const [key, value] of values) {
    const text = cleanText(value)
    if (text) fields.push([key, text])
  }
  for (const [key, value] of [
    ['TRACKNUMBER', options.trackNumber], ['TRACKTOTAL', options.trackTotal],
    ['DISCNUMBER', options.discNumber], ['DISCTOTAL', options.discTotal],
  ] as const) {
    const n = positiveNumber(value)
    if (n) fields.push([key, String(n)])
  }
  const isrc = cleanText(options.isrc)?.toUpperCase()
  if (isrc && /^[A-Z]{2}[A-Z0-9]{3}\d{7}$/.test(isrc)) fields.push(['ISRC', isrc])
  const vorbisData = buildVorbisComment(vorbisBlock ? vorbisBlock.data : null, fields)

  // 组装新块列表：保留 STREAMINFO 与其他未知块，替换/新增 VORBIS_COMMENT、PICTURE
  const newBlocks: Array<{ type: number, data: Uint8Array }> = []
  let vorbisInserted = false

  for (const block of blocks) {
    if (block.type === BLOCK_VORBIS_COMMENT) {
      if (!vorbisInserted) {
        newBlocks.push({ type: BLOCK_VORBIS_COMMENT, data: vorbisData })
        vorbisInserted = true
      }
      continue
    }
    if (block.type === BLOCK_PICTURE && options.cover?.length && pictureType(block.data) === 3) {
      // 只有取得新封面时才替换；仅嵌歌词或封面获取失败时保留旧封面。
      continue
    }
    newBlocks.push({ type: block.type, data: block.data })
  }

  if (!vorbisInserted) {
    // VORBIS_COMMENT 必须紧跟 STREAMINFO 之后
    newBlocks.splice(1, 0, { type: BLOCK_VORBIS_COMMENT, data: vorbisData })
  }
  if (options.cover?.length) {
    newBlocks.push({ type: BLOCK_PICTURE, data: buildPictureBlock(options.cover, options.coverMime ? options.coverMime : 'image/jpeg') })
  }

  // 序列化头部：fLaC + 各块头（type + 24bit 长度 + last 标志）
  const parts: Uint8Array[] = [utf8Encode(FLAC_MAGIC)]
  newBlocks.forEach((block, index) => {
    const isLast = index === newBlocks.length - 1
    const header = new Uint8Array(4)
    header[0] = block.type | (isLast ? 0x80 : 0)
    const len = block.data.length
    if (len > 0xffffff) throw new Error('FLAC metadata block exceeds 24-bit length limit')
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
