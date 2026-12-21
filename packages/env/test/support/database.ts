import { createClient } from "@libsql/client"
import { drizzle } from "drizzle-orm/libsql"
import { onTestFinished, vi } from "vitest"

import { createEnvBridge } from "../../src/bridge.ts"
import { createDatabaseEnvStore } from "../../src/database.ts"

import type { Mock } from "vitest"
import type { EnvBridgeOptions } from "../../src/bridge.ts"

export function openTestDb(url = ":memory:") {
  const client = createClient({ url })
  onTestFinished(() => {
    client.close()
  })
  return { client, db: drizzle({ client }) }
}

export function createTestEnvStore(options: {
  db?: ReturnType<typeof openTestDb>["db"]
  encryptionKey?: Uint8Array
  encryptionKeys?: Uint8Array[]
  namespace?: string
  previews?: boolean
  url?: string
} = {}) {
  const opened = options.db ? undefined : openTestDb(options.url)
  const db = options.db ?? opened!.db
  const encryptionKeys = options.encryptionKeys ?? [options.encryptionKey ?? new Uint8Array(32).fill(7)]
  const store = createDatabaseEnvStore({
    db,
    encryptionKeys,
    namespace: options.namespace,
    previews: options.previews,
  })
  return { client: opened?.client, db, store }
}

export function createTestBridge(options: {
  db?: ReturnType<typeof openTestDb>["db"]
  emit?: Mock<NonNullable<EnvBridgeOptions["emit"]>>
  encryptionKey?: Uint8Array
  namespace?: string
  previews?: boolean
  runtimeActor?: EnvBridgeOptions["runtimeActor"]
  runtimeAttribution?: EnvBridgeOptions["runtimeAttribution"]
  url?: string
} = {}) {
  const { client, db, store } = createTestEnvStore(options)
  const emit = options.emit ?? vi.fn<NonNullable<EnvBridgeOptions["emit"]>>()
  const bridge = createEnvBridge({
    ...store,
    emit,
    runtimeActor: options.runtimeActor ?? { id: "runtime", kind: "service" },
    runtimeAttribution: options.runtimeAttribution,
  })
  return { bridge, client, db, emit, store }
}
