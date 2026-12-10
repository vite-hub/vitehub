import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { pathToFileURL } from "node:url"
import { setResolvedFeatureOptions, VITEHUB_SERVER_DIRS } from "@vite-hub/internal/build/vite"
import { createLogger, resolveConfig } from "vite"
import type { DurabilityContribution, DurabilityPluginMetadata } from "@vite-hub/internal/durability"
import type { DBVitePluginAPI } from "@vite-hub/database/vite"
import type { Plugin } from "vite"
import { describe, expect, it, vi } from "vitest"
import { defaultDatabaseD1Binding, agentJournalStateUrl, usesOnlyPostgresDatabases, withCloudflareD1Default, withComments, withConnectionsDatabase, withDataDir } from "../src/storage-config.ts"
import { vitehub } from "../src/index.ts"

import type { ViteHubOptions } from "../src/index.ts"
import { hostManagedAuthorize, productionConsole } from "./support/console-authorize.ts"

async function generatedJournalPlugin(options: ViteHubOptions, command: "build" | "serve", files: Record<string, string> = {}, extra: Plugin[] = [], discoverableAgent = true): Promise<{ durability: readonly DurabilityContribution[], info: string[], plugin: string, tables: string[] }> {
  const root = await mkdtemp(join(tmpdir(), "vitehub-storage-journal-"))
  try {
    for (const [file, contents] of Object.entries({ ...(discoverableAgent ? { "server/agents/support.ts": "export default {}\n" } : {}), ...files })) {
      await mkdir(dirname(join(root, file)), { recursive: true })
      await writeFile(join(root, file), contents)
    }
    const owners = vitehub(options).filter((plugin): plugin is Plugin => !!plugin && typeof plugin === "object" && "name" in plugin && (plugin.name === "vite-hub/agent-invocations" || plugin.name === "@vite-hub/database/vite"))
    const plugin = owners.find(plugin => plugin.name === "vite-hub/agent-invocations")
    const config = plugin?.config
    const configResolved = plugin?.configResolved
    if (!config || !configResolved) throw new TypeError("Expected Agent Invocations config hooks.")
    const info: string[] = []
    if (options.host === "node" && command === "build") {
      await resolveConfig({ root, configFile: false, customLogger: { ...createLogger("silent"), info: message => { info.push(message) } }, plugins: [...owners, ...extra] }, command)
    }
    else {
      await Reflect.apply("handler" in config ? config.handler : config, {}, [{ root, [VITEHUB_SERVER_DIRS]: [join(root, "server")] }, { command, mode: command === "build" ? "production" : "development" }])
      await Reflect.apply("handler" in configResolved ? configResolved.handler : configResolved, {}, [{ root, logger: { info: (message: string) => info.push(message), warn: vi.fn() } }])
    }
    const durability = (plugin && "vitehub" in plugin ? (plugin.vitehub as DurabilityPluginMetadata).durability?.() : undefined) ?? []
    const database = owners.find((owner): owner is Plugin<DBVitePluginAPI> => owner.name === "@vite-hub/database/vite")
    const tables = database?.api?.getConfig()?.tableContributionsByDatabase.default?.map(table => table.name) ?? []
    return { durability, info, plugin: await readFile(join(root, ".vitehub/nitro/agent/invocations.mjs"), "utf8"), tables }
  }
  finally {
    await rm(root, { force: true, recursive: true })
  }
}

describe("Node storage defaults", () => {
  it("puts enabled local stores under the explicit directory", () => {
    const dataDir = "/var/lib/app data"
    expect(withDataDir({ host: "node", dataDir, agent: true, console: { auth: false }, kv: true, blob: true, workspace: true })).toMatchObject({
      agent: { providers: { state: { driver: "libsql", url: pathToFileURL(join(dataDir, "agent-state.sqlite")).href } } },
      console: { auth: false },
      kv: { driver: "fs-lite", base: join(dataDir, "kv") },
      blob: { driver: "fs", base: join(dataDir, "blob") },
      workspace: { root: join(dataDir, "workspaces") },
    })
  })

  it.each(["serve", "build"] as const)("keeps the default Agent journal under dataDir during %s, with the Console on or off", async (command) => {
    const dataDir = "/var/lib/app data"
    const databaseUrl = JSON.stringify(pathToFileURL(join(dataDir, "agent-invocations.sqlite")).href)
    for (const options of [{ host: "node", dataDir, agent: true }, { host: "node", dataDir, agent: true, console: command === "build" ? productionConsole : { auth: false } }] satisfies ViteHubOptions[]) {
      const { plugin } = await generatedJournalPlugin(options, command)
      expect(plugin).toContain(`default: {"databaseUrl":${databaseUrl}}`)
      expect(plugin).toContain("journal: { projectRoot: ")
      if (command === "build") expect(plugin).toContain("defaultFileInCwd: true")
      else expect(plugin).not.toContain("defaultFileInCwd")
    }
    const explicit = withDataDir({ host: "node", dataDir, agent: { invocations: { databaseUrl: "libsql://journal.example.com", retention: { maxAge: "14d" } } } })
    expect(explicit.agent).toEqual({ invocations: { databaseUrl: "libsql://journal.example.com", retention: { maxAge: "14d" } }, providers: { state: { driver: "libsql", url: pathToFileURL(join(dataDir, "agent-state.sqlite")).href } } })
    expect(withDataDir({ host: "node", dataDir, agent: { invocations: "memory" } }).agent).toMatchObject({ invocations: "memory" })
  })

  it("preserves explicit storage and disabled Agents", () => {
    const options = {
      host: "node" as const,
      dataDir: "/var/lib/app",
      agent: false as const,
      console: { auth: false as const, authorize: hostManagedAuthorize },
      kv: { driver: "upstash" as const, url: "https://kv.example.com", token: "fixture" },
      blob: { driver: "fs" as const, base: "/existing/uploads" },
      workspace: { root: "/existing/workspaces" },
    }
    expect(withDataDir(options)).toEqual(options)
  })

  it("keeps remote agent state and does not enable disabled services", () => {
    const options = { host: "node" as const, dataDir: "/var/lib/app", agent: { invocations: false as const, providers: { state: { driver: "libsql" as const, url: "libsql://state.example.com" } } }, kv: false as const, blob: false as const }
    expect(withDataDir(options)).toEqual(options)
  })

  it("gives named local stores separate directories and preserves remote stores", () => {
    const result = withDataDir({ host: "node", dataDir: "/var/lib/app", kv: { stores: { first: { driver: "fs-lite" }, second: { driver: "fs-lite" } } }, blob: { stores: { uploads: { driver: "fs" }, external: { driver: "vercel", token: "fixture" } } } })
    expect(result.kv).toEqual({ stores: { first: { driver: "fs-lite", base: "/var/lib/app/kv/first" }, second: { driver: "fs-lite", base: "/var/lib/app/kv/second" } } })
    expect(result.blob).toEqual({ stores: { uploads: { driver: "fs", base: "/var/lib/app/blob/uploads" }, external: { driver: "vercel", token: "fixture" } } })
  })

  it("ignores inherited named stores when applying local defaults", () => {
    const kv = Object.assign(Object.create({ stores: { inherited: { driver: "fs-lite" as const } } }), {
      driver: "upstash" as const,
      url: "https://kv.example.com",
      token: "token",
    })
    const blob = Object.assign(Object.create({ stores: { inherited: { driver: "fs" as const } } }), {
      driver: "vercel" as const,
      token: "token",
    })
    const result = withDataDir({ host: "node", dataDir: "/tmp/app", kv, blob } as ViteHubOptions)
    expect(result.kv).toEqual({ driver: "upstash", url: "https://kv.example.com", token: "token" })
    expect(result.blob).toEqual({ driver: "vercel", token: "token" })
  })

  it("rejects local storage on hosted ephemeral hosts through the public API", () => {
    for (const host of ["cloudflare", "vercel", "netlify", "deno"] as const) {
      expect(() => vitehub({ host, dataDir: "/data" })).toThrow("dataDir requires the node host")
    }
    expect(() => vitehub({ host: "node", dataDir: "  " })).toThrow("non-empty")
  })

  it("rejects malformed dataDir values with the configuration diagnostic", () => {
    for (const host of ["node", "cloudflare", "vercel", "netlify", "deno"] as const) {
      for (const dataDir of [null, 1, {}, [], "", "  "]) {
        expect(() => vitehub({ host, dataDir } as unknown as ViteHubOptions)).toThrow("non-empty directory path")
      }
    }
  })

  it("passes a file Agent State URL to the default journal on the node host", async () => {
    const state = { driver: "libsql" as const, url: "file:.data/agent-state.db" }
    const { durability, plugin } = await generatedJournalPlugin({ host: "node", agent: { providers: { state } } }, "build")
    expect(plugin).toContain(`stateUrl: "file:.data/agent-state.db"`)
    expect(durability).toMatchObject([
      { input: { store: "file", stateUrl: "file:.data/agent-state.db" }, primitive: "agent-invocations" },
      { export: "agentChatStreamsDurability", input: { store: "file", stateUrl: "file:.data/agent-state.db" }, primitive: "agent-chat-streams" },
    ])
    const stateUrl = (url: string, host: ViteHubOptions["host"] = "node") => agentJournalStateUrl({ host, agent: { providers: { state: { url } } } })
    expect(stateUrl("libsql://state.example.com")).toBeUndefined()
    expect(stateUrl("file:.data/agent-state.db", "vercel")).toBeUndefined()
    expect(agentJournalStateUrl({ host: "node", agent: { invocations: { databaseUrl: "libsql://journal.example.com" }, providers: { state } } })).toBeUndefined()
    expect(agentJournalStateUrl({ host: "node", agent: { invocations: false, providers: { state } } })).toBeUndefined()
  })

  it("keeps existing defaults when no directory is supplied", () => {
    const options = { host: "node" as const, agent: true }
    expect(withDataDir(options)).toBe(options)
  })
})

describe("Default Agent journal host defaults", () => {
  const cloudflare = { host: "cloudflare", agent: true, database: { driver: "cloudflare", binding: "DB" } } satisfies ViteHubOptions

  it("does not select an unprovisioned explicit D1 binding", async () => {
    const { info, plugin } = await generatedJournalPlugin(cloudflare, "build")
    expect(plugin).not.toContain("cloudflare:workers")
    expect(info).toEqual([])
  })

  it("reads the D1 binding from the default Database Definition", async () => {
    const definition = `import { defineDatabase } from "vite-hub/database"\nexport default defineDatabase({ cloudflare: { binding: "APP_DB", databaseName: "app" }, schema: {} })\n`
    const { plugin } = await generatedJournalPlugin({ ...cloudflare, database: true }, "build", { "server/databases/default.ts": definition })
    expect(plugin).toContain(`d1: { binding: "APP_DB",`)
    const withoutDefinition = await generatedJournalPlugin({ ...cloudflare, database: true }, "build")
    expect(withoutDefinition.plugin).not.toContain("cloudflare:workers")
  })

  it("reads the D1 binding from the only named Database and skips ambiguous ones", async () => {
    const named = (name: string, binding: string) => `export default defineDatabase({ name: "${name}", cloudflare: { binding: "${binding}", databaseName: "${name}" }, schema: {} })\n`
    const only = await generatedJournalPlugin({ ...cloudflare, database: true }, "build", { "server/databases/app/index.ts": named("app", "APP_DB") })
    expect(only.plugin).toContain('d1: { binding: "APP_DB",')
    const ambiguous = await generatedJournalPlugin({ ...cloudflare, database: true }, "build", {
      "server/databases/app/index.ts": named("app", "APP_DB"),
      "server/databases/audit/index.ts": named("audit", "AUDIT_DB"),
    })
    expect(ambiguous.plugin).not.toContain("cloudflare:workers")
  })

  it("reads the D1 binding from the Database project root", async () => {
    const { plugin } = await generatedJournalPlugin({ ...cloudflare, database: { projectRoot: "data" } }, "build", {
      "server/databases/default.ts": 'export default defineDatabase({ cloudflare: { binding: "APP_DB", databaseName: "app" }, schema: {} })\n',
      "data/server/databases/default.ts": 'export default defineDatabase({ cloudflare: { binding: "DATA_DB", databaseName: "data" }, schema: {} })\n',
    })
    expect(plugin).toContain('d1: { binding: "DATA_DB",')
    expect(plugin).not.toContain('d1: { binding: "APP_DB",')
  })

  it.each([
    ['cloudflare: { binding: "APP_DB", databaseName: "app" },', "APP_DB"],
    ['cloudflare: { databaseName: "app" },', "JOURNAL_DB"],
    ["", "JOURNAL_DB"],
  ])("selects the effective D1 binding with Definition config %s", async (config, binding) => {
    const { plugin } = await generatedJournalPlugin({ ...cloudflare, database: { driver: "cloudflare", binding: "JOURNAL_DB" } }, "build", {
      "server/databases/default.ts": `export default defineDatabase({ ${config} schema: {} })\n`,
    })
    expect(plugin).toContain(`d1: { binding: "${binding}",`)
  })

  it("keeps the local libSQL journal during Cloudflare development", async () => {
    const { info, plugin } = await generatedJournalPlugin(cloudflare, "serve")
    expect(plugin).toContain("journal: { projectRoot: ")
    expect(plugin).not.toContain("cloudflare:workers")
    expect(info).toEqual([])
  })

  it("installs the same D1 journal with the Console on", async () => {
    const definition = 'export default defineDatabase({ cloudflare: { binding: "APP_DB", databaseName: "app" }, schema: {} })\n'
    const off = await generatedJournalPlugin({ ...cloudflare, database: true }, "build", { "server/databases/default.ts": definition })
    const on = await generatedJournalPlugin({ ...cloudflare, database: true, console: productionConsole }, "build", { "server/databases/default.ts": definition })
    expect(off.plugin).toContain('d1: { binding: "APP_DB",')
    expect(off.info).toEqual(["[vitehub] Agent Invocation journal: D1 binding APP_DB, table vitehub_agent_invocations. The journal creates the table on first use."])
    expect(on.plugin.replace(/"\/[^"]*"/g, "ROOT")).toBe(off.plugin.replace(/"\/[^"]*"/g, "ROOT"))
  })

  it("keeps libSQL on Node and when the journal database URL is explicit", async () => {
    const node = await generatedJournalPlugin({ ...cloudflare, host: "node" }, "build")
    expect(node.plugin).not.toContain("cloudflare:workers")
    const explicit = await generatedJournalPlugin({ ...cloudflare, agent: { invocations: { databaseUrl: "libsql://journal.example.com" } }, database: true }, "build", {
      "server/databases/default.ts": 'export default defineDatabase({ cloudflare: { binding: "APP_DB", databaseName: "app" }, schema: {} })\n',
    })
    expect(explicit.plugin).toContain(`"databaseUrl":"libsql://journal.example.com"`)
    expect(explicit.plugin).not.toContain("cloudflare:workers")
  })

  it("rejects a local journal file in a Cloudflare production build", async () => {
    await expect(generatedJournalPlugin({ ...cloudflare, agent: { invocations: { databaseUrl: "file:journal.sqlite" } } }, "build"))
      .rejects.toThrow(expect.objectContaining({ code: "VITE_HUB_B0021" }))
    await expect(generatedJournalPlugin({ ...cloudflare, agent: { invocations: { databaseUrl: "file:journal.sqlite" } } }, "serve")).resolves.toBeDefined()
  })

  it("fails the build for the removed Console journal options", () => {
    for (const key of ["databaseUrl", "observations", "retention"]) {
      expect(() => vitehub({ host: "node", agent: true, console: { auth: false, [key]: {} } as ViteHubOptions["console"] }))
        .toThrow(expect.objectContaining({ code: "VITE_HUB_B0020", message: expect.stringContaining(`agent: { invocations: { ${key} } }`) }))
    }
  })

  it("resolves the D1 binding from the Database options", () => {
    expect(defaultDatabaseD1Binding("cloudflare", { driver: "cloudflare" })).toBeUndefined()
    expect(defaultDatabaseD1Binding("cloudflare", { driver: "cloudflare", binding: " JOURNAL " })).toBeUndefined()
    expect(defaultDatabaseD1Binding("cloudflare", true)).toBeUndefined()
    expect(defaultDatabaseD1Binding("cloudflare", { connection: { url: "libsql://db.example.com" } })).toBeUndefined()
    expect(defaultDatabaseD1Binding("vercel", { driver: "cloudflare" })).toBeUndefined()
  })
})

describe("Default Agent journal on a Node Postgres Database", () => {
  const postgres = { "server/databases/default.ts": 'export default defineDatabase({ dialect: "postgresql", driver: "node-postgres", schema: {} })\n' }
  const sqlite = { "server/databases/default.ts": "export default defineDatabase({ schema: {} })\n" }
  const nodeAgent = { host: "node", agent: true } satisfies ViteHubOptions
  const node = { ...nodeAgent, database: true } satisfies ViteHubOptions

  it.each([node, nodeAgent])("stores the default journal in the Postgres default Database with %j", async (options) => {
    const { durability, info, plugin } = await generatedJournalPlugin(options, "build", postgres)
    expect(plugin).toContain('database: "default"')
    const input = { database: "default", defaultJournal: true, store: "database" }
    expect(durability).toMatchObject([
      { input, primitive: "agent-invocations" },
      { input, primitive: "agent-chat-streams" },
    ])
    expect(info).toEqual(["[vitehub] Agent Invocation journal: the Postgres default Database. Its migrations create the journal tables."])
  })

  it("uses the Database owner's contributed dialect and discovery root", async () => {
    const contribution = { name: "feature/vite", vitehub: { databases: [{ name: "feature", dialect: "postgresql", reason: "Test." }] } }
    const movedDatabase: Plugin = { name: "move-database", config: config => setResolvedFeatureOptions(config, "database", { projectRoot: "storage" }) }
    const implicit = await generatedJournalPlugin(node, "build", {}, [contribution])
    const moved = await generatedJournalPlugin(node, "build", { ...sqlite, "storage/server/databases/default.ts": postgres["server/databases/default.ts"] }, [movedDatabase])
    for (const journal of [implicit, moved]) {
      expect(journal.plugin).toContain('database: "default"')
      expect(journal.durability[0]).toMatchObject({ input: { database: "default", defaultJournal: true, store: "database" } })
      expect(journal.tables).toEqual(expect.arrayContaining(["agent-invocations", "agent-default-journal"]))
    }
  })

  it.each(["database", { store: "database" }] as const)("adds Postgres tables for an inline Agent with journal %j", async (invocations) => {
    const { plugin, tables } = await generatedJournalPlugin({ ...node, agent: { invocations } }, "build", {
      ...postgres,
      "server/routes/support.ts": `import { defineAgent, runAgent } from "vite-hub/agent"
const agent = defineAgent({ name: "support", driver: { run: () => "done" } })
export default () => runAgent(agent, { prompt: "Help" })
`,
    }, [], false)
    expect(plugin).toContain(`default: ${JSON.stringify(invocations)}`)
    expect(tables).toEqual(["agent-invocations"])
  })

  it.each([
    ["a SQLite default Database", node, "build", sqlite],
    ["development", node, "serve", postgres],
    ["no Database Definition", nodeAgent, "build", {}],
    ["Database explicitly disabled", { ...nodeAgent, database: false }, "build", postgres],
    ["an explicit databaseUrl", { ...node, agent: { invocations: { databaseUrl: "libsql://journal.example.com" } } }, "build", postgres],
    ["another host", { ...node, host: "vercel" }, "build", postgres],
  ] satisfies Array<[string, ViteHubOptions, "build" | "serve", Record<string, string>]>)("keeps the file journal with %s", async (_, options, command, files) => {
    const { durability, plugin } = await generatedJournalPlugin(options, command, files)
    expect(plugin).not.toContain('database: "default"')
    expect(durability[0]).toMatchObject({ input: { store: "file" } })
  })

  it("keeps an explicit memory journal", async () => {
    const { durability, plugin } = await generatedJournalPlugin({ ...node, agent: { invocations: "memory" } }, "build", postgres)
    expect(plugin).not.toContain('database: "default"')
    expect(durability[0]).toMatchObject({ input: { store: "memory" } })
  })

  it("rejects retention.maxSize for the Postgres journal", async () => {
    await expect(generatedJournalPlugin({ ...node, agent: { invocations: { retention: { maxSize: "1GB" } } } }, "build", postgres))
      .rejects.toThrow(expect.objectContaining({ code: "VITE_HUB_B0016", message: expect.stringContaining("default Database") }))
  })
})

async function generatedStatePlugin(options: ViteHubOptions, command: "build" | "serve", files: Record<string, string>): Promise<{ durability: readonly DurabilityContribution[], info: string[], route: string }> {
  const root = await mkdtemp(join(tmpdir(), "vitehub-storage-state-"))
  try {
    for (const [file, contents] of Object.entries({ ...files, "server/agents/support.ts": "export default {}\n" })) {
      await mkdir(dirname(join(root, file)), { recursive: true })
      await writeFile(join(root, file), contents)
    }
    const owners = vitehub(options).filter((plugin): plugin is Plugin => !!plugin && typeof plugin === "object" && "name" in plugin && ["@vite-hub/agent/vite", "@vite-hub/database/vite", "vite-hub/deployment-host"].includes(plugin.name))
    const plugin = owners.find(plugin => plugin.name === "@vite-hub/agent/vite")
    const info: string[] = []
    await resolveConfig({ root, configFile: false, customLogger: { ...createLogger("silent"), info: message => { info.push(message) } }, plugins: owners }, command)
    const durability = (plugin && "vitehub" in plugin ? (plugin.vitehub as DurabilityPluginMetadata).durability?.() : undefined) ?? []
    return { durability, info, route: await readFile(join(root, ".vitehub/agent/chat-webhook-route.ts"), "utf8") }
  }
  finally {
    await rm(root, { force: true, recursive: true })
  }
}

describe("Default Agent State on a Node Postgres Database", () => {
  const postgres = { "server/databases/default.ts": 'export default defineDatabase({ dialect: "postgresql", driver: "node-postgres", schema: {} })\n' }
  const sqlite = { "server/databases/default.ts": "export default defineDatabase({ schema: {} })\n" }
  const nodeAgent = { host: "node", agent: true } satisfies ViteHubOptions
  const node = { ...nodeAgent, database: true } satisfies ViteHubOptions
  const stateRow = (durability: readonly DurabilityContribution[]) => durability.find(row => row.primitive === "agent-state")

  it.each([node, nodeAgent])("keeps Agent State in the Postgres default Database with %j", async (options) => {
    const { durability, info, route } = await generatedStatePlugin(options, "build", postgres)
    expect(stateRow(durability)).toMatchObject({ input: { database: "default", provider: "database" } })
    expect(route).toContain("createDatabaseAgentState")
    expect(route).not.toContain("durableUrlRequired")
    expect(info).toContain("[vitehub] Agent State: the Postgres default Database. The store creates its tables on first use.")
  })

  it.each([
    ["a SQLite default Database", node, "build", sqlite],
    ["development", node, "serve", postgres],
    ["no Database Definition", nodeAgent, "build", {}],
    ["Database explicitly disabled", { ...nodeAgent, database: false }, "build", postgres],
    ["an explicit state URL", { ...node, agent: { providers: { state: { driver: "libsql", url: "libsql://state.example.com" } } } }, "build", postgres],
    ["a data directory", { ...node, dataDir: "persistent" }, "build", postgres],
    ["an explicit libSQL driver without a URL", { ...node, agent: { providers: { state: { driver: "libsql" } } } }, "build", postgres],
    ["an explicit SQLite driver without a URL", { ...node, agent: { providers: { state: { driver: "sqlite" } } } }, "build", postgres],
    ["another host", { ...node, host: "vercel" }, "build", postgres],
    ["the Deno host", { ...nodeAgent, host: "deno" }, "build", {}],
  ] satisfies Array<[string, ViteHubOptions, "build" | "serve", Record<string, string>]>)("keeps libSQL Agent State with %s", async (_, options, command, files) => {
    const { durability, info, route } = await generatedStatePlugin(options, command, files)
    expect(stateRow(durability)).toMatchObject({ input: { provider: "libsql" } })
    expect(route).not.toContain("createDatabaseAgentState")
    if (options.host === "deno") expect(route).toContain("Agent state requires a durable VITEHUB_AGENT_STATE_URL")
    expect(info.join("\n")).not.toContain("Agent State: the Postgres")
  })

  it.each([
    ["a SQLite default Database", node, sqlite],
    ["no Database", { host: "node", agent: true }, {}],
  ] satisfies Array<[string, ViteHubOptions, Record<string, string>]>)("keeps Agent State in the local SQLite file of a Node build with %s", async (_, options, files) => {
    const { durability, route } = await generatedStatePlugin(options, "build", files)
    expect(stateRow(durability)).toMatchObject({ input: { provider: "libsql", url: "file:.vitehub/data/agent-state.sqlite" } })
    expect(route).not.toContain("Agent state requires a durable VITEHUB_AGENT_STATE_URL")
  })
})

describe("Connections database default", () => {
  const pluginNames = (options: ViteHubOptions) => (vitehub(options) as Plugin[]).map(plugin => plugin.name)

  it("enables database when connections is set and database is unset", () => {
    expect(withConnectionsDatabase({ connections: true, host: "node" }).database).toBe(true)
    expect(pluginNames({ connections: true, host: "node" })).toEqual(expect.arrayContaining(["@vite-hub/connections/vite", "@vite-hub/database/vite"]))
  })

  it.each(["users", "billing/archive", "audit.logs", "1users"])("passes the %s Database that connections.database names to Connections", (database) => {
    const connections = (vitehub({ connections: { database }, host: "node" }) as Array<Plugin & { vitehub?: { databases?: () => unknown } }>)
      .find(plugin => plugin.name === "@vite-hub/connections/vite")
    expect(connections?.vitehub?.databases?.()).toEqual([expect.objectContaining({ database, name: "connections" })])
  })

  it("rejects an explicitly empty connections.database instead of selecting default", () => {
    expect(() => vitehub({ connections: { database: "" }, host: "node" })).toThrow("connections.database must be a Database name")
  })

  it("keeps configured database options", () => {
    const database = { connection: { url: "file:/data/database/sqlite.db" } }
    expect(withConnectionsDatabase({ connections: true, database, host: "node" }).database).toBe(database)
    expect(withConnectionsDatabase({ host: "node" }).database).toBeUndefined()
  })

  it("turns Comments and the Database on only with the comments option", () => {
    expect(withComments({ host: "node", console: { auth: false } })).toEqual({ host: "node", console: { auth: false } })
    expect(withComments({ host: "node", comments: true })).toEqual({ host: "node", comments: true, database: true })
    expect(withComments({ host: "node", console: { auth: false }, comments: { overlay: false } })).toMatchObject({ comments: { overlay: false }, database: true })
    expect(withComments({ host: "node", console: { auth: false }, comments: false })).toEqual({ host: "node", console: { auth: false }, comments: false })
    expect(withComments({ host: "node", console: { auth: false }, comments: false, database: false })).toMatchObject({ comments: false, database: false })
    expect(withComments({ host: "node" })).toEqual({ host: "node" })
    const resolved = { host: "node", comments: true, database: true } as const
    expect(withComments(resolved)).toBe(resolved)
  })

  it("keeps Comments off with the Console alone, and on with server/comments.ts", async () => {
    const operations = async (root: string) => {
      const plugins = vitehub({ host: "node", console: { auth: false, authorize: hostManagedAuthorize } }).flat(3)
      const comments = plugins.find((option): option is Plugin & { vitehub: { operations: () => Promise<unknown[]> } } => option !== null && typeof option === "object" && "name" in option && option.name === "@vite-hub/comments/vite")
      if (!comments) throw new TypeError("Expected the Comments plugin.")
      const config = comments.config
      if (!config) throw new TypeError("Expected the Comments config hook.")
      await Reflect.apply("handler" in config ? config.handler : config, {}, [{ root, [VITEHUB_SERVER_DIRS]: [join(root, "server")] }, { command: "build", mode: "production" }])
      return await comments.vitehub.operations()
    }
    const root = await mkdtemp(join(tmpdir(), "vitehub-comments-console-"))
    try {
      await mkdir(join(root, "server"))
      await expect(operations(root)).resolves.toEqual([])
      await writeFile(join(root, "server/comments.ts"), "export default {}\n")
      await expect(operations(root)).resolves.toEqual([expect.objectContaining({ export: "commentsOperations" })])
    }
    finally {
      await rm(root, { force: true, recursive: true })
    }
  })

  it("leaves the Comments plugin out with comments: false", () => {
    const names = (options: ViteHubOptions) => vitehub(options).flat(3).flatMap(plugin => plugin && typeof plugin === "object" && "name" in plugin ? [plugin.name] : [])
    const console = { auth: false, authorize: hostManagedAuthorize } as const
    expect(names({ host: "node", console })).toContain("@vite-hub/comments/vite")
    const off = names({ host: "node", console, comments: false })
    expect(off).not.toContain("@vite-hub/comments/vite")
    expect(off).toContain("vite-hub/comments-off")
  })

  it("fails the build for server/comments.ts with comments: false", async () => {
    const root = await mkdtemp(join(tmpdir(), "vitehub-comments-off-"))
    try {
      await mkdir(join(root, "server"))
      await writeFile(join(root, "server/comments.ts"), "export default defineComments()\n")
      const plugin = vitehub({ host: "node", comments: false }).flat(3).find((option): option is Plugin => option !== null && typeof option === "object" && "name" in option && option.name === "vite-hub/comments-off")
      const hook = plugin?.configResolved
      if (!hook) throw new TypeError("Expected the comments-off plugin.")
      expect(() => Reflect.apply("handler" in hook ? hook.handler : hook, {}, [{ root }])).toThrow(expect.objectContaining({ code: "VITE_HUB_B0019" }))
    }
    finally {
      await rm(root, { force: true, recursive: true })
    }
  })

  it("fails when Comments is on and database is false", () => {
    expect(() => vitehub({ comments: true, database: false, host: "node" })).toThrow(expect.objectContaining({ code: "VITE_HUB_B0018" }))
    expect(() => vitehub({ console: { auth: false, authorize: hostManagedAuthorize }, database: false, host: "node" })).not.toThrow()
    expect(() => vitehub({ console: { auth: false, authorize: hostManagedAuthorize }, comments: false, database: false, host: "node" })).not.toThrow()
  })

  it("fails when connections is set and database is false", () => {
    expect(() => vitehub({ connections: true, database: false, host: "node" })).toThrow(expect.objectContaining({ code: "VITE_HUB_R0124" }))
  })

  it("reads the D1 binding of the implicit default Database on Cloudflare", async () => {
    const root = await mkdtemp(join(tmpdir(), "vitehub-connections-d1-"))
    try {
      const database = { binding: "APP_DB", databaseId: "app-id", databaseName: "app", driver: "cloudflare" as const }
      expect(defaultDatabaseD1Binding("cloudflare", database, { implicitDefault: true, root })).toBe("APP_DB")
    }
    finally {
      await rm(root, { force: true, recursive: true })
    }
  })

  it("counts a Postgres default Database without a Definition as only Postgres", async () => {
    const root = await mkdtemp(join(tmpdir(), "vitehub-only-postgres-"))
    try {
      expect(usesOnlyPostgresDatabases(root, undefined, { dialect: "postgresql" })).toBe(true)
      expect(usesOnlyPostgresDatabases(root, undefined, {})).toBe(false)
    }
    finally {
      await rm(root, { force: true, recursive: true })
    }
  })

  it.each([true, false])("keeps Hyperdrive-only Postgres options without auto-selecting D1 (Nuxt: %s)", (nuxt) => {
    const postgres = { dialect: "postgresql", cloudflare: { hyperdriveId: "hd-1" } } as const
    expect(withCloudflareD1Default(postgres, "app", () => false, [], nuxt)).toEqual(postgres)
    expect(withCloudflareD1Default({ dialect: "sqlite" }, "app", () => false, [], nuxt).driver).toBe("cloudflare")
  })
})
