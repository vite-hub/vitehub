import { execFile } from "node:child_process"
import { existsSync } from "node:fs"
import { mkdir, mkdtemp, readFile, readdir, rm, symlink, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"
import { promisify } from "node:util"
import { pathToFileURL } from "node:url"

import { build, createNitro, prepare } from "nitro/builder"
import { afterEach, describe, expect, it, vi } from "vitest"

import { collectViteHubDefinitionInspectors, collectViteHubResourceSummaries } from "@vite-hub/internal/inspect"
import { VITEHUB_DEPLOYMENT_HOST, VITEHUB_FEATURES, VITEHUB_NITRO_CONFIG_CONTEXT, VITEHUB_PROJECT_ROOT } from "@vite-hub/internal/build/vite"

import { createQueueNitroConfig, hubQueue } from "../src/vite.ts"

const execFileAsync = promisify(execFile)
const roots: string[] = []
const workspaceRoot = resolve(import.meta.dirname, "../../..")

afterEach(async () => {
  await Promise.all(roots.splice(0).map(root => rm(root, { force: true, recursive: true })))
})

async function runBuildEnd(plugin: ReturnType<typeof hubQueue>) {
  // doctor-disable-next-line typescript/evidence/no-chained-type-assertions
  await (plugin.buildEnd as unknown as () => void | Promise<void>)()
}

type QueuePlugin = ReturnType<typeof hubQueue>

function runConfig(plugin: QueuePlugin, config: Record<string, unknown>, env?: { command: string, isPreview?: boolean }) {
  return (plugin.config as unknown as (config: Record<string, unknown>, env?: object) => Promise<void>)(config, env)
}

function runConfigResolved(plugin: QueuePlugin, config: unknown) {
  return (plugin.configResolved as (config: unknown) => Promise<void>)(config)
}

function resolveNitroBuild(plugin: QueuePlugin, root: string, preset: string) {
  return runConfigResolved(plugin, {
    build: { outDir: "dist" },
    command: "build",
    nitro: { preset },
    plugins: [{ name: "nitro:main" }],
    root,
  })
}

async function configureCloudflare(root: string) {
  const userConfig = { nitro: { preset: "cloudflare_module" }, root }
  await runConfig(hubQueue({ driver: "cloudflare" }), userConfig)
  return userConfig
}

async function createRoot(prefix: string) {
  const root = await mkdtemp(join(tmpdir(), prefix))
  roots.push(root)
  return root
}

async function createNitroRoot(prefix: string) {
  const root = await createRoot(prefix)
  await symlink(join(workspaceRoot, "node_modules"), join(root, "node_modules"), "dir")
  await writeFile(join(root, "package.json"), '{"type":"module"}\n')
  return root
}

async function createWelcomeRoot(prefix: string) {
  const root = await createRoot(prefix)
  await writeFile(join(root, "welcome.queue.ts"), "export default { run: async () => undefined }\n")
  return root
}

async function createQueuesRoot(prefix: string) {
  const root = await createRoot(prefix)
  await mkdir(join(root, "server", "queues"), { recursive: true })
  return root
}

function writeServerQueue(root: string, name: string, source: string) {
  return writeFile(join(root, "server", "queues", `${name}.ts`), source)
}

function readNitroFile(root: string, name: "middleware.ts" | "plugin.ts") {
  return readFile(join(root, ".vitehub", "nitro", "queue", name), "utf8")
}

async function generateNitroPlugin(plugin: QueuePlugin, config: { root: string } & Record<string, unknown>, command: string) {
  await runConfig(plugin, config)
  await runConfigResolved(plugin, { ...config, command })
  return readNitroFile(config.root, "plugin.ts")
}

async function typecheckGeneratedMiddleware(root: string, runtimeTypes: string[]) {
  await symlink(join(workspaceRoot, "node_modules"), join(root, "node_modules"), "dir")
  await writeFile(join(root, "runtime-types.d.ts"), runtimeTypes.join("\n"))
  await writeFile(join(root, "tsconfig.json"), `${JSON.stringify({
    compilerOptions: {
      module: "Preserve",
      moduleResolution: "Bundler",
      noEmit: true,
      skipLibCheck: true,
      strict: true,
      types: [],
    },
    files: ["runtime-types.d.ts", ".vitehub/nitro/queue/middleware.ts"],
  }, null, 2)}\n`)
  await execFileAsync(process.execPath, [join(workspaceRoot, "node_modules/typescript/bin/tsc"), "-p", root], { cwd: root })
    .catch((error: unknown) => {
      const output = Reflect.get(Object(error), "stdout") || Reflect.get(Object(error), "stderr")
      throw new Error(String(output || error))
    })
}

async function buildNitro(config: Record<string, unknown>, root: string) {
  const nitro = await createNitro({ ...config, rootDir: root, logLevel: 0 })
  try {
    await prepare(nitro)
    await build(nitro)
  }
  finally {
    await nitro.close()
  }
  return nitro
}

describe("hubQueue", () => {
  it.each([undefined, "JOBS"])("inspects the effective Cloudflare producer binding %s", async (binding) => {
    const root = await createWelcomeRoot("vitehub-queue-binding-inspection-")
    const plugin = hubQueue({ binding, namePrefix: "preview-", driver: "cloudflare" })
    const config = { command: "build", nitro: { preset: "cloudflare_module" }, root }
    await runConfig(plugin, config)
    await runConfigResolved(plugin, config)

    const resources = await collectViteHubResourceSummaries([plugin])
    expect(resources).toMatchObject([{
      binding: binding ?? "QUEUE_77656C636F6D65",
      definition: "welcome",
      name: "preview-queue--77656c636f6d65",
    }])
    expect(config.nitro).toHaveProperty("cloudflare.wrangler.queues.producers", [{
      binding: resources[0]?.binding,
      queue: resources[0]?.name,
    }])
  })

  it("resets omitted Queue options to the plugin options on each config", async () => {
    const root = await createRoot("vitehub-queue-options-")
    const plugin = hubQueue(false)
    await runConfigResolved(plugin, { root, command: "build", [VITEHUB_FEATURES]: { queue: { driver: "cloudflare" } } })
    expect(await collectViteHubDefinitionInspectors([plugin])).not.toEqual([])
    await runConfigResolved(plugin, { root, command: "build" })
    expect(await collectViteHubDefinitionInspectors([plugin])).toEqual([])
  })
  it("ignores an inherited provider when resolving standalone runtime", async () => {
    const root = await createRoot("vitehub-queue-inherited-provider-")
    const options = Object.create({ driver: "cloudflare" }) as { driver: "cloudflare" }
    const config = { root, command: "build", nitro: {} as Record<string, unknown> }
    const plugin = hubQueue(options)

    await runConfigResolved(plugin, config)

    expect((config.nitro as Record<string, unknown>).plugins).toContain(".vitehub/nitro/queue/plugin.ts")
  })

  it("keeps inherited providers from disabling runtime for explicit hosting", async () => {
    const root = await createRoot("vitehub-queue-inherited-provider-preset-")
    const options = Object.create({ driver: "cloudflare" }) as { driver: "cloudflare" }
    const config = { root, command: "build", nitro: { preset: "vercel", plugins: [] as unknown[] } }
    const plugin = hubQueue(options)

    await runConfigResolved(plugin, config)

    expect((config.nitro as Record<string, unknown>).plugins).toHaveLength(1)
  })

  it("omits explicitly disabled Queue Definitions", async () => {
    const options = false
    const nitro = {}
    const root = await createWelcomeRoot("vitehub-queue-disabled-inspection-")
    const plugin = hubQueue(options)
    await runConfigResolved(plugin, { root, nitro, command: "build" })

    const inspectors = await collectViteHubDefinitionInspectors([plugin])
    expect(inspectors).toEqual([])
  })

  it("uses project Queue options when Nitro resolves before the Vite config", async () => {
    const root = await createRoot("vitehub-queue-nuxt-options-")
    const plugin = hubQueue(false)
    await runConfig(plugin, { root, [VITEHUB_FEATURES]: { queue: { driver: "cloudflare" } } })
    const nitro = await createQueueNitroConfig(plugin, {
      nitro: { preset: "cloudflare_module" }, projectRoot: root, root,
    })
    expect(nitro.plugins).toEqual([resolve(root, ".vitehub/nitro/queue/plugin.ts")])
  })

  it.each(["before", "after", "interleaved"])("keeps each Nuxt project's Queue output when Nitro resolves %s Vite", async (order) => {
    const plugin = hubQueue({ driver: "vercel" })
    const projects = []
    for (const name of ["first", "second"]) {
      const root = await createRoot("vitehub-queue-nuxt-shared-")
      const viteRoot = join(root, "app")
      const serverDir = join(root, "backend")
      await mkdir(viteRoot)
      await mkdir(join(serverDir, "queues"), { recursive: true })
      await symlink(join(workspaceRoot, "node_modules"), join(root, "node_modules"), "dir")
      await writeFile(join(serverDir, "queues", `${name}.ts`), "export default { run: async () => undefined }\n")
      const config = { root: viteRoot, command: "build", build: { outDir: "dist" }, nitro: { preset: "vercel" }, plugins: [], resolve: { alias: [] } }
      const configureNitro = () => createQueueNitroConfig(plugin, { nitro: config.nitro, projectRoot: root, root: viteRoot, serverDirs: [serverDir] })
      if (order === "before") await configureNitro()
      await runConfigResolved(plugin, config)
      if (order === "after") await configureNitro()
      const context = { environment: { config } }
      projects.push({ root, viteRoot, name, context, configureNitro })
    }
    if (order === "interleaved") {
      for (const { configureNitro } of projects) await configureNitro()
    }
    for (const { context } of projects) {
      await (plugin.buildEnd as (this: never) => Promise<void>).call(context as never)
    }
    for (const { root, viteRoot, name } of projects) {
      const registry = await readFile(join(root, ".vitehub", "queue", "registry.mjs"), "utf8")
      expect(registry).toContain(`${name}.ts`)
      expect(registry).not.toContain(`${name === "first" ? "second" : "first"}.ts`)
      expect(await readdir(join(root, ".vitehub", "nitro", "queue", "vercel"))).toHaveLength(1)
      expect(existsSync(join(viteRoot, ".vitehub", "nitro", "queue", "vercel"))).toBe(false)
    }
  })

  it.each(["before", "after"])("writes Queue files only under the Nuxt project root when Nitro resolves %s Vite", async (order) => {
    const root = await createRoot("vitehub-queue-nuxt-root-")
    const viteRoot = join(root, "app")
    await mkdir(viteRoot)
    await mkdir(join(root, "server", "queues"), { recursive: true })
    await writeServerQueue(root, "sync", "export default { run: async () => undefined }\n")
    await writeFile(join(viteRoot, "sync.queue.ts"), "export default { run: async () => undefined }\n")
    const plugin = hubQueue({ driver: "cloudflare" })
    const nitro = { preset: "cloudflare_module" }
    const configureNitro = () => createQueueNitroConfig(plugin, { development: true, nitro, projectRoot: root, root })
    if (order === "before") await configureNitro()
    const config = { command: "serve", nitro, plugins: [], root: viteRoot, [VITEHUB_PROJECT_ROOT]: root }
    await runConfig(plugin, config)
    await runConfigResolved(plugin, config)
    if (order === "after") await configureNitro()

    expect(existsSync(join(viteRoot, ".vitehub"))).toBe(false)
    const registry = await readFile(join(root, ".vitehub", "queue", "registry.mjs"), "utf8")
    expect(registry).toContain('"sync"')
    expect(registry).toContain('"app/sync"')
    expect(await readFile(join(root, ".vitehub", "queue.d.ts"), "utf8")).toContain("app/sync")

    const resources = await collectViteHubResourceSummaries([plugin])
    expect(resources.map(resource => resource.definition)).toEqual(["app/sync", "sync"])
    expect(config.nitro).toHaveProperty("cloudflare.wrangler.queues.producers", resources.map(resource => ({ binding: resource.binding, queue: resource.name })))
    const cli = await plugin.vitehub!.cli!()
    const step = cli.provision![0]!
    const env = { CLOUDFLARE_ACCOUNT_ID: "account", CLOUDFLARE_API_TOKEN: "token" }
    const actions = await step.plan({
      env,
      fetch: async () => new Response(JSON.stringify({ success: true, result: [] })),
      logger: { log: () => {}, warn: () => {} },
    })
    expect(actions.map(action => action.name)).toEqual(resources.map(resource => resource.name))
    expect(step.recordedState?.({ env })[0]?.declared).toEqual(["app/sync", "sync"])
  })

  it("registers absolute generated paths when Nitro owns the Vite config", async () => {
    const root = await createWelcomeRoot("vitehub-queue-nitro-owned-")
    const plugin = hubQueue({ driver: "cloudflare" })
    const userConfig = {
      [VITEHUB_NITRO_CONFIG_CONTEXT]: true,
      nitro: { preset: "cloudflare_module" },
      root,
    }

    await runConfig(plugin, userConfig)

    expect(userConfig.nitro).toMatchObject({
      handlers: [{ handler: resolve(root, ".vitehub/nitro/queue/middleware.ts") }],
      plugins: [resolve(root, ".vitehub/nitro/queue/plugin.ts")],
    })

    const nitro = await createQueueNitroConfig(plugin, {
      nitro: userConfig.nitro,
      projectRoot: root,
      root,
    })
    expect(nitro).toMatchObject({
      handlers: [{ handler: resolve(root, ".vitehub/nitro/queue/middleware.ts") }],
      plugins: [resolve(root, ".vitehub/nitro/queue/plugin.ts")],
    })
  })

  it("registers and generates the Nitro queue runtime", async () => {
    const root = await createWelcomeRoot("vitehub-queue-nitro-")
    const plugin = hubQueue({ driver: "cloudflare" })
    const external = /^node:/
    const userConfig = { nitro: { cloudflare: { wrangler: { compatibility_flags: ["custom"] } }, plugins: ["server/plugin.ts"], rollupConfig: { external } }, root }

    await runConfig(plugin, userConfig)
    expect(userConfig).toMatchObject({
      nitro: {
        cloudflare: { wrangler: { compatibility_flags: ["custom", "nodejs_compat"], queues: { consumers: [{ queue: "queue--77656c636f6d65" }], producers: [{ binding: "QUEUE_77656C636F6D65", queue: "queue--77656c636f6d65" }] } } },
        handlers: [{ handler: ".vitehub/nitro/queue/middleware.ts", middleware: true, route: "/**" }],
        plugins: [".vitehub/nitro/queue/plugin.ts", "server/plugin.ts"],
        rollupConfig: { external: [external, "cloudflare:workers"] },
      },
    })
    expect((userConfig.nitro.rollupConfig.external as unknown as unknown[])[0]).toBe(external)
    await runConfig(plugin, userConfig)
    expect(userConfig).toMatchObject({
      nitro: { plugins: [".vitehub/nitro/queue/plugin.ts", "server/plugin.ts"] },
    })

    const resolved = {
      build: { outDir: "dist" },
      command: "serve",
      plugins: [],
      [VITEHUB_FEATURES]: { queue: { driver: "cloudflare" } },
      resolve: { alias: [] },
      root,
    }
    await runConfigResolved(plugin, resolved)

    const nitroPlugin = await readNitroFile(root, "plugin.ts")
    const nitroMiddleware = await readNitroFile(root, "middleware.ts")
    const registry = await readFile(join(root, ".vitehub", "queue", "registry.mjs"), "utf8")
    expect(nitroPlugin).toContain("setQueueRuntimeConfig(queueConfig, createLocalQueueRuntimeClient)")
    expect(nitroPlugin).toContain(`"base": ${JSON.stringify(join(root, ".vitehub/data/queue"))}`)
    expect(nitroPlugin).toContain('"driver": "local"')
    expect(nitroPlugin).toContain('"rules": "cloudflare"')
    expect(nitroPlugin).toContain('"development": true')
    expect(nitroPlugin).toContain("startLocalQueue(queueConfig)")
    expect(nitroPlugin).toContain("setQueueRuntimeRegistry(queueRegistry)")
    expect(nitroPlugin).not.toContain("createCloudflareQueueRuntimeClient")
    expect(nitroPlugin).not.toContain("runWithQueueRequestEvent")
    expect(nitroPlugin).not.toContain("hooks.hook('request'")
    expect(nitroPlugin).not.toContain("cloudflare:workers")
    expect(nitroPlugin).not.toContain("cloudflare:queue")
    expect(nitroPlugin).not.toContain("setQueueRuntimeEventDefaults({")
    expect(nitroMiddleware).toContain("defineMiddleware((event, next) =>")
    expect(nitroMiddleware).not.toContain("cloudflare:workers")
    expect(nitroMiddleware).not.toContain("runtimeEvent")
    expect(nitroMiddleware).toContain("return runWithQueueRequestEvent(event, next)")
    expect(registry).toContain("welcome.queue.ts")

    await typecheckGeneratedMiddleware(root, [
      "declare module 'cloudflare:workers' {",
      "  export const env: unknown",
      "  export function waitUntil(promise: Promise<unknown>): void",
      "}",
      "",
    ])

    const addedDefinition = join(root, "follow-up.queue.ts")
    await writeFile(addedDefinition, "export default { run: async () => undefined }\n")
    await (plugin.handleHotUpdate as (context: unknown) => Promise<void>)({
      file: addedDefinition,
      server: { config: resolved },
    })
    expect(await readNitroFile(root, "plugin.ts")).not.toContain("cloudflare:workers")
    expect(await readNitroFile(root, "middleware.ts")).not.toContain("cloudflare:workers")
  }, 15_000)

  it("keeps Cloudflare globals in generated production runtime", async () => {
    const root = await createWelcomeRoot("vitehub-queue-nitro-production-")
    const plugin = hubQueue({ driver: "cloudflare" })
    await runConfigResolved(plugin, {
      build: { outDir: "dist" },
      command: "build",
      nitro: { preset: "cloudflare_module" },
      plugins: [{ name: "nitro:main" }],
      [VITEHUB_FEATURES]: { queue: { driver: "cloudflare" } },
      resolve: { alias: [] },
      root,
    })

    const nitroPlugin = await readNitroFile(root, "plugin.ts")
    const nitroMiddleware = await readNitroFile(root, "middleware.ts")
    expect(nitroPlugin).toContain("import * as vitehubCloudflareWorkers from 'cloudflare:workers'")
    expect(nitroPlugin).toContain("const { env: vitehubEnv, waitUntil: vitehubWaitUntil } = vitehubCloudflareWorkers as unknown as")
    expect(nitroPlugin).toContain("setQueueRuntimeEventDefaults({ env: vitehubEnv, waitUntil: vitehubWaitUntil })")
    expect(nitroPlugin).toContain("setQueueRuntimeConfig(queueConfig, createCloudflareQueueRuntimeClient)")
    expect(nitroPlugin).toContain("queueWorker.queue(batch, env, context)")
    expect(nitroPlugin).not.toContain("local-client")
    expect(nitroPlugin).not.toContain("data/queue")
    expect(nitroMiddleware).toContain("import * as vitehubCloudflareWorkers from 'cloudflare:workers'")
    expect(nitroMiddleware).toContain("Object.assign(event, { env: runtimeEvent.env")

    await typecheckGeneratedMiddleware(root, [
      "declare namespace CloudflareWorkersModule { const __brand: unknown }",
      "declare module 'cloudflare:workers' { export = CloudflareWorkersModule }",
      "",
    ])
  })

  it("runs Vercel jobs in vite dev with the Vercel rules, and keeps the Vercel runtime in a build", async () => {
    const root = await createWelcomeRoot("vitehub-queue-vercel-dev-")
    const pluginFile = join(root, ".vitehub", "nitro", "queue", "plugin.ts")
    const middlewareFile = join(root, ".vitehub", "nitro", "queue", "middleware.ts")

    for (const command of ["serve", "build"] as const) {
      const plugin = hubQueue({ driver: "vercel", region: "iad1" })
      await runConfigResolved(plugin, {
        build: { outDir: "dist" },
        command,
        nitro: { preset: "vercel" },
        plugins: [{ name: "nitro:main" }],
        resolve: { alias: [] },
        root,
      })
      const nitroPlugin = await readFile(pluginFile, "utf8")
      const nitroMiddleware = await readFile(middlewareFile, "utf8")
      expect(existsSync(join(root, ".vitehub", "nitro", "queue", "vercel"))).toBe(true)
      if (command === "serve") {
        expect(nitroPlugin).toContain("setQueueRuntimeConfig(queueConfig, createLocalQueueRuntimeClient)")
        expect(nitroPlugin).toContain('"rules": "vercel"')
        expect(nitroPlugin).not.toContain("@vercel/queue")
        expect(nitroMiddleware).not.toContain("@vercel/functions")
      }
      else {
        expect(nitroPlugin).toContain("setQueueRuntimeConfig(queueConfig, createVercelQueueRuntimeClient)")
        expect(nitroPlugin).toContain('"region": "iad1"')
        expect(nitroPlugin).not.toContain("local-client")
        expect(nitroMiddleware).toContain("@vercel/functions")
      }
    }
  })

  it("keeps inferred Cloudflare queue prefixes aligned across bindings and runtime definitions", async () => {
    const root = await createWelcomeRoot("vitehub-queue-nitro-prefix-")
    const plugin = hubQueue({ namePrefix: "preview-" })
    const userConfig = { nitro: { preset: "cloudflare_module" }, root }
    await runConfig(plugin, userConfig)
    expect(userConfig).toHaveProperty("nitro.cloudflare.wrangler.queues", {
      consumers: [{ queue: "preview-queue--77656c636f6d65" }],
      producers: [{ binding: "QUEUE_77656C636F6D65", queue: "preview-queue--77656c636f6d65" }],
    })

    await runConfigResolved(plugin, {
      ...userConfig,
      queue: { namePrefix: "preview-" },
    })
    const nitroPlugin = await readNitroFile(root, "plugin.ts")
    expect(nitroPlugin).toContain('"preview-queue--77656c636f6d65": "welcome"')
    expect(nitroPlugin).toContain("createQueueCloudflareWorker({ definitions: queueDefinitions")
  })

  it("sets max_batch_size on the Cloudflare consumer from maxBatchSize", async () => {
    const root = await createQueuesRoot("vitehub-queue-max-batch-size-")
    await writeServerQueue(root, "sync", "import { defineQueue } from 'vite-hub/queue'\nexport default defineQueue({ run: async () => undefined, \"maxBatchSize\": 5 })\n")
    await writeServerQueue(root, "mail", "import { defineQueue } from 'vite-hub/queue'\n// maxBatchSize stays at the Cloudflare default.\nexport default defineQueue<{ maxBatchSize: number }>({ run: async ({ payload }) => payload.maxBatchSize })\n")

    const userConfig = await configureCloudflare(root)
    expect(userConfig).toHaveProperty("nitro.cloudflare.wrangler.queues.consumers", expect.arrayContaining([
      { queue: "queue--6d61696c" },
      { max_batch_size: 5, queue: "queue--73796e63" },
    ]))
  })

  it("writes the batch timeout, dead letter queue and retry delay on the Cloudflare consumer", async () => {
    const root = await createQueuesRoot("vitehub-queue-consumer-options-")
    await writeServerQueue(root, "sync", "import { defineQueue } from 'vite-hub/queue'\nexport default defineQueue({ run: async () => undefined, deadLetter: 'failed', maxBatchTimeout: '10s', retries: { delay: '30s', limit: 2 } })\n")
    await writeServerQueue(root, "failed", "import { defineQueue } from 'vite-hub/queue'\nexport default defineQueue({ run: async () => undefined })\n")

    const userConfig = await configureCloudflare(root)
    expect(userConfig).toHaveProperty("nitro.cloudflare.wrangler.queues.consumers", expect.arrayContaining([
      { dead_letter_queue: "queue--6661696c6564", max_batch_timeout: 10, max_retries: 2, queue: "queue--73796e63", retry_delay: 30 },
    ]))
  })

  it.each([
    ["a dead letter queue that is not a Queue Definition", "export default defineQueue({ run: async () => undefined, deadLetter: 'missing' })", "QUEUE_DEAD_LETTER_INVALID"],
    ["a dead letter queue from a variable that is not a const", "let target = 'failed'\nexport default defineQueue({ run: async () => undefined, deadLetter: target })", "QUEUE_DEAD_LETTER_INVALID"],
    ["a batch timeout above 60 seconds", "export default defineQueue({ run: async () => undefined, maxBatchTimeout: '2m' })", "QUEUE_BATCH_TIMEOUT_INVALID"],
    ["a retry delay above 12 hours", "export default defineQueue({ run: async () => undefined, retries: { delay: '13h' } })", "QUEUE_RETRIES_DELAY_INVALID"],
  ])("fails the Cloudflare build for %s", async (_, source, code) => {
    const root = await createQueuesRoot("vitehub-queue-consumer-invalid-")
    await writeServerQueue(root, "sync", `import { defineQueue } from 'vite-hub/queue'\n${source}\n`)
    await writeServerQueue(root, "failed", "import { defineQueue } from 'vite-hub/queue'\nexport default defineQueue({ run: async () => undefined })\n")

    const userConfig = { nitro: { preset: "cloudflare_module" }, root }
    await expect(runConfig(hubQueue({ driver: "cloudflare" }), userConfig)).rejects.toMatchObject({ code })
  })

  it("runs one batch at a time on the Cloudflare consumer when the Definition sets concurrency", async () => {
    const root = await createQueuesRoot("vitehub-queue-concurrency-")
    await writeServerQueue(root, "sync", "import { defineQueue } from 'vite-hub/queue'\nexport default defineQueue({ run: async () => undefined, concurrency: 2, maxBatchSize: 5 })\n")
    await writeServerQueue(root, "mail", "import { defineQueue } from 'vite-hub/queue'\nexport default defineQueue({ run: async () => undefined })\n")

    const userConfig = await configureCloudflare(root)
    expect(userConfig).toHaveProperty("nitro.cloudflare.wrangler.queues.consumers", expect.arrayContaining([
      { queue: "queue--6d61696c" },
      { max_batch_size: 5, max_concurrency: 1, queue: "queue--73796e63" },
    ]))
  })

  it.each([
    ["a variable that is not a const", "let limit = 2\nexport default defineQueue({ run: async () => undefined, concurrency: limit })"],
    ["zero", "export default defineQueue({ run: async () => undefined, concurrency: 0 })"],
    ["a fraction", "export default defineQueue({ run: async () => undefined, concurrency: 1.5 })"],
    ["a call that is not the default export", "const queue = defineQueue({ run: async () => undefined, concurrency: 2 })\nexport default queue"],
  ])("fails the Cloudflare build when it cannot read concurrency from %s", async (_, source) => {
    const root = await createQueuesRoot("vitehub-queue-concurrency-")
    await writeServerQueue(root, "sync", `import { defineQueue } from 'vite-hub/queue'\n${source}\n`)

    await expect(configureCloudflare(root)).rejects.toMatchObject({ code: "QUEUE_CONCURRENCY_INVALID" })
  })

  it("checks the app's own Wrangler consumer against concurrency", async () => {
    const root = await createQueuesRoot("vitehub-queue-concurrency-")
    await writeServerQueue(root, "sync", "import { defineQueue } from 'vite-hub/queue'\nexport default defineQueue({ run: async () => undefined, concurrency: 2 })\n")
    const userConfig = { nitro: { cloudflare: { wrangler: { queues: { consumers: [{ max_concurrency: 10, queue: "queue--73796e63" }] } } }, preset: "cloudflare_module" }, root }

    await expect(runConfig(hubQueue({ driver: "cloudflare" }), userConfig)).rejects.toThrow("has max_concurrency 10, but queue sets 1")
  })

  it.each([
    ["a variable that is not a const", "let size = 5\nexport default defineQueue({ run: async () => undefined, maxBatchSize: size })", "QUEUE_MAX_BATCH_SIZE_INVALID"],
    ["an options call result", "const options = Object.freeze({ run: async () => undefined, maxBatchSize: 5 })\nexport default defineQueue(options)", "QUEUE_BUILD_OPTIONS_UNREADABLE"],
    ["a spread of a call result", "const options = Object.freeze({ maxBatchSize: 5 })\nexport default defineQueue({ run: async () => undefined, ...options })", "QUEUE_BUILD_OPTIONS_UNREADABLE"],
    ["a spread after the option", "const options = { maxBatchSize: 200 }\nexport default defineQueue({ run: async () => undefined, maxBatchSize: 5, ...options })", "QUEUE_MAX_BATCH_SIZE_INVALID"],
    ["a call that is not the default export", "const queue = defineQueue({ run: async () => undefined, maxBatchSize: 5 })\nexport default queue", "QUEUE_MAX_BATCH_SIZE_INVALID"],
    ["a spread in a call that is not the default export", 'const options = { "maxBatchSize": 5 }\nconst queue = defineQueue({ run: async () => undefined, ...options })\nexport default queue', "QUEUE_MAX_BATCH_SIZE_INVALID"],
    ["a computed key in a call that is not the default export", 'const key = "maxBatchSize"\nconst queue = defineQueue({ run: async () => undefined, [key]: 5 })\nexport default queue', "QUEUE_BUILD_OPTIONS_UNREADABLE"],
    ["a value above 100", "export default defineQueue({ run: async () => undefined, maxBatchSize: 200 })", "QUEUE_MAX_BATCH_SIZE_INVALID"],
  ])("fails the Cloudflare build when it cannot read maxBatchSize from %s", async (_, source, code) => {
    const root = await createQueuesRoot("vitehub-queue-max-batch-size-")
    await writeServerQueue(root, "sync", `import { defineQueue } from 'vite-hub/queue'\n${source}\n`)

    await expect(configureCloudflare(root)).rejects.toMatchObject({ code })
  })

  it.each([
    [{ max_batch_size: 5, max_retries: 5 }, undefined],
    [{ max_retries: 5 }, "has max_batch_size unset, but queue sets 5"],
    [{ max_batch_size: 10 }, "has max_batch_size 10, but queue sets 5"],
  ])("checks the app's own Wrangler consumer %j against maxBatchSize", async (consumer, message) => {
    const root = await createQueuesRoot("vitehub-queue-max-batch-size-")
    await writeServerQueue(root, "sync", "import { defineQueue } from 'vite-hub/queue'\nexport default defineQueue({ run: async () => undefined, maxBatchSize: 5 })\n")
    const userConfig = { nitro: { cloudflare: { wrangler: { queues: { consumers: [{ queue: "queue--73796e63", ...consumer }] } } }, preset: "cloudflare_module" }, root }

    const plugin = hubQueue({ driver: "cloudflare" })
    if (message) {
      await expect(runConfig(plugin, userConfig)).rejects.toThrow(message)
      return
    }
    await runConfig(plugin, userConfig)
    expect(userConfig).toHaveProperty("nitro.cloudflare.wrangler.queues.consumers", [{ queue: "queue--73796e63", ...consumer }])
  })

  it("sets max_retries on the Cloudflare consumer from retries.limit", async () => {
    const root = await createQueuesRoot("vitehub-queue-retries-")
    await writeServerQueue(root, "sync", "import { defineQueue } from 'vite-hub/queue'\nexport default defineQueue({ run: async () => undefined, retries: { limit: 10, delay: '1 minute' } })\n")
    await writeServerQueue(root, "mail", "import { defineQueue } from 'vite-hub/queue'\nexport default defineQueue({ run: async () => undefined, retries: { backoff: 'constant' } })\n")
    await writeServerQueue(root, "alias", "import { defineQueue as queue } from 'vite-hub/queue'\nexport default queue({ handler() {}, retries: { limit: 1 } })\n")
    await writeServerQueue(root, "plain", "export default { handler() {}, retries: { limit: 0 } }\n")

    const userConfig = await configureCloudflare(root)
    expect(userConfig).toHaveProperty("nitro.cloudflare.wrangler.queues.consumers", expect.arrayContaining([
      { queue: "queue--6d61696c" },
      { max_retries: 10, queue: "queue--73796e63", retry_delay: 60 },
      { max_retries: 1, queue: "queue--616c696173" },
      { max_retries: 0, queue: "queue--706c61696e" },
    ]))
  })

  it("reads retries from shared constants, imports, and spreads", async () => {
    const root = await createRoot("vitehub-queue-shared-retries-")
    await mkdir(join(root, "server", "lib"), { recursive: true })
    await mkdir(join(root, "server", "queues"), { recursive: true })
    await writeFile(join(root, "server", "lib", "retries.ts"), "export const RETRY_LIMIT = 9\nexport const retries = { limit: RETRY_LIMIT, delay: '5s', backoff: 'exponential' } as const\n")
    await writeFile(join(root, "server", "lib", "index.ts"), "export { retries as sharedRetries } from './retries.ts'\n")
    await writeServerQueue(root, "imported", "import { defineQueue } from 'vite-hub/queue'\nimport { retries } from '../lib/retries.ts'\nexport default defineQueue({ run: async () => undefined, retries })\n")
    await writeServerQueue(root, "reexport", "import { defineQueue } from 'vite-hub/queue'\nimport { sharedRetries } from '../lib/index.js'\nexport default defineQueue({ run: async () => undefined, retries: sharedRetries })\n")
    await writeServerQueue(root, "spread", "import { defineQueue } from 'vite-hub/queue'\nimport { retries } from '../lib/retries'\nexport default defineQueue({ run: async () => undefined, retries: { ...retries, limit: 3 } })\n")
    await writeServerQueue(root, "local", "import { defineQueue } from 'vite-hub/queue'\nimport { RETRY_LIMIT } from '../lib/retries.ts'\nconst options = { concurrency: 2, retries: { limit: RETRY_LIMIT } }\nexport default defineQueue({ run: async () => undefined, ...options })\n")

    const userConfig = await configureCloudflare(root)
    expect(userConfig).toHaveProperty("nitro.cloudflare.wrangler.queues.consumers", expect.arrayContaining([
      { max_retries: 9, queue: "queue--696d706f72746564", retry_delay: 5 },
      { max_retries: 9, queue: "queue--72656578706f7274", retry_delay: 5 },
      { max_retries: 3, queue: "queue--737072656164", retry_delay: 5 },
      { max_concurrency: 1, max_retries: 9, queue: "queue--6c6f63616c" },
    ]))
  })

  it("reads a shared constant that two spreads use more than once", async () => {
    const root = await createQueuesRoot("vitehub-queue-repeated-spread-")
    await writeServerQueue(root, "repeat", "import { defineQueue } from 'vite-hub/queue'\nconst shared = { limit: 6 }\nconst defaults = { ...shared }\nexport default defineQueue({ run: async () => undefined, retries: { ...defaults, ...shared, ...shared } })\n")

    const userConfig = await configureCloudflare(root)
    expect(userConfig).toHaveProperty("nitro.cloudflare.wrangler.queues.consumers", expect.arrayContaining([
      expect.objectContaining({ max_retries: 6 }),
    ]))
  })

  it("fails the build when two files match an extensionless import of retries", async () => {
    const root = await createRoot("vitehub-queue-ambiguous-retries-")
    await mkdir(join(root, "server", "lib"), { recursive: true })
    await mkdir(join(root, "server", "queues"), { recursive: true })
    await writeFile(join(root, "server", "lib", "retries.js"), "export const retries = { limit: 9 }\n")
    await writeFile(join(root, "server", "lib", "retries.mjs"), "export const retries = { limit: 2 }\n")
    await writeServerQueue(root, "sync", "import { defineQueue } from 'vite-hub/queue'\nimport { retries } from '../lib/retries'\nexport default defineQueue({ run: async () => undefined, retries })\n")

    await expect(configureCloudflare(root)).rejects.toMatchObject({ code: "QUEUE_RETRIES_LIMIT_INVALID" })
  })

  it.each([
    ["a constant object with a property assigned later", "const retries = { limit: 1 }\nretries.limit = 9\nexport default defineQueue({ run: async () => undefined, retries })"],
    ["a constant object changed through an alias", "const retries = { limit: 1 }\nconst alias = retries\nalias.limit = 9\nexport default defineQueue({ run: async () => undefined, retries })"],
    ["an imported constant object with a property assigned later", "import { shared as retries } from '../retries.ts'\nretries.limit = 9\nexport default defineQueue({ run: async () => undefined, retries })"],
    ["a circular re-export", "import { cycle } from '../retries.ts'\nexport default defineQueue({ run: async () => undefined, retries: cycle })"],
    ["a circular spread", "const retries = { ...retries }\nexport default defineQueue({ run: async () => undefined, retries })"],
    ["a constant object changed by Object.assign", "const retries = { limit: 1 }\nObject.assign(retries, { limit: 9 })\nexport default defineQueue({ run: async () => undefined, retries })"],
    ["a spread of a constant object with a property assigned later", "const shared = { limit: 1 }\nshared.limit = 9\nexport default defineQueue({ run: async () => undefined, retries: { ...shared } })"],
    ["a call result", "const retries = Object.freeze({ limit: 5 })\nexport default defineQueue({ run: async () => undefined, retries })"],
    ["a spread of a call result", "const retry = Object.freeze({ limit: 5 })\nexport default defineQueue({ run: async () => undefined, retries: { ...retry } })"],
    ["a limit variable that is not a const", "let limit = 5\nexport default defineQueue({ run: async () => undefined, retries: { limit } })"],
    ["a limit from a package", "import { limit } from 'some-package'\nexport default defineQueue({ run: async () => undefined, retries: { limit } })"],
    ["a shared constant above 100", "const retries = { limit: 101 }\nexport default defineQueue({ run: async () => undefined, retries })"],
    ["a call that is not the default export", "const queue = defineQueue({ run: async () => undefined, retries: { limit: 5 } })\nexport default queue"],
    ["a limit above 100", "export default defineQueue({ run: async () => undefined, retries: { limit: 101 } })"],
  ])("fails the Cloudflare build when it cannot read retries.limit from %s", async (_, source) => {
    const root = await createQueuesRoot("vitehub-queue-retries-")
    await writeFile(join(root, "server", "retries.ts"), "export const shared = { limit: 1 }\nexport { cycle } from './retries.ts'\n")
    await writeServerQueue(root, "sync", `import { defineQueue } from 'vite-hub/queue'\n${source}\n`)

    await expect(configureCloudflare(root)).rejects.toMatchObject({ code: "QUEUE_RETRIES_LIMIT_INVALID" })
  })

  it("checks the app's own Wrangler consumer against retries.limit", async () => {
    const root = await createQueuesRoot("vitehub-queue-retries-")
    await writeServerQueue(root, "sync", "import { defineQueue } from 'vite-hub/queue'\nexport default defineQueue({ run: async () => undefined, retries: { limit: 5 } })\n")
    const userConfig = { nitro: { cloudflare: { wrangler: { queues: { consumers: [{ max_retries: 3, queue: "queue--73796e63" }] } } }, preset: "cloudflare_module" }, root }

    await expect(runConfig(hubQueue({ driver: "cloudflare" }), userConfig)).rejects.toThrow("has max_retries 3, but queue sets 5")
  })

  it.each(["root", "environment", "matching"])("checks generated Wrangler output with a %s consumer", async (location) => {
    const root = await createNitroRoot("vitehub-queue-wrangler-output-")
    await writeFile(join(root, "sync.queue.ts"), "export default { handler() {}, retries: { limit: 5 } }\n")
    const section = location === "environment" ? "env.production.queues.consumers" : "queues.consumers"
    await writeFile(join(root, "wrangler.toml"), `[[${section}]]\nqueue = "queue--73796e63"\nmax_retries = ${location === "matching" ? 5 : 1}\ndead_letter_queue = "dead"\n`)
    const config = await createQueueNitroConfig(hubQueue({ driver: "cloudflare" }), { nitro: { preset: "cloudflare_module" }, projectRoot: root, root })
    const nitro = await createNitro({ ...config, rootDir: root, logLevel: 0 })
    try {
      await prepare(nitro)
      if (location !== "matching") {
        await expect(build(nitro)).rejects.toThrow("has max_retries 1, but queue sets 5")
        return
      }
      await build(nitro)
      const wrangler = JSON.parse(await readFile(join(nitro.options.output.serverDir, "wrangler.json"), "utf8"))
      expect(wrangler).toHaveProperty("queues.consumers", [{ dead_letter_queue: "dead", max_retries: 5, queue: "queue--73796e63" }])
    }
    finally {
      await nitro.close()
    }
  }, 45_000)

  it("maps the long Drop deployment to its existing legacy Queue", async () => {
    const root = await createRoot("vitehub-queue-nitro-legacy-")
    await writeFile(join(root, "image-optimization.queue.ts"), "export default { run: async () => undefined }\n")

    const namePrefix = "vitehub-drop-pm-20260719-"
    const plugin = hubQueue({ namePrefix, driver: "cloudflare" })
    const userConfig = { nitro: { preset: "cloudflare_module" }, root }
    await runConfig(plugin, userConfig)
    expect(userConfig).toHaveProperty("nitro.cloudflare.wrangler.queues", {
      consumers: [{ queue: "vitehub-drop-pm-20260719-image-optimization" }],
      producers: [{ binding: "QUEUE_696D6167652D6F7074696D697A6174696F6E", queue: "vitehub-drop-pm-20260719-image-optimization" }],
    })

    await runConfigResolved(plugin, {
      ...userConfig,
      queue: { namePrefix, driver: "cloudflare" },
    })
    const nitroPlugin = await readNitroFile(root, "plugin.ts")
    expect(nitroPlugin).toContain('"vitehub-drop-pm-20260719-image-optimization": "image-optimization"')
  })

  it("uses only the Vite root for Cloudflare Queue discovery and provisioning in plain Vite builds", async () => {
    const root = await createRoot("vitehub-queue-provision-prefix-")
    const viteRoot = join(root, "app")
    await mkdir(viteRoot)
    await mkdir(join(root, "server", "queues"), { recursive: true })
    await writeFile(join(root, "package.json"), "{}")
    await writeServerQueue(root, "sync", "export default { run: async () => undefined }\n")
    await writeFile(join(viteRoot, "welcome.queue.ts"), "export default { run: async () => undefined }\n")

    const plugin = hubQueue({ namePrefix: "preview-" })
    await runConfigResolved(plugin, {
      build: { outDir: "dist" },
      command: "serve",
      nitro: { preset: "cloudflare_module" },
      plugins: [],
      [VITEHUB_FEATURES]: { queue: { namePrefix: "preview-" } },
      resolve: { alias: [] },
      root: viteRoot,
    })
    const registry = await readFile(join(viteRoot, ".vitehub", "queue", "registry.mjs"), "utf8")
    expect(registry).toContain('"welcome"')
    expect(registry).not.toContain('"sync"')
    expect((await collectViteHubResourceSummaries([plugin])).map(resource => resource.definition)).toEqual(["welcome"])
    const cli = await plugin.vitehub!.cli!()
    const fetch = vi.fn(async () => new Response(JSON.stringify({ success: true, result: [] }))) as unknown as typeof globalThis.fetch
    const actions = await cli.provision![0]!.plan({
      env: { CLOUDFLARE_ACCOUNT_ID: "account", CLOUDFLARE_API_TOKEN: "token" },
      fetch,
      logger: { log: () => {}, warn: () => {} },
    })

    expect(actions.map(action => action.name)).toEqual(["preview-queue--77656c636f6d65"])
  })

  it("bounds Cloudflare physical queue names at the provider limit", async () => {
    const root = await createWelcomeRoot("vitehub-queue-nitro-prefix-limit-")
    const config = { nitro: { preset: "cloudflare_module" }, root }
    await runConfig(hubQueue({ namePrefix: "x".repeat(80), driver: "cloudflare" }), config)
    const queue = ((config.nitro as Record<string, unknown>).cloudflare as { wrangler: { queues: { producers: Array<{ queue: string }> } } }).wrangler.queues.producers[0]!.queue
    expect(queue).toHaveLength(63)
  })

  it("rejects invalid Cloudflare queue prefixes during configuration", async () => {
    const root = await createWelcomeRoot("vitehub-queue-nitro-prefix-invalid-")
    for (const namePrefix of ["-preview-", "preview_", "preview/"]) {
      await expect(runConfig(hubQueue({ namePrefix, driver: "cloudflare" }), { nitro: { preset: "cloudflare_module" }, root })).rejects.toThrow(expect.objectContaining({ code: "QUEUE_INVALID_NAME" }))
    }
  })

  it("writes Queue types for the internal import base", async () => {
    const root = await createWelcomeRoot("vitehub-queue-import-base-")
    const resolved = { [VITEHUB_FEATURES]: { queue: {} }, root, nitro: { preset: "vercel" } }

    await runConfigResolved(hubQueue({}), resolved)
    expect(await readFile(join(root, ".vitehub", "queue.d.ts"), "utf8")).toContain('declare module "@vite-hub/queue" {')

    await runConfigResolved(hubQueue({}, { importBase: "vite-hub/queue" }), resolved)
    const types = await readFile(join(root, ".vitehub", "queue.d.ts"), "utf8")
    expect(types).toContain('declare module "vite-hub/queue" {')
    expect(types).not.toContain("@vite-hub/queue")
  })

  it("infers providers for generated Nitro runtime imports", async () => {
    const root = await createWelcomeRoot("vitehub-queue-nitro-")
    const plugin = hubQueue({})
    await runConfigResolved(plugin, { [VITEHUB_FEATURES]: { queue: {} }, root, nitro: { preset: "vercel" } })
    const nitroPlugin = await readNitroFile(root, "plugin.ts")
    expect(nitroPlugin).toContain("@vercel/queue/dist/index.js")
    expect(nitroPlugin).toContain("internal/runtime/vercel-client")
    expect(nitroPlugin).toContain("internal/runtime/state")
    expect(nitroPlugin).not.toContain("/src/runtime/state")
    expect(nitroPlugin).not.toContain("/dist/runtime/state")
    expect(nitroPlugin).not.toContain("@vite-hub/queue/")
    expect(nitroPlugin).toContain("setQueueRuntimeConfig(queueConfig, createVercelQueueRuntimeClient)")
    expect(nitroPlugin).not.toContain("createCloudflareQueueRuntimeClient")
    expect(await readNitroFile(root, "middleware.ts")).not.toContain("runtimeEvent")
  })

  it("runs Queue in the server process on a Node preset", async () => {
    const root = await createWelcomeRoot("vitehub-queue-nitro-node-")
    const plugin = hubQueue()
    const config = { nitro: { preset: "node-server" }, root }
    await runConfig(plugin, config)
    expect(config).not.toHaveProperty("nitro.cloudflare")
    expect(config).not.toHaveProperty("nitro.vercel")
    await runConfigResolved(plugin, { ...config, command: "build" })
    const nitroPlugin = await readNitroFile(root, "plugin.ts")
    expect(nitroPlugin).toContain('"driver": "local"')
    expect(nitroPlugin).toContain('"base": ".vitehub/data/queue"')
    expect(nitroPlugin).toContain("internal/runtime/local-client")
    expect(nitroPlugin).toContain("setQueueRuntimeConfig(queueConfig, createLocalQueueRuntimeClient)")
    expect(nitroPlugin).toContain("startLocalQueue(queueConfig)")
    expect(nitroPlugin).not.toContain('"development"')
    expect(nitroPlugin).not.toContain("@vercel/queue")
    expect(nitroPlugin).not.toContain("cloudflare:")
  })

  function databasePlugin(dialect?: "postgresql" | "sqlite") {
    let config = dialect ? { databases: { default: { dialect } } } : undefined
    return {
      api: { getConfig: () => config },
      name: "@vite-hub/database/vite",
      resolve(next: "postgresql" | "sqlite") {
        config = { databases: { default: { dialect: next } } }
      },
    }
  }

  it.each([["with", "sqlite", true], ["without", undefined, false]] as const)("wires Cloudflare idempotencyKey storage %s a Default Database", async (_name, dialect, wired) => {
    const root = await createRoot("vitehub-queue-cloudflare-idempotency-")
    await writeFile(join(root, "welcome.queue.ts"), "export default { handler: async () => undefined }\n")
    const plugin = hubQueue({ driver: "cloudflare" })
    const config = { command: "build", nitro: { preset: "cloudflare_module" }, plugins: [databasePlugin(dialect)], root }
    await runConfig(plugin, config)
    await runConfigResolved(plugin, config)
    const nitroPlugin = await readNitroFile(root, "plugin.ts")
    expect(nitroPlugin.includes("setQueueRuntimeIdempotency(")).toBe(wired)
    expect(nitroPlugin.includes("setQueueRuntimeOutbox(() => useOutbox())")).toBe(wired)
    expect(nitroPlugin.includes('from "@vite-hub/database"')).toBe(wired)
  })

  it("waits for the Default Database before generating Cloudflare dev and test settings", async () => {
    const root = await createRoot("vitehub-queue-cloudflare-idempotency-")
    await writeFile(join(root, "welcome.queue.ts"), "export default { handler: async () => undefined }\n")
    const database = databasePlugin()
    let finishConfig = () => {}
    const ready = new Promise<void>(resolve => { finishConfig = resolve })
    let markWaiting = () => {}
    const waiting = new Promise<void>(resolve => { markWaiting = resolve })
    const plugin = hubQueue({ driver: "cloudflare" })
    const config = {
      command: "serve", nitro: { preset: "cloudflare_module" }, root,
      plugins: [{ ...database, api: { ...database.api, whenConfigResolved: () => { markWaiting(); return ready } } }],
    }
    const write = runConfigResolved(plugin, config)
    await Promise.race([write, waiting])
    database.resolve("sqlite")
    finishConfig()
    await write
    expect(await readFile(join(root, ".vitehub/nitro/queue/plugin.ts"), "utf8")).toContain('"defaultDatabase": true')
    expect(await readFile(join(root, ".vitehub/queue/test-setup.mjs"), "utf8")).toContain('"defaultDatabase":true')
  })

  it("runs Queue on Postgres on a Node preset with a Postgres Default Database", async () => {
    const root = await createWelcomeRoot("vitehub-queue-nitro-node-postgres-")
    const plugin = hubQueue()
    const config = { nitro: { preset: "node-server" }, plugins: [[databasePlugin("postgresql")]], root, [VITEHUB_FEATURES]: { queue: { cache: false } } }
    const nitroPlugin = await generateNitroPlugin(plugin, config, "build")
    expect(nitroPlugin).toContain('"driver": "postgres"')
    expect(nitroPlugin).toContain('"database": "default"')
    expect(nitroPlugin).toContain('"cache": false')
    expect(nitroPlugin).toContain("startPostgresQueue(queueConfig, () => import(\"@vite-hub/database/runtime/registry\").then(module => module.databases), queueWorkers)")
    expect(nitroPlugin).toContain("internal/runtime/postgres-client")
    expect(nitroPlugin).toContain("setQueueRuntimeConfig(queueConfig, createPostgresQueueRuntimeClient)")
    expect(nitroPlugin).toContain("nitro.hooks.hook('close', closePostgresQueues)")
    expect(nitroPlugin).not.toContain("local-client")
    expect(nitroPlugin).not.toContain("DATABASE_URL")
  })

  it("keeps the local provider without the Database plugin or with an explicit local provider", async () => {
    for (const [options, plugins] of [[undefined, []], [undefined, [databasePlugin("sqlite")]], [{ driver: "local" as const }, [databasePlugin("postgresql")]]] as const) {
      const root = await createWelcomeRoot("vitehub-queue-nitro-node-local-")
      const plugin = hubQueue(options)
      const config = { nitro: { preset: "node-server" }, plugins, root }
      const nitroPlugin = await generateNitroPlugin(plugin, config, "build")
      expect(nitroPlugin).toContain('"driver": "local"')
      expect(nitroPlugin).not.toContain("postgres-client")
    }
  })

  it("reads the Database config again at buildStart when the Database resolves after Queue", async () => {
    const root = await createWelcomeRoot("vitehub-queue-nitro-node-postgres-late-")
    const database = databasePlugin()
    const plugin = hubQueue()
    const config = { nitro: { preset: "node-server" }, plugins: [database], root }
    await runConfig(plugin, config)
    await runConfigResolved(plugin, { ...config, command: "build" })
    const pluginFile = join(root, ".vitehub", "nitro", "queue", "plugin.ts")
    expect(plugin.vitehub?.durability?.()).toMatchObject([{ input: { driver: "local" } }])
    expect(await readFile(pluginFile, "utf8")).toContain('"driver": "local"')
    database.resolve("postgresql")
    await (plugin.buildStart as unknown as () => Promise<void>)()
    const nitroPlugin = await readFile(pluginFile, "utf8")
    expect(nitroPlugin).toContain('"driver": "postgres"')
    expect(nitroPlugin).toContain("module.databases")
    expect(plugin.vitehub?.durability?.()).toMatchObject([{ input: { database: "default", driver: "postgres" } }])
    database.resolve("sqlite")
    await (plugin.buildStart as unknown as () => Promise<void>)()
    expect(await readFile(pluginFile, "utf8")).toContain('"driver": "local"')
    expect(plugin.vitehub?.durability?.()).toMatchObject([{ input: { driver: "local" } }])
  })

  it("writes the Nitro plugin of the Nuxt project root again when the Database resolves at buildStart", async () => {
    const root = await createQueuesRoot("vitehub-queue-nitro-nuxt-postgres-")
    await mkdir(join(root, "app"), { recursive: true })
    await writeServerQueue(root, "welcome", "export default { run: async () => undefined }\n")
    const database = databasePlugin()
    const plugin = hubQueue()
    await createQueueNitroConfig(plugin, { nitro: { preset: "node-server" }, projectRoot: root, root, viteConfig: { plugins: [database] } })
    await runConfigResolved(plugin, { command: "build", nitro: { preset: "node-server" }, plugins: [database], root: join(root, "app") })
    const pluginFile = join(root, ".vitehub", "nitro", "queue", "plugin.ts")
    expect(plugin.vitehub?.durability?.()).toMatchObject([{ input: { driver: "local" } }])
    expect(await readFile(pluginFile, "utf8")).toContain('"driver": "local"')
    database.resolve("postgresql")
    await (plugin.buildStart as unknown as () => Promise<void>)()
    expect(await readFile(pluginFile, "utf8")).toContain('"driver": "postgres"')
    expect(plugin.vitehub?.durability?.()).toMatchObject([{ input: { database: "default", driver: "postgres" } }])
  })

  it("starts an explicit postgres provider without a Database on QUEUE_POSTGRES_URL", async () => {
    const root = await createWelcomeRoot("vitehub-queue-nitro-node-postgres-url-")
    const plugin = hubQueue({ driver: "postgres" })
    const config = { nitro: { preset: "node-server" }, root }
    const nitroPlugin = await generateNitroPlugin(plugin, config, "build")
    expect(nitroPlugin).toContain("startPostgresQueue(queueConfig, undefined, queueWorkers)")
    expect(nitroPlugin).not.toContain('"database"')
  })

  it("runs the jobs of a postgres app with the local engine in `vite dev`", async () => {
    const root = await createWelcomeRoot("vitehub-queue-nitro-node-postgres-dev-")
    const plugin = hubQueue({ driver: "postgres" })
    const config = { nitro: { preset: "node-server" }, root }
    const nitroPlugin = await generateNitroPlugin(plugin, config, "serve")
    expect(nitroPlugin).toContain('"driver": "local"')
    expect(nitroPlugin).toContain('"rules": "postgres"')
    expect(nitroPlugin).not.toContain("postgres-client")
  })

  it.each(["node-server", "cloudflare", "vercel"])("keeps development disclosure disabled for %s in `vite preview`", async (preset) => {
    const root = await createWelcomeRoot("vitehub-queue-nitro-preview-")
    const plugin = hubQueue()
    const config = { nitro: { preset }, root }
    await runConfig(plugin, config, { command: "serve", isPreview: true })
    await runConfigResolved(plugin, { ...config, command: "serve" })
    const nitroPlugin = await readNitroFile(root, "plugin.ts")
    expect(nitroPlugin).not.toContain('"development"')
    expect(nitroPlugin).toContain(`"driver": "${preset === "node-server" ? "local" : preset}"`)
  })

  it("marks the local provider of a Node app as development in `vite dev`", async () => {
    const root = await createWelcomeRoot("vitehub-queue-nitro-node-dev-")
    const plugin = hubQueue()
    const config = { nitro: { preset: "node-server" }, root }
    const nitroPlugin = await generateNitroPlugin(plugin, config, "serve")
    expect(nitroPlugin).toContain('"driver": "local"')
    expect(nitroPlugin).toContain('"development": true')
  })

  it("reads the host of `vitehub()` in `vite dev`, which has no Nitro preset", async () => {
    const root = await createWelcomeRoot("vitehub-queue-dev-host-")
    const plugin = hubQueue()
    const config = { [VITEHUB_DEPLOYMENT_HOST]: "node", root }
    await runConfig(plugin, config, { command: "serve" })
    await runConfigResolved(plugin, { ...config, command: "serve" })
    const nitroPlugin = await readNitroFile(root, "plugin.ts")
    expect(nitroPlugin).toContain('"driver": "local"')
    expect(nitroPlugin).not.toContain('"rules"')
  })

  it("keeps an explicit hosted provider on a Node preset", async () => {
    const root = await createWelcomeRoot("vitehub-queue-nitro-node-vercel-")
    const plugin = hubQueue({ driver: "vercel" })
    await runConfigResolved(plugin, { nitro: { preset: "node-server" }, [VITEHUB_FEATURES]: { queue: { driver: "vercel" } }, root })
    const nitroPlugin = await readNitroFile(root, "plugin.ts")
    expect(nitroPlugin).toContain("createVercelQueueRuntimeClient")
    expect(nitroPlugin).not.toContain("createLocalQueueRuntimeClient")
  })

  it("does not apply Cloudflare name limits to Vercel Nitro queues", async () => {
    const root = await createRoot("vitehub-queue-nitro-vercel-name-")
    await writeFile(join(root, `${"q".repeat(30)}.queue.ts`), "export default { run: async () => undefined }\n")
    const plugin = hubQueue({ driver: "vercel" })

    await expect(runConfigResolved(plugin, {
      [VITEHUB_FEATURES]: { queue: { driver: "vercel" } },
      root,
    })).resolves.toBeUndefined()
  })

  it("uses the Nitro host instead of a mismatched explicit provider", async () => {
    const root = await createWelcomeRoot("vitehub-queue-nitro-host-")
    const plugin = hubQueue({ driver: "cloudflare" })
    const config = { nitro: { preset: "vercel" }, root }
    await runConfig(plugin, config)
    expect(config).not.toHaveProperty("nitro.cloudflare")
    expect(config).not.toHaveProperty("nitro.rollupConfig.external")
    await runConfigResolved(plugin, { ...config, queue: { driver: "cloudflare" } })
    const nitroPlugin = await readNitroFile(root, "plugin.ts")
    expect(nitroPlugin).toContain("const queueConfig = false")
    expect(nitroPlugin).not.toContain("@vercel/queue")
    expect(nitroPlugin).not.toContain("createCloudflareQueueRuntimeClient")
    expect(nitroPlugin).not.toContain("createVercelQueueRuntimeClient")
    expect(nitroPlugin).not.toContain("cloudflare:workers")
    expect(nitroPlugin).not.toContain("cloudflare:queue")
    await (plugin.handleHotUpdate as (context: unknown) => Promise<void>)({
      file: join(root, "welcome.queue.ts"),
      server: { config },
    })
    expect(await readNitroFile(root, "plugin.ts")).toContain("const queueConfig = false")
  })

  it("enables inferred queue config when hubQueue options are omitted", async () => {
    const root = await createWelcomeRoot("vitehub-queue-nitro-")
    const plugin = hubQueue()
    const userConfig = { nitro: { preset: "cloudflare_module" }, root }
    await runConfig(plugin, userConfig)
    expect(userConfig).toHaveProperty("nitro.cloudflare.wrangler.queues.producers")
    expect(userConfig).toHaveProperty("nitro.rollupConfig.external", ["cloudflare:workers"])
    await runConfigResolved(plugin, { root, nitro: { preset: "vercel" } })
    const nitroPlugin = await readNitroFile(root, "plugin.ts")
    expect(nitroPlugin).toContain('"driver": "vercel"')
    expect(nitroPlugin).not.toContain("const queueConfig = false")
  })

  it("loads the Vercel SDK for direct clients without definitions", async () => {
    const root = await createRoot("vitehub-queue-nitro-")
    const plugin = hubQueue({})
    await runConfigResolved(plugin, { [VITEHUB_FEATURES]: { queue: {} }, root, nitro: { preset: "vercel" } })
    const pluginFile = await readNitroFile(root, "plugin.ts")
    const middlewareFile = await readNitroFile(root, "middleware.ts")
    expect(pluginFile).toContain("@vercel/queue")
    expect(pluginFile).toContain("globalThis.__vitehubVercelQueue =")
    expect(`${pluginFile}\n${middlewareFile}`).not.toContain("@vercel/functions")
  })

  it("refreshes the Nitro registry when Queue Definitions change", async () => {
    const root = await createRoot("vitehub-queue-nitro-")
    const plugin = hubQueue({ driver: "vercel" })
    const resolved = { root, nitro: { preset: "vercel" } }
    await runConfigResolved(plugin, resolved)
    const definition = join(root, "welcome.queue.ts")
    await writeFile(definition, "export default { run: async () => undefined }\n")
    await (plugin.handleHotUpdate as (context: unknown) => Promise<void>)({
      file: definition,
      server: { config: resolved },
    })
    expect(await readFile(join(root, ".vitehub", "queue", "registry.mjs"), "utf8")).toContain("welcome.queue.ts")
  })

  it("uses the final Nitro preset and skips disabled runtime registration", async () => {
    const root = await createWelcomeRoot("vitehub-queue-nitro-")
    const plugin = hubQueue()
    const initial = { nitro: {}, root }
    await runConfig(plugin, initial)
    expect(initial.nitro).not.toHaveProperty("cloudflare")
    const resolved = { build: { outDir: "dist" }, command: "build", nitro: { ...initial.nitro, preset: "cloudflare_module" }, plugins: [{ name: "nitro:main" }], [VITEHUB_FEATURES]: { queue: undefined }, root }
    await runConfigResolved(plugin, resolved)
    expect(resolved).toHaveProperty("nitro.cloudflare.wrangler.queues.producers")
    expect(resolved).toHaveProperty("nitro.rollupConfig.external", ["cloudflare:workers"])
    await runBuildEnd(plugin)

    const disabled = { nitro: { preset: "cloudflare_module", handlers: [{ handler: ".vitehub/nitro/queue/middleware.ts", middleware: true, route: "/**" }, { handler: "server/middleware.ts", middleware: true }], plugins: [".vitehub/nitro/queue/plugin.ts", "server/plugin.ts"] }, [VITEHUB_FEATURES]: { queue: false }, root }
    await runConfig(hubQueue(false), disabled)
    expect(disabled.nitro.plugins).toEqual(["server/plugin.ts"])
    expect(disabled.nitro.handlers).toEqual([{ handler: "server/middleware.ts", middleware: true }])
    expect(disabled.nitro).not.toHaveProperty("cloudflare")
  })

  it("registers one Nitro route with a Vercel queue trigger per Queue Definition", async () => {
    const root = await createWelcomeRoot("vitehub-queue-vercel-consumers-")
    await mkdir(join(root, "emails"), { recursive: true })
    await writeFile(join(root, "emails", "digest.queue.ts"), "export default { run: async () => undefined }\n")
    const plugin = hubQueue({ driver: "vercel" })
    const config = {
      build: { outDir: "dist" },
      command: "build",
      nitro: { preset: "vercel", vercel: { functionRules: { "/api/heavy": { memory: 3009 } } } },
      plugins: [{ name: "nitro:main" }],
      root,
    }
    await runConfig(plugin, config)
    await runConfigResolved(plugin, config)
    await runConfigResolved(plugin, config)

    const handlers = Reflect.get(config.nitro, "handlers") as Array<{ handler: string, meta?: object, route?: string }>
    const consumers = handlers.filter(handler => handler.route?.startsWith("/api/vitehub/queues/vercel/"))
    expect(consumers.map(handler => handler.route).sort()).toEqual(["/api/vitehub/queues/vercel/emails/digest", "/api/vitehub/queues/vercel/welcome"])
    expect(consumers.map(handler => handler.meta)).toEqual([{ vitehubAuthAccess: "handler" }, { vitehubAuthAccess: "handler" }])
    expect(config).toHaveProperty(["nitro", "vercel", "functionRules", "/api/heavy"], { memory: 3009 })
    expect(config).toHaveProperty(["nitro", "vercel", "functionRules", "/api/vitehub/queues/vercel/welcome"], {
      environment: { VITEHUB_VERCEL_QUEUE_FUNCTION: "api_Svitehub_Squeues_Svercel_Swelcome_Dfunc" },
      experimentalTriggers: [{
        consumer: "api_Svitehub_Squeues_Svercel_Swelcome_Dfunc",
        maxDeliveries: 4,
        topic: "topic--77656c636f6d65",
        type: "queue/v2beta",
      }],
    })
    for (const consumer of consumers) {
      const handler = await readFile(consumer.handler, "utf8")
      expect(handler).toContain("handleHostedVercelQueueCallback(request, name, definition)")
      expect(handler).toContain("async fetch(request)")
      expect(handler).not.toContain("defineHandler")
    }
  })

  it("limits the Vercel trigger with maxConcurrency and maxDeliveries from the Queue Definition", async () => {
    const root = await createRoot("vitehub-queue-vercel-concurrency-")
    await writeFile(join(root, "capture.queue.ts"), "import { defineQueue } from 'vite-hub/queue'\nexport default defineQueue({ concurrency: 2, retries: { limit: 9 }, run: async () => undefined })\n")
    await writeFile(join(root, "notify.queue.ts"), "export default { retries: { limit: 0 }, run: async () => undefined }\n")
    const config = { nitro: { preset: "vercel" }, root }
    await runConfig(hubQueue({ driver: "vercel" }), config)

    const rules = ["nitro", "vercel", "functionRules"]
    expect(config).toHaveProperty([...rules, "/api/vitehub/queues/vercel/capture", "experimentalTriggers"], [{
      consumer: "api_Svitehub_Squeues_Svercel_Scapture_Dfunc",
      maxConcurrency: 2,
      maxDeliveries: 10,
      topic: "topic--63617074757265",
      type: "queue/v2beta",
    }])
    expect(config).toHaveProperty([...rules, "/api/vitehub/queues/vercel/notify", "experimentalTriggers", 0, "maxDeliveries"], 1)
    expect(config).not.toHaveProperty([...rules, "/api/vitehub/queues/vercel/notify", "experimentalTriggers", 0, "maxConcurrency"])
  })

  it("fails the Vercel build when it cannot read concurrency", async () => {
    const root = await createRoot("vitehub-queue-vercel-concurrency-")
    await writeFile(join(root, "capture.queue.ts"), "import { defineQueue } from 'vite-hub/queue'\nlet limit = 2\nexport default defineQueue({ concurrency: limit, run: async () => undefined })\n")
    await expect(runConfig(hubQueue({ driver: "vercel" }), { nitro: { preset: "vercel" }, root })).rejects.toMatchObject({ code: "QUEUE_CONCURRENCY_INVALID" })
  })

  it.each([
    { preset: "node", vercel: undefined },
    { preset: undefined, vercel: undefined },
    { preset: undefined, vercel: "1" },
  ])("registers Vercel queue consumers only for a Vercel host (preset $preset, VERCEL $vercel)", async ({ preset, vercel }) => {
    const root = await createWelcomeRoot("vitehub-queue-vercel-host-")
    vi.stubEnv("VERCEL", vercel)
    try {
      const config = { nitro: preset ? { preset } : {}, root }
      await runConfig(hubQueue({ driver: "vercel" }), config)
      if (vercel) expect(config).toHaveProperty(["nitro", "vercel", "functionRules", "/api/vitehub/queues/vercel/welcome"])
      else expect(config.nitro).not.toHaveProperty("vercel")
    }
    finally {
      vi.unstubAllEnvs()
    }
  })

  it("rejects invalid postgres worker mode before Nitro listens with an earlier async plugin", async () => {
    const root = await createNitroRoot("vitehub-queue-postgres-output-")
    const asyncPlugin = join(root, "async-plugin.ts")
    await writeFile(asyncPlugin, "export default async () => {}\n")
    const listenGuard = join(root, "listen-guard.mjs")
    await writeFile(listenGuard, `import { Server } from "node:net"
Server.prototype.listen = () => { process.exit(2) }
`)

    const config = await createQueueNitroConfig(hubQueue({ driver: "postgres" }), { nitro: { preset: "node-server" }, projectRoot: root, root })
    const queuePlugin = join(root, ".vitehub/nitro/queue/plugin.ts")
    expect(config).toHaveProperty("plugins", [queuePlugin])
    const nitro = await buildNitro({ ...config, plugins: [asyncPlugin, queuePlugin] }, root)

    const startServer = (workers: string) => execFileAsync(process.execPath, ["--import", listenGuard, join(nitro.options.output.serverDir, "index.mjs")], {
      cwd: root,
      env: { ...process.env, QUEUE_WORKERS: workers },
      timeout: 5000,
    })
    await expect(startServer("no")).rejects.toMatchObject({ code: 1, stderr: expect.stringContaining("QUEUE_WORKERS_INVALID") })
    await expect(startServer("false")).rejects.toMatchObject({ code: 2 })
  }, 45_000)

  it("allows only the trigger-bearing Nitro function to handle Vercel Queue callbacks", async () => {
    const root = await createNitroRoot("vitehub-queue-vercel-output-")
    await writeFile(join(root, "welcome.queue.ts"), "export default { run: async () => undefined }\n")
    const config = await createQueueNitroConfig(hubQueue({ driver: "vercel" }), { nitro: { preset: "vercel", vercel: { entryFormat: "web" } }, projectRoot: root, root })
    const nitro = await buildNitro(config, root)

    const route = "/api/vitehub/queues/vercel/welcome"
    const functionsDir = join(nitro.options.output.dir, "functions")
    const statusFrom = async (dir: string) => {
      const functionDir = join(functionsDir, dir)
      const config = JSON.parse(await readFile(join(functionDir, ".vc-config.json"), "utf8"))
      vi.stubEnv("VITEHUB_VERCEL_QUEUE_FUNCTION", config.environment?.VITEHUB_VERCEL_QUEUE_FUNCTION)
      vi.stubEnv("VERCEL_REGION", "iad1")
      try {
        const { default: handler } = await import(pathToFileURL(join(functionDir, "index.mjs")).href)
        const response = await handler.fetch(new Request(`https://app.example${route}`, { method: "POST" }))
        return response.status
      }
      finally {
        vi.unstubAllEnvs()
      }
    }
    expect(await statusFrom("__server.func")).toBe(404)
    expect(await statusFrom(`${route.slice(1)}.func`)).toBe(400)
  }, 45_000)

  it("preserves custom bindings and skips Cloudflare Pages consumers", async () => {
    const root = await createWelcomeRoot("vitehub-queue-nitro-")
    const plugin = hubQueue({ driver: "cloudflare", binding: "JOBS" })
    const moduleConfig = { nitro: { preset: "cloudflare_module" }, root }
    await runConfig(plugin, moduleConfig)
    expect(moduleConfig).toMatchObject({
      nitro: { cloudflare: { wrangler: { queues: { producers: [{ binding: "JOBS" }] } } } },
    })
    const underscorePages = { nitro: { preset: "cloudflare_pages" }, root }
    await runConfig(plugin, underscorePages)
    expect(underscorePages).toMatchObject({
      nitro: {
        cloudflare: {
          wrangler: {
            compatibility_flags: ["nodejs_compat"],
            queues: { producers: [{ binding: "JOBS", queue: "queue--77656c636f6d65" }] },
          },
        },
      },
    })
    expect(underscorePages.nitro).not.toHaveProperty("cloudflare.wrangler.queues.consumers")
    expect(underscorePages.nitro).not.toHaveProperty("rollupConfig.external")
    const hyphenPages = { nitro: { preset: "cloudflare-pages" }, root }
    await runConfig(plugin, hyphenPages)
    expect(hyphenPages).toHaveProperty("nitro.cloudflare.wrangler.queues.producers", [{ binding: "JOBS", queue: "queue--77656c636f6d65" }])
    expect(hyphenPages.nitro).not.toHaveProperty("cloudflare.wrangler.queues.consumers")

    await runConfigResolved(plugin, {
      build: { outDir: "dist" },
      command: "build",
      nitro: underscorePages.nitro,
      plugins: [],
      [VITEHUB_FEATURES]: { queue: { binding: "JOBS", driver: "cloudflare" } },
      resolve: { alias: [] },
      root,
    })
    const pagesPlugin = await readNitroFile(root, "plugin.ts")
    expect(pagesPlugin).not.toContain("cloudflare:queue")
    expect(pagesPlugin).toContain("cloudflare:workers")
    expect(pagesPlugin).toContain("setQueueRuntimeEventDefaults({ env: vitehubEnv, waitUntil: vitehubWaitUntil })")
  })

  it.each([
    ["rejects Queue Definitions generated after Nitro config resolution", "vitehub-queue-nitro-late-generated-", "cloudflare", "cloudflare_module"],
    ["rejects late Queue Definitions for Vercel Nitro", "vitehub-queue-vercel-late-", "vercel", "vercel"],
  ] as const)("%s", async (_name, prefix, driver, preset) => {
    const root = await createRoot(prefix)
    const plugin = hubQueue({ driver })
    await resolveNitroBuild(plugin, root, preset)
    await writeFile(join(root, "welcome.queue.ts"), "export default { run: async () => undefined }\n")

    await expect(runBuildEnd(plugin)).rejects.toMatchObject({ code: "QUEUE_DEFINITIONS_CHANGED" })
  })

  it("removes Queue bindings when final config discovery is empty", async () => {
    const root = await createRoot("vitehub-queue-nitro-empty-final-")
    const definition = join(root, "welcome.queue.ts")
    await writeFile(definition, "export default { run: async () => undefined }\n")
    const plugin = hubQueue({ driver: "cloudflare" })
    const config = { nitro: { preset: "cloudflare_module" }, root }
    await runConfig(plugin, config)
    expect(config).toHaveProperty("nitro.cloudflare.wrangler.queues")
    await rm(definition)

    const resolvedConfig = {
      ...config,
      build: { outDir: "dist" },
      command: "build",
      plugins: [{ name: "nitro:main" }],
    }
    await runConfigResolved(plugin, resolvedConfig)

    expect(resolvedConfig.nitro).not.toHaveProperty("cloudflare.wrangler.queues")
  })

  it("rejects Queue Definitions removed after Nitro config resolution", async () => {
    const root = await createRoot("vitehub-queue-nitro-late-removed-")
    const definition = join(root, "welcome.queue.ts")
    await writeFile(definition, "export default { run: async () => undefined }\n")
    const plugin = hubQueue({ driver: "cloudflare" })
    await resolveNitroBuild(plugin, root, "cloudflare_module")
    await rm(definition)

    await expect(runBuildEnd(plugin)).rejects.toMatchObject({ code: "QUEUE_DEFINITIONS_CHANGED" })
  })

  it("rejects ambiguous and conflicting custom Cloudflare bindings", async () => {
    const root = await createRoot("vitehub-queue-nitro-")
    await writeFile(join(root, "first.queue.ts"), "export default { run: async () => undefined }\n")
    await writeFile(join(root, "second.queue.ts"), "export default { run: async () => undefined }\n")
    await expect(runConfig(hubQueue({ driver: "cloudflare", binding: "JOBS" }), { nitro: { preset: "cloudflare_module" }, root })).rejects.toThrow(expect.objectContaining({ code: "QUEUE_BINDING_CONFLICT" }))

    await rm(join(root, "second.queue.ts"))
    const generatedBinding = "QUEUE_6669727374"
    await expect(runConfig(hubQueue({ driver: "cloudflare" }), { nitro: { preset: "cloudflare_module", cloudflare: { wrangler: { queues: { producers: [{ binding: generatedBinding, queue: "other" }] } } } }, root })).rejects.toThrow(/already assigned/)
  })
})
