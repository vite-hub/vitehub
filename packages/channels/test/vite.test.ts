import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"

import { VITEHUB_NITRO_CONFIG_CONTEXT, VITEHUB_SERVER_DIRS } from "@vite-hub/internal/build/vite"
import { afterEach, describe, expect, it, vi } from "vitest"
import { resolveConfig, type ConfigEnv, type PluginOption } from "vite"

import { CHANNELS_REGISTRY_ID, hubChannels } from "../src/vite.ts"

const tempDirs: string[] = []
const serveEnv: ConfigEnv = { command: "serve", mode: "development" }

async function createTempProject(): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), "vitehub-channels-vite-"))
  tempDirs.push(root)
  await writeFile(join(root, "package.json"), JSON.stringify({ private: true }))
  return root
}

async function writeChannel(root: string, path: string, source = "export default { adapter: { kind: 'fixture', send: async () => ({ id: 'fixture-1' }) } }\n"): Promise<string> {
  const file = join(root, path)
  await mkdir(dirname(file), { recursive: true })
  await writeFile(file, source)
  return file
}

async function resolvePlugin(plugin: ReturnType<typeof hubChannels>, root: string): Promise<void> {
  await (plugin.configResolved as (config: { root: string }) => void)({ root })
}

afterEach(async () => {
  await Promise.all(tempDirs.splice(0).map(dir => rm(dir, { force: true, recursive: true })))
})

describe("hubChannels", () => {
  it("limits the registry to the configured root instead of the host server directories", async () => {
    const root = await createTempProject()
    const expected = await writeChannel(root, "custom/server/channels/alerts.ts")
    await writeChannel(root, "server/channels/ignored.ts")
    const plugin = hubChannels({ projectRoot: "custom" })
    const config = { root, configFile: false as const, plugins: [plugin], [VITEHUB_SERVER_DIRS]: [join(root, "server")] }
    await resolveConfig(config, "serve")
    expect(plugin.api.getDefinitions()).toEqual([expect.objectContaining({ handler: expected })])
  })

  it("aliases the discovered Channel registry into Nitro builds", async () => {
    const root = await createTempProject()
    const definition = await writeChannel(root, "server/channels/alerts.ts")
    await writeChannel(root, "server/channels/hook.ts", "import { bluesky } from 'vite-hub/channels/adapters'\nexport default { adapter: bluesky({ connection: 'bluesky' }) }\n")
    await writeChannel(root, "server/channels/dynamic.ts", "import { bluesky } from 'vite-hub/channels/adapters'\nexport default process.env.USE_BLUESKY ? { adapter: bluesky({ connection: 'bluesky' }) } : { adapter: { kind: 'fixture', send: async () => ({}) } }\n")
    const plugin = hubChannels()
    const inlineConfig = {
      configFile: false as const,
      logLevel: "silent" as const,
      nitro: {
        cloudflare: { wrangler: { secrets: { required: ["VITEHUB_TOKEN"] } } },
        plugins: ["/app/plugin.ts"],
      },
      plugins: [plugin],
      root,
      ssr: { noExternal: ["existing"] },
      [VITEHUB_NITRO_CONFIG_CONTEXT]: true,
    }
    const resolved = await resolveConfig(inlineConfig, "build")
    const nitro = (resolved as typeof resolved & { nitro: { alias: Record<string, string>, cloudflare: { wrangler: { secrets: { required: string[] } } }, plugins: string[] } }).nitro
    const registryFile = nitro.alias["#vitehub/channels/registry"]!

    expect(nitro.cloudflare.wrangler.secrets.required).toEqual(["VITEHUB_TOKEN"])
    expect(nitro.plugins).toEqual(["/app/plugin.ts"])
    expect(resolved.ssr.noExternal).toEqual(["existing", "@vite-hub/channels"])
    expect(resolved.environments.ssr?.resolve.noExternal).toEqual(["existing", "@vite-hub/channels"])
    await expect(readFile(registryFile, "utf8")).resolves.toContain(JSON.stringify(definition))
    await expect(readFile(registryFile, "utf8")).resolves.toContain('export const adapters = {"hook":"bluesky"}')

    const addedDefinition = await writeChannel(root, "server/channels/incidents.ts")
    await (plugin.handleHotUpdate as (context: unknown) => void)({
      file: addedDefinition,
      server: {
        config: { root },
        moduleGraph: { getModuleById: vi.fn() },
      },
    })

    await expect(readFile(registryFile, "utf8")).resolves.toContain(JSON.stringify(addedDefinition))
  })

  it.each([
    ["server/channels/payments.ts", "import { defineChannel } from 'vite-hub/channels'\nimport { stripe } from 'vite-hub/channels/adapters'\nexport default defineChannel({ adapter: stripe({ path: '/stripe' }) })", { vitehubOwnAccess: true }],
    ["src/payments.channel.ts", "import { defineChannel } from 'vite-hub/channels'\nimport * as adapters from 'vite-hub/channels/adapters'\nexport default defineChannel({ adapter: adapters.stripe({ path: '/stripe' }) })", { vitehubOwnAccess: true }],
    ["server/channels/payments.ts", "import * as channels from '@vite-hub/channels'\nimport * as adapters from '@vite-hub/channels/adapters'\nexport default channels.defineChannel({ adapter: adapters.webhook({ secret: false, path: '/stripe' }) })", undefined],
    ["server/channels/payments.ts", "import { defineChannel } from 'vite-hub/channels'\nimport { stripe } from 'vite-hub/channels/adapters'\nconst options = () => ({ secret: () => 'key' })\nexport default defineChannel({ adapter: stripe({ ...options(), path: '/stripe' }) })", undefined],
  ])("serves the webhook routes of %s without the Agent plugin", async (path, source, meta) => {
    const root = await createTempProject()
    await mkdir(dirname(join(root, path)), { recursive: true })
    await writeFile(join(root, path), source)
    const build = (plugins: PluginOption[]) => {
      const config = { configFile: false as const, logLevel: "silent" as const, nitro: {}, plugins: [hubChannels(), ...plugins], root, [VITEHUB_NITRO_CONFIG_CONTEXT]: true }
      return resolveConfig(config, "build")
    }
    const handlers = async (plugins: PluginOption[]) => ((await build(plugins)) as unknown as { nitro: { handlers?: Array<{ handler: string, meta?: object, route: string }> } }).nitro.handlers ?? []

    const served = await handlers([])
    expect(served.map(handler => handler.route)).toEqual(["/_vitehub/channels/payments", "/stripe"])
    expect(served[0]!.meta).toEqual(meta)
    const signatureRequirement = meta ? ", { requireSignature: true }" : ""
    await expect(readFile(served[0]!.handler, "utf8")).resolves.toContain(`handleChannelWebhook("payments", event.req${signatureRequirement})`)
    await expect(handlers([{ name: "@vite-hub/agent/vite" }])).resolves.toEqual([])
  })

  it.each([
    [["server/channels/a.ts", "server/channels/b.ts"], "export default defineChannel({ adapter: stripe({ path: '/stripe' }) })", "CHANNELS_ROUTE_TAKEN"],
    [["server/channels/a.ts"], "export default defineChannel({ adapter: stripe({ durableState: true }) })", "CHANNELS_WEBHOOK_NEEDS_AGENT"],
    [["server/channels/a.ts"], "export default defineChannel({ adapter: stripe({ stateScope: 'previous' }) })", "CHANNELS_WEBHOOK_NEEDS_AGENT"],
  ])("rejects webhook Channels that the standalone host cannot serve: %s", async (paths, body, code) => {
    const root = await createTempProject()
    for (const path of paths) {
      await mkdir(dirname(join(root, path)), { recursive: true })
      await writeFile(join(root, path), `import { defineChannel } from 'vite-hub/channels'\nimport { stripe } from 'vite-hub/channels/adapters'\n${body}`)
    }
    const config = { configFile: false as const, logLevel: "silent" as const, nitro: {}, plugins: [hubChannels()], root, [VITEHUB_NITRO_CONFIG_CONTEXT]: true }
    await expect(resolveConfig(config, "build")).rejects.toMatchObject({ code })
  })

  it("allows an outbound-only namespace import without the Agent plugin", async () => {
    const root = await createTempProject()
    const file = await writeChannel(root, "server/channels/alerts.ts")
    await writeFile(file, "import * as channels from '@vite-hub/channels'\nexport default channels.defineChannel({ adapter: { kind: 'log', send: () => ({}) } })\n")
    await expect(resolvePlugin(hubChannels(), root)).resolves.toBeUndefined()
  })

  it("serves a discovered registry through a stable virtual module", async () => {
    const root = await createTempProject()
    const definition = await writeChannel(root, "server/channels/alerts.ts")
    const plugin = hubChannels()

    await resolvePlugin(plugin, root)

    const resolveId = plugin.resolveId as { filter: { id: RegExp }, handler: (id: string) => string | undefined }
    const load = plugin.load as { filter: { id: RegExp }, handler: (id: string) => string | undefined }

    expect([CHANNELS_REGISTRY_ID, `${CHANNELS_REGISTRY_ID}.ts`, "@vite-hub/channels"].map(id => resolveId.filter.id.test(id))).toEqual([true, false, false])
    expect([`\0${CHANNELS_REGISTRY_ID}`, CHANNELS_REGISTRY_ID].map(id => load.filter.id.test(id))).toEqual([true, false])
    expect(resolveId.handler(CHANNELS_REGISTRY_ID)).toBe(`\0${CHANNELS_REGISTRY_ID}`)
    expect(load.handler(`\0${CHANNELS_REGISTRY_ID}`)).toContain(JSON.stringify(definition))
    expect(plugin.api.getDefinitions()).toEqual([expect.objectContaining({ name: "alerts" })])
    const types = await readFile(join(root, ".vitehub/types/channels.d.ts"), "utf8")
    expect(types).toContain('"alerts": typeof import("../../server/channels/alerts.ts")')
    expect(types).not.toContain(root)
  })

  it("lets useChannel() reach inline Agent Channels only when the Agent plugin is on", async () => {
    const root = await createTempProject()
    await writeChannel(root, "server/channels/alerts.ts")
    const registry = async (plugins: Array<{ name: string }>) => {
      const plugin = hubChannels()
      await (plugin.configResolved as unknown as (config: { plugins: Array<{ name: string }>, root: string }) => Promise<void>)({ plugins, root })
      return (plugin.load as { handler: (id: string) => string }).handler(`\0${CHANNELS_REGISTRY_ID}`)
    }

    await expect(registry([])).resolves.toContain("export const loadAgentChannel = undefined")
    await expect(registry([{ name: "@vite-hub/agent/vite" }])).resolves.toContain('(await import("#vitehub/agent/registry")).loadAgentChannel?.(name)')
  })

  it.each([undefined, "vite-hub/database"])("keeps idempotency keys and cursors in the app Database (%s)", async (databaseImport) => {
    const root = await createTempProject()
    await writeChannel(root, "server/channels/alerts.ts")
    const registry = async (plugins: Array<{ name: string }>) => {
      const plugin = hubChannels({}, databaseImport ? { databaseImport } : {})
      await (plugin.configResolved as unknown as (config: { plugins: Array<{ name: string }>, root: string }) => Promise<void>)({ plugins, root })
      return (plugin.load as { handler: (id: string) => string }).handler(`\0${CHANNELS_REGISTRY_ID}`)
    }

    await expect(registry([])).resolves.toContain("export const store = undefined")
    const withDatabase = await registry([{ name: "@vite-hub/database/vite" }])
    const specifier = databaseImport ?? "@vite-hub/database"
    expect(withDatabase).toContain(`import { useLeases, withIdempotency } from "${specifier}"`)
    expect(withDatabase).toContain(`import { useScheduleStorage } from "${specifier}/schedule-storage"`)
    expect(withDatabase).toContain("export const store = { cursors: useScheduleStorage(), useLeases, withIdempotency }")
  })

  it("does not assume a schedule-storage subpath for a custom Database module", async () => {
    const root = await createTempProject()
    const plugin = hubChannels({}, { databaseImport: "./database-adapter.js" })
    const inlineConfig = {
      configFile: false as const,
      root,
      plugins: [{ name: "@vite-hub/database/vite" }, plugin],
      [VITEHUB_NITRO_CONFIG_CONTEXT]: true,
    }
    const resolved = await resolveConfig(inlineConfig, "build")
    const nitro = (resolved as typeof resolved & { nitro: { alias: Record<string, string> } }).nitro
    const registries = [
      (plugin.load as { handler: (id: string) => string }).handler(`\0${CHANNELS_REGISTRY_ID}`),
      await readFile(nitro.alias[CHANNELS_REGISTRY_ID]!, "utf8"),
    ]
    for (const registry of registries) {
      expect(registry).toContain('import { useLeases, withIdempotency } from "./database-adapter.js"')
      expect(registry).not.toContain("schedule-storage")
      expect(registry).toContain("export const store = { useLeases, withIdempotency }")
    }
  })

  it("preserves prototype-like Channel names in the generated registry", async () => {
    const root = await createTempProject()
    await writeChannel(root, "server/channels/__proto__.ts")
    const plugin = hubChannels()

    await resolvePlugin(plugin, root)

    const registry = (plugin.load as { handler: (id: string) => string }).handler(`\0${CHANNELS_REGISTRY_ID}`)
    expect(registry).toContain("const registry = Object.create(null)")
    expect(registry).toContain('registry["__proto__"] =')
  })

  it("refreshes and invalidates the virtual registry on definition changes", async () => {
    const root = await createTempProject()
    const plugin = hubChannels()
    await resolvePlugin(plugin, root)
    const definition = await writeChannel(root, "src/alerts.channel.ts")
    const virtualModule = {}
    const invalidateModule = vi.fn()

    await (plugin.handleHotUpdate as (context: unknown) => void)({
      file: definition,
      server: {
        config: { root },
        moduleGraph: {
          getModuleById: vi.fn(() => virtualModule),
          invalidateModule,
        },
      },
    })

    expect(plugin.api.getDefinitions()).toEqual([expect.objectContaining({ name: "alerts" })])
    expect(invalidateModule).toHaveBeenCalledWith(virtualModule)
  })

  it("ignores inherited server directory configuration", async () => {
    const root = await createTempProject()
    await writeChannel(root, "server/channels/own.ts")
    const externalRoot = await mkdtemp(join(tmpdir(), "vitehub-channels-inherited-server-"))
    tempDirs.push(externalRoot)
    await writeChannel(externalRoot, "channels/inherited.ts")
    const plugin = hubChannels()
    const config = Object.create({ [VITEHUB_SERVER_DIRS]: [externalRoot] }) as Record<PropertyKey, unknown>

    await (plugin.config as (config: Record<PropertyKey, unknown>, env: ConfigEnv) => Promise<unknown>)(config, serveEnv)
    await resolvePlugin(plugin, root)

    expect(plugin.api.getDefinitions()).toEqual([expect.objectContaining({ name: "own" })])
  })

  it("refreshes directory definitions from configured server directories", async () => {
    const root = await createTempProject()
    const serverDir = join(root, "custom-server")
    const plugin = hubChannels()
    await (plugin.config as (config: Record<PropertyKey, unknown>, env: ConfigEnv) => Promise<unknown>)({ [VITEHUB_SERVER_DIRS]: [serverDir] }, serveEnv)
    await resolvePlugin(plugin, root)
    const definition = await writeChannel(root, "custom-server/channels/alerts.tsx")

    await (plugin.handleHotUpdate as (context: unknown) => void)({
      file: definition,
      server: {
        config: { root },
        moduleGraph: { getModuleById: vi.fn() },
      },
    })

    expect(plugin.api.getDefinitions()).toEqual([expect.objectContaining({ name: "alerts" })])
  })
})
