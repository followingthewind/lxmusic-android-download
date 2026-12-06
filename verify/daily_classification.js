// Production metadata conversion, SDK formatters, tags, scoring and recommendation core.
// Only HTTP, native/storage I/O and unrelated formatting helpers are adapted.
'use strict'
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const vm = require('node:vm')
const root = path.resolve(__dirname, '..')
const sourceRoot = process.env.LX_SOURCE_ROOT || path.join(root, 'src')
const ts = require(require.resolve('typescript', { paths: [process.env.LX_TEST_DEPENDENCIES || root] }))
const before = process.argv.includes('--before')
const baseline = process.env.LX_CLASSIFICATION_BASELINE
if (before && !baseline) throw Error('Set LX_CLASSIFICATION_BASELINE to the pre-repair application src/ directory')
const plain = value => JSON.parse(JSON.stringify(value))
function load(relative, stubs = {}) {
  const original = path.join(sourceRoot, relative)
  const saved = before ? path.join(baseline, relative) : null
  const file = saved && fs.existsSync(saved) ? saved : original
  const module = { exports: {} }
  const output = ts.transpileModule(fs.readFileSync(file, 'utf8'), {
    fileName: original, reportDiagnostics: true,
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020, esModuleInterop: true },
  })
  assert.equal(output.diagnostics.length, 0)
  vm.runInNewContext(output.outputText, {
    module, exports: module.exports, console, Date, setTimeout, clearTimeout,
    require(name) { assert(Object.hasOwn(stubs, name), 'Unexpected dependency: ' + relative + ' -> ' + name); return stubs[name] },
  }, { filename: file })
  return module.exports
}
const common = { formatPlayTime: n => String(n), sizeFormate: n => String(n), dateFormat: n => String(n) }
const utils = load('utils/index.ts', { './common': common, he: { decode: value => value }, '@/utils/simplify-chinese-main': {} })
const tags = load('core/dailyRecommendation/tags.ts')
const storage = new Map(), readKeys = [], calls = []
const storageApi = {
  getData: async key => { readKeys.push(key); return storage.has(key) ? plain(storage.get(key)) : null },
  saveData: async (key, value) => { storage.set(key, plain(value)) },
}
const history = load('core/dailyRecommendation/history.ts', { '@/plugins/storage': storageApi })
const engine = load('core/dailyRecommendation/engine.ts', { './history': history, './tags': tags })
const raw = (id, metadata = {}, source = 'wy') => ({
  name: id, singer: 'Singer ' + id, source, songmid: id, albumName: 'Album ' + id, albumId: 'album-' + id,
  img: 'image-' + id, interval: '03:00', types: [{ type: '320k' }], _types: { '320k': {} }, ...metadata,
})
const standard = (id, metadata = {}) => utils.toNewMusicInfo(raw(id, metadata))
const candidate = (id, metadata, route = 'tag') => {
  const musicInfo = standard(id, metadata)
  return { musicInfo, route, order: 0, profile: tags.getSongTagProfile(musicInfo) }
}
let fixtures = [], favorites = [], searchFails = false
const captured = []
const core = load('core/dailyRecommendation/index.ts', {
  '@/utils/musicSdk': { __esModule: true, default: Object.fromEntries(['kw', 'kg', 'tx', 'wy', 'mg'].map(source => [source, {
    musicSearch: { search: async query => { calls.push(['search', source, query]); if (searchFails) throw Error('offline'); return { list: plain(fixtures).map(song => ({ ...song, source })) } } },
    leaderboard: { getList: async id => { calls.push(['board', source, id]); return { list: [raw('hot-' + id, {}, source)] } } },
  }])) },
  '@/utils': utils, '@/plugins/storage': storageApi, '@/core/list': { getListMusics: async () => favorites },
  '@/config/constant': { LIST_IDS: { LOVE: 'love' } }, '@/store/list/state': { __esModule: true, default: { userList: [] } },
  '@/core/dislikeList': { hasDislike: () => false }, '@/core/music/qualitySupplement': { supplementQuality: async () => {} },
  './history': { ...history, getListenHistory: async () => [] }, './tags': tags,
  './engine': { ...engine, scoreCandidates(list, ...args) { captured.push(plain(list)); return engine.scoreCandidates(list, ...args) } },
  './exposure': { getRecommendationExposures: async () => ({}) },
})
const request = (scene = 'focus') => core.getDailyRecommendations('wy', false, () => true, { scene })
const reset = () => { storage.clear(); readKeys.length = 0; calls.length = 0; captured.length = 0; favorites = []; fixtures = []; searchFails = false }
const sdkStubs = {
  '../../index': { ...common, ...utils }, '../../request': { httpFetch() { throw Error('Unexpected live HTTP') } },
  '../utils': { formatSingerName: (list = [], key = 'name') => list.map(item => item[key]).join('、'), toMD5: x => x },
  './util': { formatSinger: x => x, wbdCrypto: {} }, './utils': { signRequest() {}, createHttpFetch() {} },
  './utils/index': { eapiRequest() {} }, './utils/crypto': { weapi: x => x },
}
const metadata = { tags: ['study', { name: 'piano' }], genre: 'instrumental', style: 'lo-fi', mood: 'calm', language: 'english', scene: '学习', scenes: ['focus'], publishTime: '2020-01-01', releaseDate: '2020-01-02' }
const cases = []
cases.push(['converter-preserves-explicit-top-level-tags', () => {
  const original = raw('tagged', metadata), snapshot = plain(original)
  const song = utils.toNewMusicInfo(original)
  for (const [key, value] of Object.entries(metadata)) assert.deepEqual(plain(song.meta[key]), value, key)
  assert.deepEqual(plain(original), snapshot)
  assert.equal(song.id, 'wy_tagged'); assert.equal(song.meta.songId, 'tagged'); assert(song.meta._qualitys['320k'])
}])
cases.push(['nested-metadata-fallback-and-whitelist', () => {
  const song = utils.toNewMusicInfo(raw('nested', { tags: [], genre: null, meta: { ...metadata, auth_token: 'must-not-propagate', filePath: 'not-a-local-file' } }))
  assert.equal(song.meta.genre, 'instrumental'); assert.equal(song.meta.mood, 'calm')
  assert.deepEqual(plain(song.meta.tags), metadata.tags); assert.equal(song.meta.auth_token, undefined); assert.equal(song.meta.filePath, undefined)
}])
cases.push(['old-new-roundtrip-keeps-classification-and-platform-identity', () => {
  for (const source of ['wy', 'tx', 'kw', 'kg', 'mg', 'local']) {
    const old = raw('id', { ...metadata, hash: 'hash', copyrightId: 'copyright', strMediaMid: 'media', songId: 123, filePath: '/music/file.flac', ext: 'flac' }, source)
    const song = utils.toNewMusicInfo(old), restored = utils.toOldMusicInfo(song)
    for (const field of Object.keys(metadata)) assert.deepEqual(plain(restored[field]), plain(song.meta[field]), source + ':' + field)
    const again = utils.toNewMusicInfo(restored)
    assert.equal(again.id, song.id); assert.equal(again.source, source); assert.equal(again.meta.songId, song.meta.songId)
    if (source === 'kg') assert.equal(again.meta.hash, 'hash')
    if (source === 'mg') assert.equal(again.meta.copyrightId, 'copyright')
    if (source === 'tx') assert.equal(again.meta.strMediaMid, 'media')
    if (source === 'local') assert.equal(again.meta.filePath, '/music/file.flac')
  }
}])
cases.push(['malformed-tags-are-ignored-without-breaking-valid-tags', () => {
  const song = standard('mixed', { tags: [null, 7, {}, { name: 42 }, { name: 'study', token: 'not-a-tag' }, 'piano', '__proto__', 'constructor'], language: 7, genre: false })
  const profile = tags.getSongTagProfile(song)
  assert(profile.styles.piano > 0 && profile.scenes.focus > 0)
  assert(!Object.keys(profile.languages).length)
  assert(!JSON.stringify(song.meta).includes('not-a-tag'))
}])
cases.push(['chinese-scenes-and-instrumental-labels', () => {
  const profile = tags.getSongTagProfile(standard('chinese', { genre: '轻音乐/纯音乐', tags: ['钢琴', '安静', '学习', '夜晚'], language: '英语' }))
  assert(profile.styles.instrumental > 0 && profile.styles.piano > 0)
  assert(profile.scenes.focus > 0 && profile.scenes.calm > 0 && profile.scenes.night > 0)
  assert(profile.languages.english > 0)
}])
cases.push(['english-tag-boundaries-do-not-confuse-workout-with-work', () => {
  const workout = tags.getSongTagProfile(standard('exercise', { tags: ['workout'] }))
  assert(workout.scenes.workout > 0); assert(!workout.scenes.focus)
  const other = tags.getSongTagProfile(standard('other', { tags: ['scary', 'hardcore', 'trap'] }))
  assert(!other.scenes.commute); assert(!other.styles.hiphop, 'trap must not accidentally match substring rap')
  const lofi = tags.getSongTagProfile(standard('lofi', { style: 'lo-fi' }))
  assert(lofi.styles.lofi > 0 && lofi.scenes.focus > 0)
}])
cases.push(['metadata-match-outranks-weak-search-evidence', () => {
  const matching = candidate('real', { tags: ['study', 'instrumental'] }, 'hot')
  const unknown = candidate('unknown', {})
  const preferences = engine.buildPreferences([])
  const scored = engine.scoreCandidates([matching, unknown], preferences, { seed: 7, exposures: {}, scene: 'focus' })
  const base = engine.scoreCandidates([unknown], preferences, { seed: 7, exposures: {}, scene: 'all' })
  assert.equal(scored[0].musicInfo.name, 'real')
  const bonus = scored.find(item => item.musicInfo.name === 'unknown').score - base[0].score
  assert(bonus > 0 && bonus <= 1.2, 'Unknown search result gets only weak route evidence')
  assert.deepEqual(plain(unknown.profile), plain(tags.createEmptyTagProfile()))
}])
cases.push(['explicit-unrelated-metadata-does-not-get-search-scene-bonus', () => {
  const mismatched = candidate('wrong', { tags: ['workout'], genre: 'metal' })
  const preferences = engine.buildPreferences([])
  const focus = engine.scoreCandidates([mismatched], preferences, { seed: 7, exposures: {}, scene: 'focus' })[0]
  const all = engine.scoreCandidates([mismatched], preferences, { seed: 7, exposures: {}, scene: 'all' })[0]
  assert.equal(focus.score, all.score)
}])
cases.push(['language-only-search-evidence-does-not-invent-genres', () => {
  const song = candidate('english-only', { language: 'english' })
  const preferences = engine.buildPreferences([])
  const focus = engine.scoreCandidates([song], preferences, { seed: 7, exposures: {}, scene: 'focus' })[0]
  const all = engine.scoreCandidates([song], preferences, { seed: 7, exposures: {}, scene: 'all' })[0]
  assert(focus.score > all.score && focus.score - all.score <= 1.2)
  assert(!Object.keys(song.profile.styles).length && !Object.keys(song.profile.moods).length)
}])
cases.push(['core-preserves-real-tags-and-never-injects-query-profiles', async () => {
  reset(); fixtures = [raw('unknown'), raw('wrong', { genre: 'metal', tags: ['workout'] }), raw('real', { genre: 'instrumental', tags: ['study'] })]
  const result = await request()
  const candidates = captured.flat()
  assert.deepEqual(candidates.find(item => item.musicInfo.name === 'unknown').profile, plain(tags.createEmptyTagProfile()))
  const wrong = candidates.find(item => item.musicInfo.name === 'wrong')
  assert(wrong.profile.styles.metal > 0 && wrong.profile.scenes.workout > 0)
  assert(!wrong.profile.styles.instrumental && !wrong.profile.scenes.focus)
  const real = candidates.find(item => item.musicInfo.name === 'real')
  assert(real.profile.styles.instrumental > 0 && real.profile.scenes.focus > 0)
  assert.equal(result.list[0].name, 'real')
  assert.equal(result.list.find(item => item.name === 'real').meta.genre, 'instrumental')
  assert(!result.list.find(item => item.name === 'unknown').meta.genre)
}])
cases.push(['cache-version-invalidates-old-classification-results', async () => {
  reset(); fixtures = [raw('fresh', { tags: ['study'] })]
  const stale = { date: `${new Date().getFullYear()}-${new Date().getMonth()+1}-${new Date().getDate()}`, source: 'wy', scene: 'focus', platforms: ['wy'], failedSources: [], personalized: false, artists: [], tags: [], list: [standard('stale')] }
  storage.set('daily_personalized_cache_v2', [plain(stale)])
  const first = await request()
  assert(calls.length && first.list.some(item => item.name === 'fresh'))
  assert(!first.list.some(item => item.name === 'stale'))
  assert(storage.has('daily_personalized_cache_v3'))
  assert.deepEqual(storage.get('daily_personalized_cache_v2'), [plain(stale)])
  const count = calls.length, cached = await request()
  assert(cached.fromCache && calls.length === count)
  assert.equal(cached.list.find(item => item.name === 'fresh').meta.tags[0], 'study')
}])
cases.push(['unknown-and-failed-search-retain-honest-fallback', async () => {
  reset(); fixtures = [raw('without-tags')]
  let result = await request('calm')
  assert(result.list.length && result.list.some(item => item.name === 'without-tags'))
  assert(captured.flat().every(item => !Object.keys(item.profile.styles).length && !Object.keys(item.profile.scenes).length))
  reset(); searchFails = true; result = await request('workout')
  assert(result.list.length && result.list.every(item => item.name.startsWith('hot-')))
  assert(captured.flat().every(item => !Object.keys(item.profile.scenes).length))
}])
cases.push(['all-mode-has-no-scene-query-and-does-not-guess-artist-genre', async () => {
  reset(); favorites = [standard('favorite')]; favorites[0].singer = 'Piano Workout Artist'
  const result = await request('all')
  assert(result.list.length)
  assert(calls.some(call => call[2] === 'Piano Workout Artist'))
  assert(!calls.some(call => call[2] === '学习纯音乐'))
  assert(!Object.keys(engine.buildPreferences([], [{ musicInfo: favorites[0], weight: 6 }]).tagWeights.styles).length)
}])
const checkFormatted = formatted => {
  const song = utils.toNewMusicInfo(formatted)
  assert.equal(song.meta.genre, 'instrumental')
  assert.equal(song.meta.language, 'english')
  assert(tags.getSongTagProfile(song).scenes.focus > 0)
}
for (const source of ['wy', 'tx', 'kw', 'kg', 'mg']) cases.push(['sdk-' + source + '-search-and-board-formatters-preserve-tags', () => {
  const search = load('utils/musicSdk/' + source + '/musicSearch.js', sdkStubs).default
  if (source === 'wy') {
    const item = { ...metadata, id: 1, name: 'Song', ar: [{ name: 'Artist' }], al: { id: 2, name: 'Album' }, privilege: { maxbr: 0 }, dt: 180000 }
    checkFormatted(search.handleResult([{ baseInfo: { simpleSongData: item } }])[0])
    const detail = load('utils/musicSdk/wy/musicDetail.js', sdkStubs).default
    checkFormatted(detail.filterList({ songs: [item], privileges: [{ id: 1, maxbr: 0 }] })[0])
    checkFormatted(detail.filterList({ songs: [{ ...item, pc: { sn: 'Cloud', ar: 'Artist' } }], privileges: [{ id: 1, maxbr: 0 }] })[0])
  } else if (source === 'tx') {
    const item = { ...metadata, id: 1, mid: 'song', title: 'Song', singer: [{ name: 'Artist' }], album: { name: 'Album', mid: 'album' }, file: { media_mid: 'media', size_128mp3: 0, size_320mp3: 0, size_flac: 0, size_hires: 0 } }
    checkFormatted(search.handleResult([item])[0])
    checkFormatted(load('utils/musicSdk/tx/leaderboard.js', sdkStubs).default.filterData([item])[0])
  } else if (source === 'kw') {
    checkFormatted(search.handleResult([{ ...metadata, MUSICRID: 'MUSIC_1', SONGNAME: 'Song', ARTIST: 'Artist', ALBUM: 'Album', N_MINFO: 'level:a,bitrate:320,format:mp3,size:1' }])[0])
    checkFormatted(load('utils/musicSdk/kw/leaderboard.js', sdkStubs).default.filterData([{ ...metadata, id: 1, name: 'Song', artist: 'Artist', album: 'Album', n_minfo: 'level:a,bitrate:320,format:mp3,size:1', duration: '180' }])[0])
  } else if (source === 'kg') {
    checkFormatted(search.filterData({ ...metadata, Audioid: 1, OriSongName: 'Song', Singers: [{ name: 'Artist' }], AlbumName: 'Album', FileSize: 0, HQFileSize: 0, SQFileSize: 0, ResFileSize: 0, FileHash: 'hash' }))
    checkFormatted(load('utils/musicSdk/kg/leaderboard.js', sdkStubs).default.filterData([{ ...metadata, audio_id: 1, songname: 'Song', authors: [{ author_name: 'Artist' }], remark: 'Album', hash: 'hash', filesize: 0, filesize_high: 0, sqfilesize: 0, '320filesize': 0 }])[0])
  } else {
    checkFormatted(search.filterData([[{ ...metadata, songId: 'song', copyrightId: 'copyright', name: 'Song', album: 'Album', singerList: [{ name: 'Artist' }], audioFormats: [] }]])[0])
    const info = load('utils/musicSdk/mg/musicInfo.js', sdkStubs)
    checkFormatted(info.filterMusicInfoList([{ ...metadata, songId: 'song', copyrightId: 'copyright', songName: 'Song', album: 'Album', artists: [{ name: 'Artist' }], length: '03:00' }])[0])
    checkFormatted(info.filterMusicInfoListV5([{ ...metadata, songId: 'song', copyrightId: 'copyright', songName: 'Song', album: 'Album', singerList: [{ name: 'Artist' }] }])[0])
  }
}])
;(async () => {
  let failures = 0
  const only = process.argv.find(arg => arg.startsWith('--only='))?.slice(7)
  const selected = only ? cases.filter(([name]) => name === only) : cases
  assert(selected.length)
  for (const [name, test] of selected) {
    try { await test(); console.log('PASS ' + name) }
    catch (error) { failures++; console.error('FAIL ' + name + '\n' + error.stack) }
  }
  console.log(`${selected.length - failures}/${selected.length} ${before ? 'pre-fix baseline' : 'production classification'} cases passed`)
  if (failures) process.exitCode = 1
})().catch(error => { console.error(error); process.exitCode = 1 })
