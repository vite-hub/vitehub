import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"

import { afterEach, expect, it } from "vitest"

import viteHubNuxtModule from "../src/nuxt.ts"

const roots: string[] = []

afterEach(async () => {
  await Promise.all(roots.splice(0).map(root => rm(root, { force: true, recursive: true })))
})

it("prepares names from the Vite root and Nuxt server directory, then clears them when disabled", async () => {
  const rootDir = await mkdtemp(join(tmpdir(), "vitehub-nuxt-agent-names-"))
  roots.push(rootDir)
  const viteRoot = join(rootDir, "app")
  const serverDir = join(rootDir, "backend")
  const namesFile = join(rootDir, ".vitehub/types/agents.d.ts")
  const typesEntry = join(rootDir, ".vitehub/types.d.ts")
  await mkdir(join(viteRoot, "src"), { recursive: true })
  await mkdir(join(serverDir, "agents"), { recursive: true })
  await writeFile(join(viteRoot, "src/triager.agent.ts"), "export default {}\n")
  await writeFile(join(serverDir, "agents/support.ts"), "export default {}\n")
  await writeFile(join(rootDir, "package.json"), '{"name":"vitehub-nuxt-agent-names"}')

  const nuxt = () => ({
    options: { buildDir: join(rootDir, ".nuxt"), dev: false, rootDir, serverDir, srcDir: viteRoot, vite: { root: viteRoot } },
  })
  await viteHubNuxtModule({ agent: true, host: "node" }, nuxt())
  await expect(readFile(namesFile, "utf8")).resolves.toContain('    "support": true\n    "triager": true')
  await expect(readFile(typesEntry, "utf8")).resolves.toContain("./types/agents.d.ts")

  await viteHubNuxtModule({ agent: false, host: "node" }, nuxt())
  await expect(readFile(namesFile, "utf8")).rejects.toMatchObject({ code: "ENOENT" })
  await expect(readFile(typesEntry, "utf8")).resolves.not.toContain("./types/agents.d.ts")
})

it.each(["prepare", "build"] as const)("writes the generated Agent files again after Nuxt clears the build directory in nuxt %s", async (command) => {
  const rootDir = await mkdtemp(join(tmpdir(), "vitehub-nuxt-agent-clear-"))
  roots.push(rootDir)
  const serverDir = join(rootDir, "server")
  const buildDir = join(rootDir, ".nuxt")
  await mkdir(join(serverDir, "agents"), { recursive: true })
  await writeFile(join(serverDir, "agents", "support.ts"), "export default {}\n", "utf8")
  await writeFile(join(rootDir, "package.json"), JSON.stringify({ name: "vitehub-nuxt-agent-clear" }), "utf8")

  const hooks = new Map<string, Array<(config: Record<string, unknown>) => Promise<void> | void>>()
  const nuxt = {
    hook(name: string, callback: (config: Record<string, unknown>) => Promise<void> | void) {
      hooks.set(name, [...hooks.get(name) ?? [], callback])
    },
    options: { _prepare: command === "prepare", buildDir, dev: false, rootDir, serverDir, srcDir: rootDir, vite: { define: {} } },
  }
  const call = async (name: string, config: Record<string, unknown> = {}) => {
    for (const callback of hooks.get(name) ?? []) await callback(config)
  }
  const handler = join(buildDir, "vitehub/agent/http-route.ts")

  await viteHubNuxtModule({ agent: true, host: "node" }, nuxt)
  await call("nitro:config")
  await expect(readFile(handler, "utf8")).resolves.toContain("export")

  await rm(buildDir, { force: true, recursive: true })
  await call("build:before")
  await expect(readFile(handler, "utf8")).resolves.toContain("export")
})

it.each([false, true].flatMap(dev => [undefined, false, true].map(noExternals => ({ dev, noExternals }))))("registers Agent handlers and applies Nitro 3 inlining (dev: $dev, noExternals: $noExternals)", async ({ dev, noExternals }) => {
  const rootDir = await mkdtemp(join(tmpdir(), "vitehub-nuxt-agent-root-"))
  roots.push(rootDir)
  const srcDir = join(rootDir, "app")
  const serverDir = join(rootDir, "server")
  const buildDir = join(rootDir, ".nuxt")
  await mkdir(join(serverDir, "agents"), { recursive: true })
  await writeFile(join(serverDir, "agents", "support.ts"), "export default {}\n", "utf8")
  await writeFile(join(rootDir, "package.json"), JSON.stringify({ name: "vitehub-nuxt-agent-root" }), "utf8")

  let nitroConfigHook: ((config: Record<string, unknown>) => Promise<void>) | undefined
  const nuxt = {
    hook(
      name: "close" | "nitro:config",
      callback: (() => Promise<void>) | ((config: Record<string, unknown>) => Promise<void>),
    ) {
      if (name === "nitro:config") {
        nitroConfigHook = callback as (config: Record<string, unknown>) => Promise<void>
      }
    },
    options: {
      app: { baseURL: "/portal/" },
      buildDir,
      dev,
      rootDir,
      serverDir,
      srcDir,
      vite: { define: {} },
    },
  }

  await viteHubNuxtModule({ agent: true, host: "node" }, nuxt)
  await expect(readFile(join(rootDir, ".vitehub/types/agents.d.ts"), "utf8")).resolves.toContain('interface ViteHubAgentRegistry {\n    "support": true\n  }')
  expect(nuxt.options.vite.define).toMatchObject({
    __VITEHUB_APP_BASE_URL__: JSON.stringify("/portal/"),
  })
  if (!nitroConfigHook) throw new TypeError("Expected a Nitro config hook.")
  const nitroConfig: Record<string, unknown> = noExternals === undefined ? {} : { noExternals }
  await nitroConfigHook(nitroConfig)

  const expectedNoExternals = noExternals === true ? true : [
    ...(noExternals === false ? [] : ["@t3tools/provider-runtime", "effect", "@effect/platform-node", "@effect/platform-node-shared"]),
    expect.any(RegExp),
    join(rootDir, ".vitehub"),
    dirname(fileURLToPath(import.meta.resolve("h3/package.json"))),
  ]
  expect(nitroConfig.noExternals).toEqual(expectedNoExternals)
  expect(nitroConfig).toMatchObject({
    handlers: expect.arrayContaining([
      {
        handler: join(buildDir, "vitehub/agent/ready-route.ts"),
        lazy: true,
        route: "/_vitehub/ready",
      },
      {
        handler: join(buildDir, "vitehub/agent/http-route.ts"),
        lazy: true,
        route: "/_vitehub/agents/:agent/chat",
      },
      {
        handler: join(buildDir, "vitehub/agent/http-route.ts"),
        lazy: true,
        route: "/_vitehub/agents/:agent/webhooks/:webhook",
      },
      {
        handler: join(buildDir, "vitehub/agent/declared-webhook-route.ts"),
        lazy: true,
        middleware: true,
        route: "/**",
      },
      ...(dev ? [
        {
          handler: join(buildDir, "vitehub/agent/invocations-dev-handler.ts"),
          lazy: true,
          route: "/_vitehub/agent/invocations/dev",
        },
      ] : []),
    ].map(handler => expect.objectContaining(handler))),
  })

  if (!dev) {
    await nitroConfigHook(nitroConfig)
    expect(nitroConfig.noExternals).toEqual(expectedNoExternals)
  }
})

it.each([
  [{ invocations: "memory" as const }, `installAgentInvocations({ default: "memory" })`],
  [{}, "installAgentInvocations({ journal: { projectRoot: "],
])("installs the app-wide Agent Invocation journal first in the Nuxt Nitro config: %j", async (agent, installation) => {
  const rootDir = await mkdtemp(join(tmpdir(), "vitehub-nuxt-agent-invocations-"))
  roots.push(rootDir)
  const serverDir = join(rootDir, "server")
  await mkdir(join(serverDir, "agents"), { recursive: true })
  await writeFile(join(serverDir, "agents", "support.ts"), "export default {}\n", "utf8")
  await writeFile(join(rootDir, "package.json"), JSON.stringify({ name: "vitehub-nuxt-agent-invocations" }), "utf8")

  let nitroConfigHook: ((config: Record<string, unknown>) => Promise<void>) | undefined
  const nuxt = {
    hook(name: string, callback: (config: Record<string, unknown>) => Promise<void>) {
      if (name === "nitro:config") nitroConfigHook = callback
    },
    options: {
      buildDir: join(rootDir, ".nuxt"),
      dev: false,
      rootDir,
      serverDir,
      srcDir: join(rootDir, "app"),
      vite: { define: {} },
      vitehub: { agent, host: "node" as const },
    },
  }

  await viteHubNuxtModule(undefined, nuxt)
  const generated = join(rootDir, ".vitehub/nitro/agent/invocations.mjs")
  if (!("invocations" in agent)) await expect(readFile(generated, "utf8")).resolves.toContain(installation)
  if (!nitroConfigHook) throw new TypeError("Expected a Nitro config hook.")
  const nitroConfig: Record<string, unknown> = { plugins: ["/app/existing-plugin.mjs"] }
  await nitroConfigHook(nitroConfig)

  const requestPolicy = join(rootDir, ".vitehub/nitro/request-policy.mjs")
  const standardContext = join(rootDir, ".vitehub/nitro/standard-context.mjs")
  expect((nitroConfig.plugins as string[]).slice(0, 4)).toEqual([generated, requestPolicy, standardContext, "/app/existing-plugin.mjs"])
  expect(nitroConfig.plugins).not.toContain(join(rootDir, ".vitehub/nitro/workflow/build-plugin.mjs"))
  expect((nitroConfig.plugins as string[]).filter(plugin => plugin === generated)).toHaveLength(1)
  const source = await readFile(generated, "utf8")
  expect(source).toContain(installation)
  if (!("invocations" in agent)) expect(source).toContain("defaultFileInCwd: true")
})

it("leaves the serve-only Console out of the workflow registry of a Nuxt build", async () => {
  const rootDir = await mkdtemp(join(tmpdir(), "vitehub-nuxt-agent-workflow-registry-"))
  roots.push(rootDir)
  const serverDir = join(rootDir, "server")
  await mkdir(join(serverDir, "agents"), { recursive: true })
  await writeFile(join(serverDir, "agents", "support.ts"), "export default {}\n", "utf8")
  await writeFile(join(rootDir, "package.json"), JSON.stringify({ name: "vitehub-nuxt-agent-workflow-registry" }), "utf8")

  let nitroConfigHook: ((config: Record<string, unknown>) => Promise<void>) | undefined
  const nuxt = {
    hook(name: string, callback: (config: Record<string, unknown>) => Promise<void>) {
      if (name === "nitro:config") nitroConfigHook = callback
    },
    options: { buildDir: join(rootDir, ".nuxt"), dev: false, rootDir, serverDir, srcDir: join(rootDir, "app"), vite: { define: {} } },
  }

  await viteHubNuxtModule({ agent: true, console: false, host: "cloudflare", workflow: true }, nuxt)
  if (!nitroConfigHook) throw new TypeError("Expected a Nitro config hook.")
  await nitroConfigHook({})

  const registry = await readFile(join(rootDir, ".vitehub/workflow/registry-runtime.mjs"), "utf8")
  expect(registry).toContain("setAgentChannelDeliveryWorkflowStateResolver")
  expect(registry).not.toContain("vite-hub/console/server")
})
