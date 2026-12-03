// Real bundled MP3, real temporary files; adversarial RNFS copy fallback must
// never be called. Run: node verify/tag_replacement_integrity.js
require('./hooks')
const assert = require('assert/strict')
const fs = require('fs'), os = require('os'), path = require('path'), Module = require('module')
const root = path.resolve(__dirname, '../src')
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tag-replacement-'))
let fault = '', commits = 0, forbiddenMoves = 0, forbiddenCopies = 0
const rnfs = {
  stat: async p => ({ size: fs.statSync(p).size }),
  read: async(p, n, pos) => fs.readFileSync(p).subarray(pos, pos + Math.min(n, 4093)).toString('base64'),
  writeFile: async(p, b) => {
    fs.writeFileSync(p, Buffer.from(b, 'base64'))
    if (fault === 'write') throw Error('injected header write failure')
  },
  appendFile: async(p, b) => {
    if (fault === 'copy') { fs.appendFileSync(p, Buffer.from(b, 'base64').subarray(0, 23)); throw Error('injected audio copy failure') }
    fs.appendFileSync(p, Buffer.from(b, 'base64'))
  },
  moveFile: async(a, b) => {
    forbiddenMoves++
    // Exactly the dangerous renameTo-false / CopyFileTask behavior under review.
    fs.writeFileSync(b, fs.readFileSync(a).subarray(0, 1024))
    throw Error('RNFS copy fallback damaged destination')
  },
  copyFile: async() => { forbiddenCopies++; throw Error('injected restore/copy failure') },
  unlink: async p => { if (fault === 'cleanup') throw Error('injected cleanup failure'); fs.unlinkSync(p) },
}
const native = { replaceTagFile: async(a, b) => {
  commits++
  assert.equal(path.dirname(a), path.dirname(b))
  if (fault === 'rename' || fault === 'restore') throw Error('injected strict rename failure; restore also unavailable')
  fs.renameSync(a, b)
  if (fault === 'ack') throw Error('injected lost commit acknowledgement')
} }
const stubs = {
  'react-native': { NativeModules: { UtilsModule: native } },
  'react-native-fs': rnfs,
  '@/store/setting/state': { __esModule: true, default: { setting: { 'download.chunkSize': 2 } } },
  'react-native-quick-base64': {
    fromByteArray: a => Buffer.from(a).toString('base64'),
    toByteArray: b => new Uint8Array(Buffer.from(b, 'base64')),
    byteLength: b => Buffer.from(b, 'base64').length,
  },
}
const load = Module._load
Module._load = function(n, ...args) { return n in stubs ? stubs[n] : load.call(this, n, ...args) }
delete global.TextEncoder
delete global.TextDecoder
const { embedTags } = require('../src/src/core/download/tags.ts')
const sync = n => Buffer.from([(n >>> 21) & 127, (n >>> 14) & 127, (n >>> 7) & 127, n & 127])
const unsync = (b, p) => b[p] * 0x200000 + b[p + 1] * 0x4000 + b[p + 2] * 0x80 + b[p + 3]
const frame = (version, id, body, flags = 0) => {
  const h = Buffer.alloc(10); h.write(id)
  if (version === 4) sync(body.length).copy(h, 4); else h.writeUInt32BE(body.length, 4)
  h.writeUInt16BE(flags, 8)
  return Buffer.concat([h, body])
}
const tag = (version, frames) => {
  const body = Buffer.concat(frames)
  return Buffer.concat([Buffer.from([73, 68, 51, version, 0, 0]), sync(body.length), body])
}
const parse = b => {
  const end = 10 + unsync(b, 6), frames = []
  let p = 10
  while (p < end && b[p]) {
    const n = b[3] === 4 ? unsync(b, p + 4) : b.readUInt32BE(p + 4)
    assert(p + 10 + n <= end)
    frames.push({ id: b.subarray(p, p + 4).toString(), body: b.subarray(p + 10, p + 10 + n), raw: b.subarray(p, p + 10 + n) })
    p += 10 + n
  }
  return { version: b[3], frames, audio: b.subarray(end) }
}
const bundled = fs.readFileSync(path.join(root, 'src/resources/medias/Silence02s.mp3'))
const audio = bundled.subarray(0, 3).toString() === 'ID3' ? bundled.subarray(10 + unsync(bundled, 6)) : bundled
assert(audio.includes(Buffer.from([0xff, 0xfb])) || audio.some((b, i) => b === 255 && (audio[i + 1] & 0xe0) === 0xe0), 'real MPEG frames')
const text = b => b.subarray(1).toString('utf16le').replace(/^\uFEFF/, '').replace(/\0+$/, '')
const file = path.join(dir, 'actual.mp3')
;(async() => {
  for (const version of [3, 4]) {
    // v2.4 UTF-8 body must remain v2.4; unknown/flagged frames stay byte exact.
    const oldCover = frame(version, 'APIC', Buffer.concat([Buffer.from([0]), Buffer.from('image/jpeg\0\x03\0'), Buffer.concat([Buffer.from([255, 216]), Buffer.alloc(2 * 1024 * 1024, 0xab), Buffer.from([255, 217])])]))
    const oldLyric = frame(version, 'USLT', Buffer.from('\x00eng\0original lyric'))
    const album = frame(version, 'TALB', version === 4 ? Buffer.from('\x03旧专辑 日本語 한국어') : Buffer.from('\x00album'))
    const unknown = frame(version, 'PRIV', Buffer.alloc(333, 0xab), 0x1000)
    const seed = Buffer.concat([tag(version, [oldCover, oldLyric, album, unknown, frame(version, 'TIT2', Buffer.from('\x00old'))]), audio])
    fs.writeFileSync(file, seed)
    await embedTags(file, 'mp3', { title: '新标题 日本語 한국어 😀', artist: '歌手' })
    let result = parse(fs.readFileSync(file))
    assert.equal(result.version, version); assert(result.audio.equals(audio))
    for (const expected of [oldCover, oldLyric, album, unknown]) assert(result.frames.some(f => f.raw.equals(expected)))
    assert.equal(text(result.frames.find(f => f.id === 'TIT2').body), '新标题 日本語 한국어 😀')
    assert.equal(result.frames.filter(f => f.id === 'TIT2').length, 1)
    const cover = Buffer.concat([Buffer.from([255, 216, 255, 224]), Buffer.alloc(513, 0xc7), Buffer.from([255, 217])])
    await embedTags(file, 'mp3', { title: '', artist: '', lyric: '新歌词 日本語 한국어 😀' })
    result = parse(fs.readFileSync(file))
    assert(result.frames.some(f => f.raw.equals(oldCover)))
    const newLyric = result.frames.find(f => f.id === 'USLT').raw
    await embedTags(file, 'mp3', { title: '', artist: '', cover })
    result = parse(fs.readFileSync(file))
    assert(result.audio.equals(audio)); assert.equal(result.version, version)
    assert(result.frames.some(f => f.raw.equals(newLyric)))
    assert.equal(text(result.frames.find(f => f.id === 'TIT2').body), '新标题 日本語 한국어 😀')
    assert(result.frames.some(f => f.raw.equals(album))); assert(result.frames.some(f => f.raw.equals(unknown)))
    assert.equal(result.frames.filter(f => f.id === 'USLT').length, 1)
    assert.equal(result.frames.filter(f => f.id === 'APIC').length, 1)
    assert(result.frames.find(f => f.id === 'USLT').body.includes(Buffer.from('新歌词 日本語 한국어 😀', 'utf16le')))
    assert(result.frames.find(f => f.id === 'APIC').body.subarray(-cover.length).equals(cover))
    console.log(`PASS real MP3 ID3v2.${version}: untouched frames byte-exact; requested frames replaced; CJK/emoji and audio preserved`)
  }
  const seed = Buffer.concat([tag(3, [frame(3, 'TALB', Buffer.from('\x00original'))]), audio])
  for (const mode of ['write', 'copy', 'rename', 'restore', 'ack', 'cleanup']) {
    fault = mode
    const target = path.join(dir, `${mode}.mp3`)
    fs.writeFileSync(target, seed)
    const before = commits
    // cleanup case: trigger copy failure plus unlink failure.
    const append = rnfs.appendFile
    if (mode === 'cleanup') rnfs.appendFile = async() => { throw Error('copy failure') }
    await assert.rejects(embedTags(target, 'mp3', { title: 'new', artist: 'new' }))
    rnfs.appendFile = append
    const out = fs.readFileSync(target)
    if (mode === 'ack') assert(parse(out).audio.equals(audio))
    else assert(out.equals(seed), `${mode}: original must survive`)
    const temps = fs.readdirSync(dir).filter(n => n.startsWith(`${mode}.mp3.tagtmp`))
    if (mode === 'rename' || mode === 'restore') {
      assert.equal(temps.length, 1)
      const completed = parse(fs.readFileSync(path.join(dir, temps[0])))
      assert(completed.audio.equals(audio)); assert.equal(text(completed.frames.find(f => f.id === 'TIT2').body), 'new')
    }
    if (['write', 'copy', 'cleanup'].includes(mode)) assert.equal(commits, before)
    console.log(`PASS ${mode}: original/replacement recoverable; RNFS move/copy/restore never used`)
  }
  fault = ''
  for (const mutate of [
    h => { h[6] = 0x80 }, h => sync(0xfffffff).copy(h, 6), h => { h[3] = 2 },
    h => { h[3] = 255 }, h => { h[4] = 255 }, h => { h[5] = 0x80 },
  ]) {
    const h = tag(3, []); mutate(h)
    const input = Buffer.concat([h, audio]); fs.writeFileSync(file, input)
    await assert.rejects(embedTags(file, 'mp3', { title: 'new', artist: 'new' }))
    assert(fs.readFileSync(file).equals(input))
  }
  for (const input of [Buffer.from('ID3'), Buffer.concat([tag(3, [frame(3, 'PRIV', Buffer.from('x'))]).subarray(0, 15), audio.subarray(0, 1)])]) {
    fs.writeFileSync(file, input)
    await assert.rejects(embedTags(file, 'mp3', { title: 'new', artist: 'new' }))
    assert(fs.readFileSync(file).equals(input))
  }
  for (const version of [3, 4]) {
    const input = Buffer.concat([tag(version, [frame(version, 'PRIV', Buffer.from('x'))]), audio])
    input.fill(0xff, 14, 18)
    fs.writeFileSync(file, input)
    await assert.rejects(embedTags(file, 'mp3', { title: 'new', artist: 'new' }))
    assert(fs.readFileSync(file).equals(input))
  }
  fs.writeFileSync(file, seed)
  delete native.replaceTagFile
  await assert.rejects(embedTags(file, 'mp3', { title: 'new', artist: 'new' }), /unavailable/)
  assert(fs.readFileSync(file).equals(seed))
  assert.equal(forbiddenMoves, 0); assert.equal(forbiddenCopies, 0)
  console.log('PASS malformed/oversized/truncated ID3 and missing native bridge fail without modifying original')
})().catch(e => { console.error(e); process.exitCode = 1 }).finally(() => fs.rmSync(dir, { recursive: true, force: true }))
