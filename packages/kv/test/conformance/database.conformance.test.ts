import { randomUUID } from "node:crypto"
import { mkdtemp, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { createClient } from "@libsql/client"

import { createDrizzleSqliteAdapter } from "../../../database/src/runtime/drizzle-adapter.ts"
import { createLibsqlDrizzle } from "../../../database/src/runtime/libsql-drizzle.ts"
import { databaseCapabilities } from "../../src/capabilities.ts"
import { createHostedKVStorage } from "../../src/runtime/hosted-storage.ts"
import { defineKVConformance } from "./spec.ts"

const root = await mkdtemp(join(tmpdir(), "vitehub-kv-conformance-"))
const url = `file:${join(root, "kv.db")}`
const client = createClient({ url })
const db = createDrizzleSqliteAdapter({ name: "default", connection: { url } }, {}, {
  libsql: { createClient: () => client, drizzle: createLibsqlDrizzle },
  missingConnection: "a libSQL URL",
  requireRemoteUrl: false,
})

defineKVConformance({
  capabilities: databaseCapabilities,
  driver: "database",
  expiry: 1,
  async open(name) {
    return createHostedKVStorage({ store: { database: "default", driver: "database", namespace: `${name}-${randomUUID()}` } }, "default", async () => ({ default: { db } }))
  },
  async teardown() {
    client.close()
    await rm(root, { force: true, recursive: true })
  },
})
