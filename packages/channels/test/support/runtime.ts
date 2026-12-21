import { createClient } from "@libsql/client"
import { drizzle } from "drizzle-orm/libsql"
import { onTestFinished, vi } from "vitest"

import { bluesky as blueskyProvider } from "../../../connections/src/bluesky.ts"
import { defineConnection } from "../../../connections/src/definition.ts"
import { getConnectionsRuntime, setConnectionsRuntimeConfig } from "../../../connections/src/runtime/state.ts"
import { createDatabaseConnectionStore } from "../../../connections/src/store.ts"
import { runIdempotent } from "../../../database/src/runtime/idempotency.ts"
import { createDatabaseLeaseStore } from "../../../database/src/runtime/leases.ts"
import { installChannelKV } from "../../src/runtime/optional-kv.ts"
import { setChannelRuntimeRegistry } from "../../src/runtime/state.ts"
import { HANDLE, PASSWORD } from "../conformance/fake-pds.ts"

import type { IdempotencyDatabase } from "../../../database/src/runtime/idempotency.ts"
import type { ChannelStore } from "../../src/index.ts"
import type { fakePds } from "../conformance/fake-pds.ts"

export function silenceConsoleInfo() {
  const spy = vi.spyOn(console, "info").mockImplementation(() => {})
  onTestFinished(() => spy.mockRestore())
  return spy
}

export function useRegistry(...args: Parameters<typeof setChannelRuntimeRegistry>): void {
  setChannelRuntimeRegistry(...args)
  onTestFinished(() => setChannelRuntimeRegistry(undefined))
}

export function useFakeTimers(options?: Parameters<typeof vi.useFakeTimers>[0]): void {
  vi.useFakeTimers(options)
  onTestFinished(() => { vi.useRealTimers() })
}

export function cursorStore(values = new Map<string, unknown>()): ChannelStore & { values: Map<string, unknown> } {
  return {
    values,
    withIdempotency: async (_key, fn) => [undefined, await fn()],
    cursors: { get: async key => values.get(key), set: async (key, value) => void values.set(key, value) },
  }
}

export function databaseStore(db: IdempotencyDatabase): ChannelStore {
  return {
    useLeases: () => createDatabaseLeaseStore(db),
    withIdempotency: (key, fn, options) => runIdempotent(db, key, fn, options),
  }
}

export function createFakeKV() {
  const values = new Map<string, unknown>()
  const module = {
    kv: {
      delete: async (key: string) => {
        values.delete(key)
        return [null, undefined]
      },
      get: async (key: string) => [null, values.get(key) ?? null],
      set: async (key: string, value: unknown) => {
        values.set(key, value)
        return [null, undefined]
      },
    },
  }
  return { module, values }
}

export function useFakeKV() {
  const kv = createFakeKV()
  installChannelKV(kv.module as never)
  onTestFinished(() => installChannelKV(undefined))
  return kv
}

export async function setupBlueskyConnection(pds: ReturnType<typeof fakePds>, signIn = true): Promise<void> {
  const store = createDatabaseConnectionStore({
    activityRetention: false,
    db: drizzle({ client: createClient({ url: ":memory:" }) }),
    encryptionKeys: [new Uint8Array(32).fill(3)],
  })
  setConnectionsRuntimeConfig({
    definitions: { bluesky: defineConnection({ provider: blueskyProvider({ handle: HANDLE, service: pds.origin }) }) },
    fetch: pds.fetch,
    store,
  })
  if (signIn) {
    await getConnectionsRuntime().setKey({ actor: "user:admin", key: PASSWORD, name: "bluesky" })
  }
}
