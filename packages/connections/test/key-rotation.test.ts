import { afterEach, expect, it, vi } from "vitest"

vi.mock("#vitehub/connections/registry", () => ({ default: {}, activityRetention: undefined, database: undefined, docs: undefined }))

import { getConnectionsRuntime, installConnectionsRegistry } from "../src/runtime/state.ts"
import { createDatabaseConnectionStore } from "../src/store.ts"
import { createCliHarness } from "./support/http.ts"
import { openSqliteStore } from "./support/store.ts"

const keyA = Buffer.alloc(32, 1)
const keyB = Buffer.alloc(32, 2)

afterEach(() => {
  vi.unstubAllEnvs()
})

function useDatabase(db: ReturnType<typeof openSqliteStore>["db"]) {
  installConnectionsRegistry({ activityRetention: false, database: async () => db, default: {}, docs: undefined })
}

it("rotates stored tokens to the first key of VITEHUB_CONNECTIONS_KEYS with the CLI", async () => {
  const { db, store: old } = openSqliteStore({ encryptionKeys: [keyA] })
  const written = await old.secrets.replace({ key: "connection/mail", value: "token", expectedRevision: null })

  vi.stubEnv("VITEHUB_CONNECTIONS_KEY", keyA.toString("base64"))
  vi.stubEnv("VITEHUB_CONNECTIONS_KEYS", `${keyB.toString("hex")}, ${keyA.toString("base64")}`)
  useDatabase(db)
  const cli = createCliHarness({ openBrowser: false, runtime: () => getConnectionsRuntime(), url: "http://127.0.0.1:4741" })
  expect(await cli.run("rotate-key", ["--json"])).toBe(0)
  expect(cli.output.stderr).toBe("")
  expect(JSON.parse(cli.output.stdout)).toEqual({ rotated: 1, skipped: 0 })

  vi.stubEnv("VITEHUB_CONNECTIONS_KEY", "")
  vi.stubEnv("VITEHUB_CONNECTIONS_KEYS", keyB.toString("base64"))
  useDatabase(db)
  expect(await createDatabaseConnectionStore({ db, encryptionKeys: [keyB] }).secrets.read("connection/mail")).toEqual({ value: "token", revision: written.revision })
  expect(await getConnectionsRuntime().rotateKey()).toEqual({ rotated: 0, skipped: 1 })
})

it("tells users to correct an invalid keyring entry even if the single key is valid", async () => {
  vi.stubEnv("VITEHUB_CONNECTIONS_KEY", keyA.toString("base64"))
  vi.stubEnv("VITEHUB_CONNECTIONS_KEYS", `${keyB.toString("base64")},short`)
  const { db } = openSqliteStore()
  useDatabase(db)
  await expect(getConnectionsRuntime().rotateKey()).rejects.toMatchObject({
    code: "CONNECTIONS_NOT_CONFIGURED",
    fix: expect.stringContaining("Keep the keys that decrypt stored tokens"),
  })

  vi.stubEnv("VITEHUB_CONNECTIONS_KEYS", keyB.toString("base64"))
  useDatabase(db)
  expect(await getConnectionsRuntime().rotateKey()).toEqual({ rotated: 0, skipped: 0 })
})

it("tells users how to add a missing encryption key", async () => {
  vi.stubEnv("VITEHUB_CONNECTIONS_KEY", "")
  vi.stubEnv("VITEHUB_CONNECTIONS_KEYS", "")
  const { db } = openSqliteStore()
  useDatabase(db)
  await expect(getConnectionsRuntime().rotateKey()).rejects.toMatchObject({
    code: "CONNECTIONS_NOT_CONFIGURED",
    fix: expect.stringContaining("openssl rand -base64 32"),
  })
})
