export const CHUNK_SIZE_OPTIONS = [2, 10, 20, 30, 40] as const

/** 标签嵌入读写块大小，单位 MiB。旧值吸附到最近档位，无效值默认 20（中等档）。 */
export const normalizeChunkSize = (value: unknown): number => {
  const size = typeof value === 'number' ? value : Number(String(value ?? '').trim())
  if (!Number.isFinite(size) || size <= 0) return 20
  return CHUNK_SIZE_OPTIONS.reduce<number>((nearest, option) =>
    Math.abs(option - size) < Math.abs(nearest - size) ? option : nearest, 2)
}

export const chunkSizeBytes = (value: unknown): number =>
  Math.round(normalizeChunkSize(value) * 1024 * 1024)
