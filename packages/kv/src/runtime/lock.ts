import { invariant } from "@vite-hub/internal/invariant"
import { logFailure } from "@vite-hub/internal/runtime/request-log"
import { parseDuration } from "@vite-hub/runtime"
import type { Duration, Result } from "@vite-hub/runtime"
import { unsupportedOperation } from "@vite-hub/runtime/capabilities"

import type { KVCapabilities } from "../capabilities.ts"

import { kvErrorDiagnostics } from "../error-diagnostics.ts"
import { kvInvalidKeyError, kvKeyLimitCodes, kvResult } from "../errors.ts"
import type { KVLock, KVLockAcquisition, KVLockErrorCode, KVLockOptions } from "../types.ts"
import type { RuntimeStorage } from "./hosted-storage.ts"
import { ttlSeconds } from "./ttl.ts"

const firstRetryMs = 25
const maxRetryMs = 500

function waitSeconds(wait: Duration | undefined): number | undefined {
  if (wait === undefined) return 0
  try {
    return parseDuration(wait, "wait") / 1000
  }
  catch {
    return undefined
  }
}

const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms))

/**
 * A lock on `key` built on `setIfAbsent()` with a TTL and `deleteIfEquals()`. Each acquire writes a new random owner
 * token, and the release deletes the key only when it still holds that token.
 */
export function createKVLock(store: string, readCapabilities: () => KVCapabilities, resolveStorage: () => Promise<RuntimeStorage>, key: string, options: KVLockOptions): KVLock {
  async function acquire(): Promise<Result<KVLockAcquisition, KVLockErrorCode>> {
    const keyError = kvInvalidKeyError([key])
    if (keyError) return [keyError, undefined]
    const ttl = ttlSeconds(options.ttl)
    const wait = waitSeconds(options.wait)
    if (ttl === undefined) return [kvErrorDiagnostics.KV_INVALID_TTL(), undefined]
    if (wait === undefined) return [kvErrorDiagnostics.KV_INVALID_WAIT(), undefined]
    const storage = await resolveStorage()
    const capabilities = readCapabilities()
    if (!capabilities.lock) return [unsupportedOperation("KV", capabilities, "lock"), undefined]
    return kvResult("lock", store, async (): Promise<KVLockAcquisition> => {
      const claim = storage.setIfAbsentItem
      const free = storage.deleteIfEqualsItem
      invariant(claim && free, "the driver of every store whose capabilities have lock implements setIfAbsent and deleteIfEquals")
      const owner = globalThis.crypto.randomUUID()
      const deadline = performance.now() + wait * 1000
      let delay = firstRetryMs
      while (true) {
        const started = performance.now()
        if (await claim(key, owner, ttl)) {
          if (performance.now() - started < ttl * 1000) {
            return { acquired: true, release: () => kvResult("lock", store, () => free(key, owner)) }
          }
          await free(key, owner)
          return { acquired: false }
        }
        const left = deadline - performance.now()
        if (left <= 0) return { acquired: false }
        await sleep(Math.min(left, delay / 2 + Math.random() * delay / 2))
        delay = Math.min(delay * 2, maxRetryMs)
      }
    }, kvKeyLimitCodes)
  }

  return {
    acquire,
    async run(fn) {
      const [error, lock] = await acquire()
      if (error) return [error, undefined]
      if (!lock.acquired) return [undefined, { acquired: false }]
      let value
      try {
        value = await fn()
      }
      catch (cause) {
        const [releaseError] = await lock.release()
        if (releaseError) {
          logFailure({ field: "kv", fields: { op: "lock-release", store }, message: "KV could not release a lock after its callback threw", error: releaseError.cause }, () => {
            console.warn(`[vitehub] KV could not release the lock "${key}" after its callback threw. The lock expires after its ttl.`, releaseError)
          })
        }
        throw cause
      }
      const [releaseError] = await lock.release()
      if (releaseError) return [releaseError, undefined]
      return [undefined, { acquired: true, value }]
    },
  }
}
