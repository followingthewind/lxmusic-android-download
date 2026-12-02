interface LyricTracks {
  lyric?: string | null
  tlyric?: string | null
  rlyric?: string | null
}

/** 合并为通用 LRC：同一时间按原文、译文、罗马音排列；各轨 offset 独立归一化。 */
export const buildEmbeddedLyric = (tracks: LyricTracks): string | undefined => {
  const original = tracks.lyric?.trim()
  if (!original) return undefined
  const extras = [tracks.tlyric, tracks.rlyric].filter((text): text is string => !!text?.trim())
  if (!extras.length) return tracks.lyric || undefined

  const rows = new Map<number, string[]>()
  const headers: string[] = []
  const plain: string[][] = []
  for (const [index, track] of [original, ...extras].entries()) {
    const offset = Number(/\[offset:\s*([+-]?\d+)\s*\]/i.exec(track)?.[1] ?? 0)
    const untimed: string[] = []
    for (const line of track.replace(/\r/g, '').split('\n')) {
      const labels = [...line.matchAll(/\[(\d+):(\d{2})(?:[.:](\d{1,3}))?\]/g)]
      if (!labels.length) {
        if (/^\s*\[[a-z]+:/i.test(line)) {
          if (index === 0 && !/\[offset:/i.test(line) && !headers.includes(line)) headers.push(line)
        } else if (line.trim()) untimed.push(line)
        continue
      }
      const text = line.replace(/\[(\d+):(\d{2})(?:[.:](\d{1,3}))?\]/g, '').trim()
      for (const match of labels) {
        const ms = Math.max(0, (Number(match[1]) * 60 + Number(match[2])) * 1000 + Number((match[3] ?? '').padEnd(3, '0')) + offset)
        const lines = rows.get(ms) ?? []
        if (!lines.includes(text)) lines.push(text)
        rows.set(ms, lines)
      }
    }
    if (untimed.length) plain.push(untimed)
  }
  const output = [...headers]
  for (const [ms, texts] of [...rows].sort(([a], [b]) => a - b)) {
    const time = `${String(Math.floor(ms / 60000)).padStart(2, '0')}:${String(Math.floor(ms / 1000) % 60).padStart(2, '0')}.${String(ms % 1000).padStart(3, '0')}`
    for (const text of texts) output.push(`[${time}]${text}`)
  }
  // 无时间轴的文本保留为独立段落，避免猜测逐行对齐关系。
  const seen = new Set<string>()
  for (const lines of plain) {
    const text = lines.join('\n')
    if (!seen.has(text)) { output.push(text); seen.add(text) }
  }
  return output.join('\n')
}
