export const RECOMMENDATION_PLATFORMS = ['kw', 'kg', 'tx', 'wy', 'mg'] as const

export type RecommendationPlatform = typeof RECOMMENDATION_PLATFORMS[number]

/** Accept stored comma strings or caller arrays; return unique valid platforms in stable order. */
export const normalizeRecommendationPlatforms = (input: unknown): RecommendationPlatform[] => {
  const values: unknown[] = typeof input === 'string' ? input.split(',') : Array.isArray(input) ? input : []
  const selected = new Set(values.map(value => typeof value === 'string' ? value.trim() : value))
  const platforms = RECOMMENDATION_PLATFORMS.filter(id => selected.has(id))
  return platforms.length ? platforms : [...RECOMMENDATION_PLATFORMS]
}

/** Toggle one platform, preserving at least one; serialize with .join(',') for AppSetting. */
export const toggleRecommendationPlatform = (input: unknown, platform: RecommendationPlatform): RecommendationPlatform[] => {
  const platforms = normalizeRecommendationPlatforms(input)
  if (!RECOMMENDATION_PLATFORMS.includes(platform)) return platforms
  if (platforms.includes(platform)) return platforms.length > 1 ? platforms.filter(id => id !== platform) : platforms
  return normalizeRecommendationPlatforms([...platforms, platform])
}
