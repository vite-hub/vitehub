export const realtimeRedisUrlPattern = "^rediss?://"

export function readRealtimeRedisUrl(env: Record<string, string | undefined>): { source: "REDIS_URL" | "KV_URL", url: string } | undefined {
  const redis = env.REDIS_URL?.trim()
  if (redis) return { source: "REDIS_URL", url: redis }
  const kv = env.KV_URL?.trim()
  return kv && new RegExp(realtimeRedisUrlPattern, "i").test(kv) ? { source: "KV_URL", url: kv } : undefined
}
