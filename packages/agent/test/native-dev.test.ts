import { execFile } from "node:child_process"
import { cpSync } from "node:fs"
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { fileURLToPath, pathToFileURL } from "node:url"
import { promisify } from "node:util"

import { afterEach, describe, expect, it } from "vitest"
import { transformWithOxc } from "vite"

import { VITEHUB_NITRO_CONFIG_CONTEXT } from "@vite-hub/internal/build/vite"
import { importOptionalKV, installChannelKV } from "@vite-hub/channels/server/internal"
import { agentRuntimeModule, channelsRuntimeModule, hubAgent } from "../src/vite.ts"

const execFileAsync = promisify(execFile)
const registryModule = agentRuntimeModule("server/registry")
const channelsInternalModule = channelsRuntimeModule("server/internal")
const registryModuleUrl = pathToFileURL(registryModule).href
const packageRoot = fileURLToPath(new URL("..", import.meta.url))
const roots: string[] = []
afterEach(async () => { await Promise.all(roots.splice(0).map(root => rm(root, { force: true, recursive: true }))) })

type ConfigEnvironmentHook = (name: string, config: { consumer: string }, env: { command: string }) => { resolve?: { noExternal?: unknown } }

describe("Agent package in vite dev", () => {
  it("resolves both generated Channels imports from a nested Agent dependency", async () => {
    const root = await mkdtemp(join(tmpdir(), "vitehub-agent-nested-channels-"))
    roots.push(root)
    const app = join(root, "app")
    const agent = join(app, "node_modules/@vite-hub/agent")
    const channels = join(agent, "node_modules/@vite-hub/channels")
    const channelsRoot = fileURLToPath(new URL(".", import.meta.resolve("@vite-hub/channels/package.json")))
    await mkdir(channels, { recursive: true })
    for (const [source, target] of [[packageRoot, agent], [channelsRoot, channels]]) {
      cpSync(join(source, "package.json"), join(target, "package.json"))
      cpSync(join(source, "dist"), join(target, "dist"), { recursive: true })
    }
    await Promise.all([
      writeFile(join(app, "package.json"), "{}"),
      symlink(join(packageRoot, "node_modules"), join(root, "node_modules"), "junction"),
      symlink(join(channelsRoot, "node_modules"), join(channels, "node_modules"), "junction"),
    ])
    const probe = join(agent, "probe.mjs")
    await writeFile(probe, `
      import assert from "node:assert/strict"
      import { pathToFileURL } from "node:url"
      import { channelsRuntimeModule } from "@vite-hub/agent/vite"
      for (const entry of ["server", "server/internal"]) {
        const installed = import.meta.resolve("@vite-hub/channels/" + entry)
        assert.equal(installed, new URL("./node_modules/@vite-hub/channels/dist/" + entry + ".js", import.meta.url).href)
        const generated = pathToFileURL(channelsRuntimeModule(entry)).href
        assert.equal(generated, installed)
        assert.equal(await import(generated), await import(installed))
      }
    `)
    await execFileAsync(process.execPath, [probe], { cwd: app, timeout: 10_000 })
  })

  it("lets Node load the package in the Nitro environment of vite dev", () => {
    const configEnvironment = hubAgent().configEnvironment as ConfigEnvironmentHook
    expect(configEnvironment("nitro", { consumer: "server" }, { command: "serve" }).resolve).toBeUndefined()
    expect(configEnvironment("nitro", { consumer: "server" }, { command: "build" }).resolve?.noExternal).toEqual(["@vite-hub/agent", "@vite-hub/channels", "@t3tools/provider-runtime"])
    expect(configEnvironment("ssr", { consumer: "server" }, { command: "serve" }).resolve?.noExternal).toEqual(["@vite-hub/agent", "@vite-hub/channels", "@t3tools/provider-runtime"])
  })

  it("reads the registry that the vite dev Nitro plugin installs when Node loads the package", async () => {
    const { stdout } = await execFileAsync(process.execPath, ["--input-type=module", "--eval", `
      import { loadAgent } from "@vite-hub/agent"
      import { installAgentRegistry } from ${JSON.stringify(registryModuleUrl)}
      const agent = { description: "installed" }
      installAgentRegistry({ default: { echo: async () => ({ default: agent }) }, metadata: { echo: { name: "echo" } } })
      process.stdout.write(String(await loadAgent("echo") === agent))
    `], { cwd: packageRoot })
    expect(stdout).toBe("true")
  })

  it("loads the installed Channel host through the native registry and replaces it on reload", async () => {
    const { stdout } = await execFileAsync(process.execPath, ["--input-type=module", "--eval", `
      import { loadAgentHost } from "#vitehub/agent/registry"
      import { installAgentRegistry } from ${JSON.stringify(registryModuleUrl)}
      const calls = []
      await loadAgentHost()
      for (const name of ["first", "second"]) {
        installAgentRegistry({ default: {}, metadata: {}, loadAgentHost: async () => { calls.push(name) } })
        await loadAgentHost()
      }
      installAgentRegistry({ default: {}, metadata: {} })
      await loadAgentHost()
      process.stdout.write(JSON.stringify(calls))
    `], { cwd: packageRoot })
    expect(JSON.parse(stdout)).toEqual(["first", "second"])
  })

  it("writes and registers the registry plugin only for the vite dev server", async () => {
    const root = await mkdtemp(join(tmpdir(), "vitehub-agent-native-dev-"))
    roots.push(root)
    for (const command of ["serve", "build"] as const) {
      const plugin = hubAgent()
      const nitro: { plugins?: string[] } = {}
      const userConfig = { root, nitro, [VITEHUB_NITRO_CONFIG_CONTEXT]: true }
      await (plugin.config as (config: typeof userConfig, env: { command: string, mode: string }) => Promise<unknown>)(userConfig, { command, mode: "development" })
      const resolvedConfig = { root, command, plugins: [], build: { outDir: "dist" }, resolve: { alias: [] }, server: {}, createResolver: () => async () => undefined }
      await (plugin.configResolved as (config: unknown) => Promise<void>)(resolvedConfig)
      const plugins = userConfig.nitro.plugins ?? []
      const registryPlugin = join(root, ".vitehub/agent/registry-dev-plugin.ts")
      if (command === "serve") {
        expect(plugins).toContain(registryPlugin)
        expect(await readFile(registryPlugin, "utf8")).toBe([
          'const appRoot = typeof __VITEHUB_AGENT_APP_ROOT__ === "undefined" ? undefined : __VITEHUB_AGENT_APP_ROOT__',
          'if (appRoot !== undefined) Reflect.set(globalThis, ["__VITEHUB_", "AGENT_APP_ROOT", "__"].join(""), appRoot)',
          `import { installAgentRegistry as viteHubInstall0 } from ${JSON.stringify(registryModule)}`,
          'import * as viteHubModule0 from "./registry.mjs"',
          `import { installChannelKV as viteHubInstall1 } from ${JSON.stringify(channelsInternalModule)}`,
          `import { installChannelServerEnv as viteHubInstall2 } from ${JSON.stringify(channelsInternalModule)}`,
          "",
          "viteHubInstall0(viteHubModule0)",
          "viteHubInstall1(undefined)",
          "viteHubInstall2(undefined)",
          "",
          "export default function viteHubNativePackagesPlugin() {}",
          "",
        ].join("\n"))
      }
      else expect(plugins).not.toContain(registryPlugin)
    }
  })

  it("installs the native registry before existing plugin modules evaluate, on startup and reload", async () => {
    const root = await mkdtemp(join(tmpdir(), "vitehub-agent-native-order-"))
    roots.push(root)
    const consumer = join(root, "consumer.mjs")
    const plugin = hubAgent()
    const config = { root, nitro: { plugins: [consumer] }, [VITEHUB_NITRO_CONFIG_CONTEXT]: true }
    await (plugin.config as (config: unknown, env: unknown) => Promise<unknown>)(config, { command: "serve", mode: "development" })
    await (plugin.configResolved as (config: unknown) => Promise<void>)({ root, command: "serve", plugins: [], build: { outDir: "dist" }, resolve: { alias: [] }, server: {}, createResolver: () => async () => undefined })
    const installer = join(root, ".vitehub/agent/registry-dev-plugin.ts")
    const source = (await readFile(installer, "utf8")).replaceAll(JSON.stringify(registryModule), JSON.stringify(registryModuleUrl))
    await writeFile(consumer, `import { loadAgent } from ${JSON.stringify(import.meta.resolve("@vite-hub/agent"))}\nprocess.stdout.write((await loadAgent("echo")).description)\nexport default () => {}\n`)
    for (const revision of ["first", "second"]) {
      await writeFile(join(root, ".vitehub/agent/registry.mjs"), `export default { echo: async () => ({ default: { description: ${JSON.stringify(revision)} } }) }\nexport const metadata = { echo: { name: "echo" } }\n`)
      await writeFile(installer.replace(".ts", `-${revision}.mjs`), source.replace("./registry.mjs", `./registry-${revision}.mjs`))
      await writeFile(join(root, `.vitehub/agent/registry-${revision}.mjs`), await readFile(join(root, ".vitehub/agent/registry.mjs")))
      await writeFile(join(root, `${revision}.mjs`), config.nitro.plugins.map(path => `import ${JSON.stringify(pathToFileURL(path === installer ? installer.replace(".ts", `-${revision}.mjs`) : path).href + `?${revision}`)}`).join("\n"))
    }
    const { stdout } = await execFileAsync(process.execPath, ["--input-type=module", "--eval", `await import(${JSON.stringify(pathToFileURL(join(root, "first.mjs")).href)}); await import(${JSON.stringify(pathToFileURL(join(root, "second.mjs")).href)})`])
    expect(stdout).toBe("firstsecond")
  })

  it.each(["vite", "nitro"])("preserves standalone provider discovery from the app root with %s defines", async (transform) => {
    const root = await mkdtemp(join(tmpdir(), "vitehub-agent-native-root-"))
    const cwd = await mkdtemp(join(tmpdir(), "vitehub-agent-native-cwd-"))
    roots.push(root, cwd)
    const binary = join(root, "node_modules/@openai/codex/bin/codex.js")
    await mkdir(join(root, "node_modules/@openai/codex/bin"), { recursive: true })
    await writeFile(join(root, "package.json"), "{}")
    await writeFile(join(root, "node_modules/@openai/codex/package.json"), JSON.stringify({ name: "@openai/codex" }))
    await writeFile(binary, "")

    const plugin = hubAgent()
    const config = { root, nitro: {}, [VITEHUB_NITRO_CONFIG_CONTEXT]: true }
    const result = await (plugin.config as (config: unknown, env: unknown) => Promise<{ define: Record<string, string> }>)(config, { command: "serve", mode: "development" })
    await (plugin.configResolved as (config: unknown) => Promise<void>)({ root, command: "serve", plugins: [], build: { outDir: "dist" }, resolve: { alias: [] }, server: {}, createResolver: () => async () => undefined })
    const installer = join(root, ".vitehub/agent/registry-dev-plugin.ts")
    let source = (await readFile(installer, "utf8")).replaceAll(JSON.stringify(registryModule), JSON.stringify(registryModuleUrl))
    if (transform === "vite") source = (await transformWithOxc(source, installer, { define: result.define })).code
    else {
      const nitro = config.nitro as { replace: Record<string, string> }
      source = source.replaceAll(/\b__VITEHUB_AGENT_APP_ROOT__\b/g, nitro.replace.__VITEHUB_AGENT_APP_ROOT__!)
    }
    await writeFile(join(root, ".vitehub/agent/registry.mjs"), "export default {}; export const metadata = {}\n")
    const nativeInstaller = installer.replace(".ts", ".mjs")
    await writeFile(nativeInstaller, source)
    const resolver = new URL("../src/internal/provider-runtime-packages.ts", import.meta.url).href
    const { stdout } = await execFileAsync(process.execPath, ["--input-type=module", "--eval", `
      import { resolveInstalledProviderExecutable } from ${JSON.stringify(resolver)}
      const before = resolveInstalledProviderExecutable("codex", { platform: "linux" })
      await import(${JSON.stringify(pathToFileURL(nativeInstaller).href)})
      process.stdout.write(JSON.stringify({
        before: before === ${JSON.stringify(binary)},
        after: resolveInstalledProviderExecutable("codex", { platform: "linux" }),
        appRoot: globalThis.__VITEHUB_AGENT_APP_ROOT__,
      }))
    `], { cwd })
    expect(JSON.parse(stdout)).toEqual({ before: false, after: binary, appRoot: root })
  })

  it("installs the KV package that Vite resolves when the host configures KV", async () => {
    const root = await mkdtemp(join(tmpdir(), "vitehub-agent-native-dev-kv-"))
    roots.push(root)
    const plugin = hubAgent({ kvImport: "vite-hub/kv" } as never)
    const resolvedConfig = { root, command: "serve", plugins: [{ name: "@vite-hub/kv/vite" }], build: { outDir: "dist" }, resolve: { alias: [] }, server: {}, createResolver: () => async () => undefined }
    await (plugin.configResolved as (config: unknown) => Promise<void>)(resolvedConfig)
    expect(await readFile(join(root, ".vitehub/agent/registry-dev-plugin.ts"), "utf8")).toContain([
      `import { installChannelKV as viteHubInstall1 } from ${JSON.stringify(channelsInternalModule)}`,
      'import * as viteHubModule1 from "vite-hub/kv"',
    ].join("\n"))

    const module = { kv: { get: async () => "installed" } } as never
    installChannelKV(module)
    expect(await importOptionalKV()).toBe(module)
    installChannelKV(undefined)
  })

  it("hands the generated Server Env module to the native Agent and clears it when Env is removed", async () => {
    const root = await mkdtemp(join(tmpdir(), "vitehub-agent-native-dev-env-"))
    roots.push(root)
    for (const plugins of [[{ name: "@vite-hub/env/vite" }], []]) {
      const plugin = hubAgent()
      await (plugin.configResolved as (config: unknown) => Promise<void>)({ root, command: "serve", plugins, build: { outDir: "dist" }, resolve: { alias: [] }, server: {}, createResolver: () => async () => undefined })
      const source = await readFile(join(root, ".vitehub/agent/registry-dev-plugin.ts"), "utf8")
      if (plugins.length) {
        expect(source).toContain('import * as viteHubModule2 from "#vitehub/env/server"')
        expect(source).toContain("viteHubInstall2(viteHubModule2)")
      }
      else {
        expect(source).not.toContain('from "#vitehub/env/server"')
        expect(source).toContain("viteHubInstall2(undefined)")
      }
    }
  })
})
