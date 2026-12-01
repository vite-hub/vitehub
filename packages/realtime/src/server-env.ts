import { realtimeNamespaceVariable, realtimePostgresUrlVariable } from "./bus.ts"
import { realtimeRedisUrlPattern } from "./redis-env.ts"

import type { PackageServerEnvFields } from "@vite-hub/internal/build/vite"

import type { RealtimeNodeDriver } from "./bus.ts"

/**
 * The Server Env fields of the variables that `realtimeDeploymentEnv()` lists for the same driver and host, so Setup
 * pages show the bus that carries Realtime messages between server instances.
 */
export function realtimeServerEnv(
  input: { driver: RealtimeNodeDriver | "cloudflare" | "memory", postgresDatabase: boolean },
  host: string,
): PackageServerEnvFields {
  if ((host !== "node" && host !== "vercel") || input.driver === "cloudflare" || input.driver === "memory") return {}
  const namespace = { names: [realtimeNamespaceVariable], secret: false, description: "The prefix that keeps the Realtime messages of this app apart from other apps on the same bus." }
  const redisUrl = { names: ["REDIS_URL", "KV_URL"], sourcePatterns: { REDIS_URL: "\\S", KV_URL: realtimeRedisUrlPattern }, secret: true, description: "The Redis URL of the bus that carries Realtime messages between server instances." }
  const postgresUrl = { names: [realtimePostgresUrlVariable], secret: true, description: "The Postgres URL of the bus that carries Realtime messages between server instances." }
  if (input.driver === "redis") return { redisUrl, namespace }
  if (input.driver === "postgres") return { postgresUrl, namespace }
  return { redisUrl, postgresUrl, namespace }
}
