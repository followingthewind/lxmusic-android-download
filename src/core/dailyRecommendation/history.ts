import { getData, saveData } from '@/plugins/storage'

export interface ListenRecord {
  musicInfo: LX.Music.MusicInfo
  playCount: number
  lastPlayedAt: number
  skipCount: number
  completedCount: number
  listenedSeconds: number
}
const KEY = 'daily_behavior_history_v1'
let queue: Promise<void> = Promise.resolve()
export const normalizeText = (text: string) => text.normalize('NFKC').toLowerCase().replace(/[\s\-_—–·•,，.。!！?？:：;；'’"“”‘’()（）[\]【】]/g, '')
export const getTrackKey = (info: Pick<LX.Music.MusicInfo, 'name' | 'singer'>) => `${normalizeText(info.name)}__${normalizeText(info.singer)}`
const read = async(): Promise<ListenRecord[]> => {
  const list = await getData<ListenRecord[]>(KEY).catch(() => null)
  return Array.isArray(list) ? list.filter(item => item?.musicInfo?.id && typeof item.musicInfo.name === 'string' && typeof item.musicInfo.singer === 'string').slice(0, 300) : []
}
export const getListenHistory = async() => {
  await queue
  return read()
}
interface Session {
  key: string
  musicInfo: LX.Music.MusicInfo
  seconds: number
  credited: number
  position: number
  at: number
  playing: boolean
  effective: boolean
  completed: boolean
  ranges: Array<[number, number]>
}
let session: Session | null = null
let baselineInvalid = false
let epoch = 0
const seeks = new Set<number>()
let seekId = 0
export const getListeningEpoch = () => epoch
interface PendingCredit { musicInfo: LX.Music.MusicInfo, seconds: number, play: number, completion: number, skip: number, timestamp: number, snapshot?: ListenRecord[] }
const pending: PendingCredit[] = []
const drain = async() => {
  queue = queue.then(async() => {
    while (pending.length) {
      const credit = pending[0]
      if (!credit.snapshot) {
        // A failed read must not overwrite stored counts with an empty history.
        const stored = await getData<ListenRecord[]>(KEY)
        const history = Array.isArray(stored) ? stored : []
        const previous = history.find(item => getTrackKey(item.musicInfo) === getTrackKey(credit.musicInfo))
        const count = (value: number | undefined) => Number.isFinite(value) ? Math.max(0, value!) : 0
        const record: ListenRecord = {
          musicInfo: credit.musicInfo,
          playCount: count(previous?.playCount) + credit.play,
          lastPlayedAt: credit.timestamp,
          skipCount: count(previous?.skipCount) + credit.skip,
          completedCount: count(previous?.completedCount) + credit.completion,
          listenedSeconds: count(previous?.listenedSeconds) + credit.seconds,
        }
        credit.snapshot = [record, ...history.filter(item => getTrackKey(item.musicInfo) !== getTrackKey(credit.musicInfo))].slice(0, 300)
      }
      // Retry exactly the same commit even if the native write succeeded but
      // its acknowledgement was lost. Never add the same credit a second time.
      await saveData(KEY, credit.snapshot)
      pending.shift()
    }
  }).catch(error => { console.log('daily behavior save failed', error) })
  return queue
}
const persist = (current: Session, play = 0, completion = 0, skip = 0) => {
  const seconds = Math.max(0, current.seconds - current.credited)
  current.credited = current.seconds
  if (seconds || play || completion || skip) pending.push({ musicInfo: JSON.parse(JSON.stringify(current.musicInfo)), seconds, play, completion, skip, timestamp: Date.now() })
  void drain()
}
/** Flush measured tail without closing a paused/recovering session. */
export const flushListening = async() => {
  if (session) persist(session)
  await drain()
  return pending.length === 0
}
/** Call before a user next/previous/select; automatic changes and errors are not skips. */
export const finishListening = (manual = false) => {
  epoch++
  seeks.clear()
  if (!session) { void drain(); return }
  if (manual && session.seconds > 0 && session.seconds < 15 && !session.effective) persist(session, 0, 0, 1)
  else if (session.seconds > session.credited) persist(session)
  session = null
  baselineInvalid = false
}
/** A seek or buffering/pause transition invalidates the next delta. */
export const resetListeningBaseline = () => { epoch++; baselineInvalid = true }
/** Keep all native samples excluded until the actual seek promise settles. */
export const beginListeningSeek = () => {
  const token = ++seekId
  seeks.add(token)
  resetListeningBaseline()
  return token
}
export const endListeningSeek = (token: number) => {
  if (seeks.delete(token)) resetListeningBaseline()
}
/** Pure measurement boundary: genuine native position + wall clock + playing state. */
export const sampleListening = (info: LX.Music.MusicInfo, position: number, duration: number, playing: boolean, now = Date.now(), expectedEpoch = epoch) => {
  if (expectedEpoch !== epoch || seeks.size) return
  if (!Number.isFinite(position) || position < 0 || !Number.isFinite(now)) return
  const key = `${info.source}:${info.id}`
  if (session?.key !== key) {
    finishListening(false)
    session = { key, musicInfo: info, seconds: 0, credited: 0, position, at: now, playing, effective: false, completed: false, ranges: [] }
    // Identity used for persistence is cross-source title+artist, not native track identity.
    baselineInvalid = false
    return
  }
  const current = session
  const elapsed = (now - current.at) / 1000
  const delta = position - current.position
  // >6-second polling gaps, seeks, negative/reset jumps and paused intervals never count.
  if (!baselineInvalid && playing && current.playing && elapsed > 0 && elapsed <= 6 && delta > 0 && delta <= elapsed * 4 + 0.5) {
    current.seconds += elapsed
    // Union of genuinely traversed media intervals: replay/seek cannot count twice.
    let start = current.position
    let end = position
    const ranges: Array<[number, number]> = []
    for (const range of current.ranges) {
      if (range[1] < start || range[0] > end) ranges.push(range)
      else { start = Math.min(start, range[0]); end = Math.max(end, range[1]) }
    }
    ranges.push([start, end])
    current.ranges = ranges.sort((a, b) => a[0] - b[0])
  }
  current.position = position
  current.at = now
  current.playing = playing
  baselineInvalid = false
  const validDuration = Number.isFinite(duration) && duration > 0
  const mediaSeconds = validDuration ? current.ranges.reduce((sum, [a, b]) => sum + Math.max(0, Math.min(b, duration) - Math.max(0, a)), 0) : 0
  const threshold = validDuration && duration < 60 ? duration * 0.5 : 30
  if (!current.effective && (validDuration && duration < 60 ? mediaSeconds >= threshold : current.seconds >= threshold)) {
    current.effective = true
    persist(current, 1)
  }
  if (!current.completed && validDuration && mediaSeconds >= duration * 0.8) {
    current.completed = true
    persist(current, 0, 1)
  } else if (current.effective && current.seconds - current.credited >= 30) persist(current)
}
