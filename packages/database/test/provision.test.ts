import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { afterEach, describe, expect, it, vi } from "vitest"

import { createDatabaseProvisionStep, getDatabaseNuxtProvisionStateKey } from "../src/provision.ts"

import type { ProvisionContext } from "@vite-hub/internal/provision"

const directories: string[] = []

afterEach(async () => {
  await Promise.all(directories.splice(0).map(dir => rm(dir, { force: true, recursive: true })))
})

async function createApp() {
  const rootDir = await mkdtemp(join(tmpdir(), "vitehub-db-provision-"))
  directories.push(rootDir)
  const dir = join(rootDir, "server", "databases", "primary")
  await mkdir(dir, { recursive: true })
  await writeFile(join(dir, "index.ts"), [
    "import { defineDatabase } from '@vite-hub/database'",
    "export default defineDatabase({",
    "  name: 'primary',",
    "  cloudflare: { binding: 'DB', databaseName: 'vitehub-playground-db' },",
    "  schema: {},",
    "})",
    "",
  ].join("\n"), "utf8")
  return rootDir
}

async function createDefaultApp() {
  const rootDir = await mkdtemp(join(tmpdir(), "vitehub-db-provision-default-"))
  directories.push(rootDir)
  return rootDir
}

function jsonResponse(body: unknown) {
  return new Response(JSON.stringify(body), { headers: { "content-type": "application/json" } })
}

function provisionContext(fetchImpl: typeof globalThis.fetch): ProvisionContext {
  return {
    env: { CLOUDFLARE_ACCOUNT_ID: "acc", CLOUDFLARE_API_TOKEN: "token" },
    fetch: fetchImpl,
    logger: { log: () => {}, warn: () => {} },
  }
}

describe("database provision step", () => {
  it("names the Wrangler login when it skips without credentials", async () => {
    const rootDir = await createApp()
    const warn = vi.fn()
    const fetchImpl = vi.fn<typeof globalThis.fetch>()

    await expect(createDatabaseProvisionStep(() => rootDir).plan({ env: {}, fetch: fetchImpl, logger: { log: () => {}, warn } })).resolves.toEqual([])
    expect(warn).toHaveBeenCalledExactlyOnceWith("database: skipping Cloudflare D1, missing CLOUDFLARE_ACCOUNT_ID/CLOUDFLARE_API_TOKEN. Install Wrangler in the project and run `npx wrangler login`, or set both variables. With more than one Cloudflare account, also set CLOUDFLARE_ACCOUNT_ID.")
    expect(fetchImpl).not.toHaveBeenCalled()
  })

  it("does not create a D1 database that already exists and writes back its id", async () => {
    const rootDir = await createApp()
    const fetchImpl = vi.fn(async (_input: string | URL | Request, init?: RequestInit) => {
      if (init?.method === "POST") throw new Error("must not create existing database")
      return jsonResponse({ success: true, result: [{ name: "vitehub-playground-db", uuid: "uuid-1" }] })
    }) as unknown as typeof globalThis.fetch

    const actions = await createDatabaseProvisionStep(() => rootDir).plan(provisionContext(fetchImpl))
    expect(actions).toHaveLength(1)
    expect(actions[0]!.exists).toBe(true)

    const result = await actions[0]!.apply()
    expect(result.ids).toEqual({ cloudflare: { d1: { primary: "uuid-1" } } })
    expect((fetchImpl as unknown as ReturnType<typeof vi.fn>).mock.calls.some(([, init]) => (init as RequestInit | undefined)?.method === "POST")).toBe(false)
  })

  it("finds an existing D1 database on the second page of the database list", async () => {
    const rootDir = await createApp()
    const requested: Array<{ page: string | null, perPage: string | null }> = []
    const fetchImpl = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      if (init?.method === "POST") throw new Error("must not create existing database")
      const { searchParams } = new URL(String(input))
      requested.push({ page: searchParams.get("page"), perPage: searchParams.get("per_page") })
      return searchParams.get("page") === "2"
        ? jsonResponse({ success: true, result: [{ name: "vitehub-playground-db", uuid: "uuid-late" }], result_info: { count: 1, page: 2, per_page: 100, total_count: 101 } })
        : jsonResponse({ success: true, result: Array.from({ length: 100 }, (_, index) => ({ name: `other-${index}`, uuid: `uuid-${index}` })), result_info: { count: 100, page: 1, per_page: 100, total_count: 101 } })
    }) as unknown as typeof globalThis.fetch

    const actions = await createDatabaseProvisionStep(() => rootDir).plan(provisionContext(fetchImpl))

    expect(requested).toEqual([{ page: "1", perPage: "100" }, { page: "2", perPage: "100" }])
    expect(actions[0]!.exists).toBe(true)
    await expect(actions[0]!.apply()).resolves.toEqual({ ids: { cloudflare: { d1: { primary: "uuid-late" } } } })
  })

  async function writeReplicatedDefinition(rootDir: string) {
    await writeFile(join(rootDir, "server", "databases", "primary", "index.ts"), [
      "import { defineDatabase } from '@vite-hub/database'",
      "export default defineDatabase({",
      "  name: 'primary',",
      "  cloudflare: { binding: 'DB', databaseName: 'vitehub-playground-db', readReplication: true },",
      "  schema: {},",
      "})",
      "",
    ].join("\n"), "utf8")
  }

  function replicationFetch(mode: string) {
    const requests: Array<{ method: string, url: string, body?: unknown }> = []
    const fetchImpl = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      const url = String(input)
      requests.push({ method: init?.method ?? "GET", url, ...(init?.body ? { body: JSON.parse(String(init.body)) } : {}) })
      if (init?.method === "PATCH") return jsonResponse({ success: true, result: { name: "vitehub-playground-db", uuid: "uuid-1", read_replication: { mode: "auto" } } })
      if (new URL(url).pathname.endsWith("/d1/database/uuid-1")) {
        return jsonResponse({ success: true, result: { name: "vitehub-playground-db", uuid: "uuid-1", read_replication: { mode } } })
      }
      return jsonResponse({ success: true, result: [{ name: "vitehub-playground-db", uuid: "uuid-1" }] })
    }) as unknown as typeof globalThis.fetch
    return { fetchImpl, requests }
  }

  it("plans and applies a read replication update for an existing D1 database that does not replicate", async () => {
    const rootDir = await createApp()
    await writeReplicatedDefinition(rootDir)
    const { fetchImpl, requests } = replicationFetch("disabled")

    const actions = await createDatabaseProvisionStep(() => rootDir).plan(provisionContext(fetchImpl))
    expect(actions.map(({ exists, name, pending, update }) => ({ exists, name, pending, update }))).toEqual([
      { exists: true, name: "vitehub-playground-db", pending: true, update: "read replication: disabled -> auto" },
    ])
    expect(requests.every(request => request.method === "GET")).toBe(true)

    await actions[0]!.apply()
    expect(requests.at(-1)).toEqual({
      method: "PATCH",
      url: "https://api.cloudflare.com/client/v4/accounts/acc/d1/database/uuid-1",
      body: { read_replication: { mode: "auto" } },
    })
  })

  it("describes the D1 ids it records without network access", async () => {
    const rootDir = await createApp()

    const recorded = createDatabaseProvisionStep(() => rootDir, { databaseName: "app-db", driver: "cloudflare", nuxtHostResource: true }).recordedState?.({ env: {} }) ?? []

    expect(recorded.map(({ category, declared }) => ({ category, declared }))).toEqual([
      { category: "d1", declared: ["primary"] },
      { category: "d1Nuxt", declared: ["app-db"] },
    ])
    expect(recorded[1]?.deleteHint({ id: "uuid-old", key: getDatabaseNuxtProvisionStateKey("old-db") })).toBe("run `wrangler d1 delete old-db`")
    expect(recorded[1]?.deleteHint({ id: "uuid-old", key: getDatabaseNuxtProvisionStateKey("$(touch /tmp/x)") })).toBe("delete the D1 database in the Cloudflare dashboard")
  })

  it("plans no change for an existing D1 database that already replicates", async () => {
    const rootDir = await createApp()
    await writeReplicatedDefinition(rootDir)
    const { fetchImpl, requests } = replicationFetch("auto")

    const actions = await createDatabaseProvisionStep(() => rootDir).plan(provisionContext(fetchImpl))
    expect(actions[0]).toMatchObject({ exists: true })
    expect(actions[0]!.update).toBeUndefined()
    expect(actions[0]!.pending).toBeUndefined()

    await expect(actions[0]!.apply()).resolves.toEqual({ ids: { cloudflare: { d1: { primary: "uuid-1" } } } })
    expect(requests.map(request => request.method)).toEqual(["GET", "GET"])
  })

  it("creates a missing D1 database and returns its id keyed by definition name", async () => {
    const rootDir = await createApp()
    const fetchImpl = vi.fn(async (_input: string | URL | Request, init?: RequestInit) => {
      if (init?.method === "POST") return jsonResponse({ success: true, result: { name: "vitehub-playground-db", uuid: "uuid-new" } })
      return jsonResponse({ success: true, result: [] })
    }) as unknown as typeof globalThis.fetch

    const actions = await createDatabaseProvisionStep(() => rootDir).plan(provisionContext(fetchImpl))
    expect(actions[0]!.exists).toBe(false)
    const result = await actions[0]!.apply()
    expect(result.ids).toEqual({ cloudflare: { d1: { primary: "uuid-new" } } })
  })

  it("provisions the implicit default Database of a Vite app without a Database Definition", async () => {
    const rootDir = await createDefaultApp()
    const fetchImpl = vi.fn(async () => jsonResponse({ success: true, result: [{ name: "app-db", uuid: "uuid-app" }] })) as unknown as typeof globalThis.fetch

    const actions = await createDatabaseProvisionStep(() => rootDir, { databaseName: "app-db", driver: "cloudflare" }).plan(provisionContext(fetchImpl))

    expect(actions).toHaveLength(1)
    await expect(actions[0]!.apply()).resolves.toEqual({ ids: { cloudflare: { d1: { default: "uuid-app" } } } })
  })

  it("provisions the default database from integration-level Nuxt D1 options", async () => {
    const rootDir = await createDefaultApp()
    const fetchImpl = vi.fn(async () => jsonResponse({
      success: true,
      result: [{ name: "nuxt-content", uuid: "uuid-content" }],
    })) as unknown as typeof globalThis.fetch

    const actions = await createDatabaseProvisionStep(() => rootDir, {
      databaseName: "nuxt-content",
      driver: "cloudflare",
      nuxtHostResource: true,
    }).plan(provisionContext(fetchImpl))

    expect(actions).toHaveLength(1)
    expect(actions[0]).toMatchObject({ exists: true, name: "nuxt-content" })
    await expect(actions[0]!.apply()).resolves.toEqual({
      ids: { cloudflare: { d1Nuxt: { [getDatabaseNuxtProvisionStateKey("nuxt-content")]: "uuid-content" } } },
    })
  })

  it("normalizes the Nuxt D1 provision-state identity", async () => {
    const rootDir = await createDefaultApp()
    const fetchImpl = vi.fn(async () => jsonResponse({
      success: true,
      result: [{ name: " content-db ", uuid: "uuid-content" }],
    })) as unknown as typeof globalThis.fetch

    const actions = await createDatabaseProvisionStep(() => rootDir, {
      databaseName: " content-db ",
      driver: "cloudflare",
      nuxtHostResource: true,
    }).plan(provisionContext(fetchImpl))

    await expect(actions[0]!.apply()).resolves.toEqual({
      ids: { cloudflare: { d1Nuxt: { [getDatabaseNuxtProvisionStateKey("content-db")]: "uuid-content" } } },
    })
  })

  it("coalesces Definition and Nuxt state keys for the same D1 database", async () => {
    const rootDir = await createApp()
    const fetchImpl = vi.fn(async (_input: string | URL | Request, init?: RequestInit) => jsonResponse({
      success: true,
      result: init?.method === "POST" ? { uuid: "shared-id" } : [],
    })) as unknown as typeof globalThis.fetch
    const actions = await createDatabaseProvisionStep(() => rootDir, {
      databaseName: "vitehub-playground-db",
      driver: "cloudflare",
      nuxtHostResource: true,
    }).plan(provisionContext(fetchImpl))

    expect(actions).toHaveLength(1)
    await expect(actions[0]!.apply()).resolves.toEqual({
      ids: { cloudflare: {
        d1: { primary: "shared-id" },
        d1Nuxt: { [getDatabaseNuxtProvisionStateKey("vitehub-playground-db")]: "shared-id" },
      } },
    })
    expect(fetchImpl).toHaveBeenCalledTimes(2)
  })

  it("coalesces multiple Definition keys for the same D1 database", async () => {
    const rootDir = await createApp()
    const secondaryDir = join(rootDir, "server", "databases", "secondary")
    await mkdir(secondaryDir, { recursive: true })
    await writeFile(join(secondaryDir, "index.ts"), [
      "import { defineDatabase } from '@vite-hub/database'",
      "export default defineDatabase({",
      "  name: 'secondary',",
      "  cloudflare: { databaseName: 'vitehub-playground-db' },",
      "  schema: {},",
      "})",
      "",
    ].join("\n"), "utf8")
    const fetchImpl = vi.fn(async () => jsonResponse({
      success: true,
      result: [{ name: "vitehub-playground-db", uuid: "shared-id" }],
    })) as unknown as typeof globalThis.fetch

    const actions = await createDatabaseProvisionStep(() => rootDir).plan(provisionContext(fetchImpl))

    expect(actions).toHaveLength(1)
    await expect(actions[0]!.apply()).resolves.toEqual({
      ids: { cloudflare: { d1: { primary: "shared-id", secondary: "shared-id" } } },
    })
  })
  describe("with a set cloudflare.databaseId", () => {
    async function writeDefinition(rootDir: string, cloudflare: string) {
      await writeFile(join(rootDir, "server", "databases", "primary", "index.ts"), [
        "import { defineDatabase } from '@vite-hub/database'",
        "export default defineDatabase({",
        "  name: 'primary',",
        `  cloudflare: ${cloudflare},`,
        "  schema: {},",
        "})",
        "",
      ].join("\n"), "utf8")
    }

    function fakeD1ApiWithProdAndPreview() {
      const databases = new Map([
        ["prod-id", { name: "prod-db", uuid: "prod-id", read_replication: { mode: "disabled" } }],
        ["preview-id", { name: "preview-db", uuid: "preview-id", read_replication: { mode: "disabled" } }],
      ])
      const requests: string[] = []
      const fetchImpl = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
        const method = init?.method ?? "GET"
        const path = new URL(String(input)).pathname.replace("/client/v4/accounts/acc", "")
        requests.push(`${method} ${path}`)
        if (path === "/d1/database" && method === "GET") return jsonResponse({ success: true, result: [...databases.values()].map(({ name, uuid }) => ({ name, uuid })) })
        if (path === "/d1/database" && method === "POST") {
          const body = JSON.parse(String(init?.body)) as { name: string }
          databases.set("NEW-ID", { name: body.name, uuid: "NEW-ID", read_replication: { mode: "disabled" } })
          return jsonResponse({ success: true, result: databases.get("NEW-ID") })
        }
        const database = databases.get(decodeURIComponent(path.slice("/d1/database/".length)))
        if (!database) return new Response(JSON.stringify({ success: false, errors: [{ code: 7404, message: "not found" }] }), { status: 404 })
        if (method === "PATCH") database.read_replication = { mode: "auto" }
        return jsonResponse({ success: true, result: database })
      }) as unknown as typeof globalThis.fetch
      return { databases, fetchImpl, requests }
    }

    it("turns on read replication for that id, not for the database with the name", async () => {
      const rootDir = await createApp()
      await writeDefinition(rootDir, "{ binding: 'DB', databaseId: 'preview-id', databaseName: 'prod-db', readReplication: true }")
      const { databases, fetchImpl, requests } = fakeD1ApiWithProdAndPreview()

      const actions = await createDatabaseProvisionStep(() => rootDir).plan(provisionContext(fetchImpl))
      expect(actions.map(({ exists, name, pending, update }) => ({ exists, name, pending, update }))).toEqual([
        { exists: true, name: "preview-db", pending: true, update: "read replication: disabled -> auto" },
      ])
      await expect(actions[0]!.apply()).resolves.toEqual({})

      expect(databases.get("preview-id")!.read_replication.mode).toBe("auto")
      expect(databases.get("prod-id")!.read_replication.mode).toBe("disabled")
      expect(requests).toEqual(["GET /d1/database/preview-id", "PATCH /d1/database/preview-id"])
    })

    it("uses the Definition id from the project environment without writing state", async () => {
      const rootDir = await createApp()
      await writeDefinition(rootDir, "{ binding: 'DB', databaseId: env({ source: env.source('TEST_PROJECT_D1_ID') }), databaseName: 'prod-db', readReplication: true }")
      const { fetchImpl, requests } = fakeD1ApiWithProdAndPreview()
      const context = provisionContext(fetchImpl)
      context.env.TEST_PROJECT_D1_ID = "preview-id"

      const actions = await createDatabaseProvisionStep(() => rootDir).plan(context)
      await expect(actions[0]!.apply()).resolves.toEqual({})
      expect(requests).toEqual(["GET /d1/database/preview-id", "PATCH /d1/database/preview-id"])
    })

    it("looks up the current name even when the Definition has a saved id", async () => {
      const rootDir = await createApp()
      await writeDefinition(rootDir, "{ binding: 'DB', databaseName: 'preview-db', readReplication: true }")
      await mkdir(join(rootDir, ".vitehub"))
      await writeFile(join(rootDir, ".vitehub", "provision.json"), JSON.stringify({ cloudflare: { d1: { primary: "prod-id" } } }))
      const { fetchImpl, requests } = fakeD1ApiWithProdAndPreview()

      const actions = await createDatabaseProvisionStep(() => rootDir).plan(provisionContext(fetchImpl))
      await expect(actions[0]!.apply()).resolves.toEqual({ ids: { cloudflare: { d1: { primary: "preview-id" } } } })
      expect(requests).toEqual(["GET /d1/database", "GET /d1/database/preview-id", "PATCH /d1/database/preview-id"])
    })

    it("does not create a database or save an id when no database has the name", async () => {
      const rootDir = await createApp()
      await writeDefinition(rootDir, "{ binding: 'DB', databaseId: 'preview-id', databaseName: 'missing-db' }")
      const { databases, fetchImpl, requests } = fakeD1ApiWithProdAndPreview()

      const actions = await createDatabaseProvisionStep(() => rootDir).plan(provisionContext(fetchImpl))
      await Promise.all(actions.map(action => action.apply()))

      expect(actions).toEqual([])
      expect(requests).toEqual([])
      expect(databases.has("NEW-ID")).toBe(false)
    })

    it("plans no change when that database already replicates", async () => {
      const rootDir = await createApp()
      await writeDefinition(rootDir, "{ binding: 'DB', databaseId: 'preview-id', databaseName: 'prod-db', readReplication: true }")
      const { databases, fetchImpl, requests } = fakeD1ApiWithProdAndPreview()
      databases.get("preview-id")!.read_replication.mode = "auto"

      const actions = await createDatabaseProvisionStep(() => rootDir).plan(provisionContext(fetchImpl))
      expect(actions.map(({ exists, pending }) => ({ exists, pending }))).toEqual([{ exists: true, pending: undefined }])
      await expect(actions[0]!.apply()).resolves.toEqual({})
      expect(requests).toEqual(["GET /d1/database/preview-id"])
    })

    it.each([undefined, "prod-db"])("plans replication for a Nuxt D1 id with databaseName %s", async (databaseName) => {
      const rootDir = await createDefaultApp()
      const { fetchImpl, requests } = fakeD1ApiWithProdAndPreview()

      const step = createDatabaseProvisionStep(() => rootDir, {
        databaseId: "preview-id",
        ...(databaseName ? { databaseName } : {}),
        driver: "cloudflare",
        nuxtHostResource: true,
        readReplication: true,
      })
      const context = provisionContext(fetchImpl)
      expect(step.hasResources?.(context)).toBe(true)
      const actions = await step.plan(context)
      await expect(actions[0]!.apply()).resolves.toEqual({})

      expect(requests).toEqual(["GET /d1/database/preview-id", "PATCH /d1/database/preview-id"])
    })
  })

  it("uses the Nuxt D1 name from the project environment in status and planning", async () => {
    const rootDir = await createDefaultApp()
    const step = createDatabaseProvisionStep(() => rootDir, {
      databaseName: { kind: "env-variable", source: { kind: "env", name: "TEST_PROJECT_D1_NAME" } },
      driver: "cloudflare",
      nuxtHostResource: true,
    })
    const fetchImpl = vi.fn(async () => jsonResponse({ success: true, result: [{ name: "preview-db", uuid: "preview-id" }] }))
    const context = provisionContext(fetchImpl)
    context.env.TEST_PROJECT_D1_NAME = "preview-db"

    expect(step.recordedState?.(context)?.find(category => category.category === "d1Nuxt")?.declared).toEqual(["preview-db"])
    const actions = await step.plan(context)
    await expect(actions[0]!.apply()).resolves.toEqual({ ids: { cloudflare: { d1Nuxt: { "preview-db": "preview-id" } } } })
  })
})
