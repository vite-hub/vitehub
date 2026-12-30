import { mkdir, readdir, readFile, symlink, writeFile } from "node:fs/promises"
import { join, resolve } from "node:path"
import { pathToFileURL } from "node:url"

import { createBuilder, type Plugin } from "vite"
import { describe, expect, it } from "vitest"

import { frameworkHost } from "../src/internal/framework-host.ts"
import { vitehub as wakuVitehub } from "../src/internal/framework-waku.ts"
import { tempDir } from "./support/slice-b/temp-dir.ts"

const options = { agent: false, console: false, database: false, env: false, host: "node", kv: true } as const

async function app(): Promise<string> {
  const root = await tempDir(".framework-host-", import.meta.dirname)
  await mkdir(join(root, "server/api"), { recursive: true })
  await mkdir(join(root, "framework"))
  await mkdir(join(root, "pages"))
  await mkdir(join(root, "client"))
  await writeFile(join(root, "client/report.html"), "static")
  await symlink(resolve(import.meta.dirname, "../../../node_modules"), join(root, "node_modules"), "dir")
  await writeFile(join(root, "package.json"), '{"private":true,"type":"module"}\n')
  await writeFile(join(root, "pages/about.html"), "<p>about</p>\n")
  await writeFile(join(root, "server/api/plugin.get.ts"), `
    import { defineEventHandler } from "vite-hub/server"
    export default defineEventHandler(() => ({ plugin: __USER_PLUGIN__ }))
  `)
  await writeFile(join(root, "framework/entry.ts"), `
    import { kv } from "vite-hub/kv"
    export default { fetch: async () => Response.json({ page: __USER_PLUGIN__, kv: typeof kv.get }) }
  `)
  return root
}

async function outputText(directory: string): Promise<string> {
  const files = await readdir(directory, { recursive: true, withFileTypes: true })
  const texts = await Promise.all(files.filter(file => file.isFile() && /\.m?js$/.test(file.name)).map(file => readFile(join(file.parentPath, file.name), "utf8")))
  return texts.join("\n")
}

describe("the build half of the framework host", () => {
  it("builds the framework one time, then builds server/ with the app's own Vite plugins", { timeout: 240_000 }, async () => {
    const root = await app()
    const seen: string[] = []
    const environments = new Set<string>()
    const userPlugin: Plugin = {
      name: "user-plugin",
      transform(code, id) {
        environments.add(this.environment.name)
        if (!code.includes("__USER_PLUGIN__")) return
        seen.push(`${this.environment.name}:${id.slice(root.length + 1)}`)
        return code.replaceAll("__USER_PLUGIN__", '"from-the-user-plugin"')
      },
    }
    const host = frameworkHost(options)

    const phaseOne = await createBuilder({
      configFile: false, logLevel: "silent", root,
      plugins: [[host.plugins()], userPlugin],
      environments: { ssr: { build: { outDir: "framework-out", rollupOptions: { input: join(root, "framework/entry.ts") } } } },
    })
    await phaseOne.build(phaseOne.environments.ssr!)

    expect(Object.keys(phaseOne.environments), "The ViteHub plugins are off in the framework's build.").not.toContain("nitro")
    expect(host.pluginsBeside()).toEqual([userPlugin])
    expect(process.env.VITEHUB_PRERENDER, "The framework prerenders now, in plain Node.").toBe("1")
    expect(seen).toEqual(["ssr:framework/entry.ts"])
    const entry = join(root, "framework-out/entry.js")
    const built = await readFile(entry, "utf8")
    expect(built).toMatch(/from\s*["']vite-hub\/kv["']/)
    expect(built).toContain("from-the-user-plugin")

    seen.length = 0
    environments.clear()
    await host.buildServer({ entry, publicDir: join(root, "client"), prerenderDir: join(root, "pages"), plugins: host.pluginsBeside() })

    expect(userPlugin.applyToEnvironment).toBeUndefined()
    expect(seen).toEqual(["nitro:server/api/plugin.get.ts"])
    expect(process.env.VITEHUB_PRERENDER).toBeUndefined()
    expect(process.env.VITEHUB_PRERENDER_KV).toBeUndefined()
    expect(process.env.VITEHUB_PRERENDER_BLOB).toBeUndefined()
    expect([...environments], "Phase one already ran the app's plugins on the framework's code.").toEqual(["nitro"])
    const server = await outputText(join(root, ".output/server"))
    expect(server).not.toContain("__USER_PLUGIN__")
    expect(server.match(/from-the-user-plugin/g)).toHaveLength(2)
    expect(await readFile(join(root, ".output/public/report.html"), "utf8")).toBe("static")
    expect(await readdir(join(root, ".output/public"))).not.toContain("report")
    expect(await readFile(join(root, ".output/public/about/index.html"), "utf8")).toBe("<p>about</p>\n")
  })

  it("resolves the CMS Blob store during framework prerender", { timeout: 240_000 }, async () => {
    const root = await app()
    await writeFile(join(root, "server/content.ts"), `
      import { defineContent } from "vite-hub/content"
      export default defineContent({ collections: {}, store: { type: "blob-database" } })
    `)
    await writeFile(join(root, "framework/entry.ts"), 'export { blob } from "#vitehub/blob/config"')
    const host = frameworkHost({ host: "node", console: false })
    try {
      const phaseOne = await createBuilder({
        configFile: false, logLevel: "silent", root,
        plugins: [host.plugins()],
        environments: { ssr: { build: { outDir: "framework-out", rollupOptions: { input: join(root, "framework/entry.ts") } } } },
      })
      await phaseOne.build(phaseOne.environments.ssr!)
      expect(JSON.parse(process.env.VITEHUB_PRERENDER_BLOB ?? "null")).toMatchObject({ store: { driver: "fs" } })
      const entry = await import(pathToFileURL(join(root, "framework-out/entry.js")).href)
      expect(entry.blob).toMatchObject({ store: { driver: expect.any(String) } })
    }
    finally {
      delete process.env.VITEHUB_PRERENDER
      delete process.env.VITEHUB_PRERENDER_KV
      delete process.env.VITEHUB_PRERENDER_BLOB
    }
  })

  it("gives the framework's build the discovered Agent names and the KV options of the app", { timeout: 240_000 }, async () => {
    const root = await app()
    await mkdir(join(root, "server/agents"))
    await writeFile(join(root, "server/agents/durable.ts"), `
      import { defineAgent } from "vite-hub/agent"
      export default defineAgent({ driver: { model: "test/model", instructions: "Answer." } })
    `)
    await writeFile(join(root, "framework/entry.ts"), `
      import durable from "../server/agents/durable"
      export default { fetch: async () => Response.json({ agent: typeof durable }) }
    `)
    await writeFile(join(root, "vitehub.config.ts"), 'export default { kv: { driver: "fs-lite", base: ".custom-kv" } }')
    const host = frameworkHost({ ...options, agent: true })

    try {
      const phaseOne = await createBuilder({
        configFile: false, logLevel: "silent", root,
        plugins: [host.plugins()],
        environments: { ssr: { build: { outDir: "framework-out", rollupOptions: { input: join(root, "framework/entry.ts") } } } },
      })
      await phaseOne.build(phaseOne.environments.ssr!)

      const built = await readFile(join(root, "framework-out/entry.js"), "utf8")
      expect(built, "A route of the framework starts this Agent as a Workflow run, as a route of server/api does.").toMatch(/withDiscoveredAgentName\(\s*defineAgent\([^]*?\),\s*"durable"\s*\)/)
      expect(built, "Nitro bundles the Agent runtime one time, in phase two.").toMatch(/import \{[^}]*withDiscoveredAgentName[^}]*\} from "[^"]*\/server\/internal\.[jt]s"/)
      expect(JSON.parse(process.env.VITEHUB_PRERENDER_KV ?? "null")).toMatchObject({ store: { base: ".custom-kv", driver: "fs-lite" } })
    }
    finally {
      delete process.env.VITEHUB_PRERENDER
      delete process.env.VITEHUB_PRERENDER_KV
      delete process.env.VITEHUB_PRERENDER_BLOB
    }
  })

  it("gives the framework's build the app's own modules behind a #vitehub import", { timeout: 240_000 }, async () => {
    const root = await app()
    await mkdir(join(root, "shared"))
    await writeFile(join(root, "shared/abilities.ts"), `
      import { defineAbilities } from "vite-hub/auth/abilities"
      export default defineAbilities({ "posts.edit": () => "rule-of-the-app" })
    `)
    await writeFile(join(root, "server/auth.ts"), `
      import { defineAuth } from "vite-hub/auth"
      export default defineAuth({ emailAndPassword: { enabled: true } })
    `)
    await writeFile(join(root, "framework/entry.ts"), `
      import { useAbility } from "vite-hub/auth/vue"
      globalThis.addEventListener("load", () => useAbility("posts.edit"))
      export default { fetch: async () => Response.json({ ability: typeof useAbility }) }
    `)
    const host = frameworkHost({ ...options, auth: true })

    try {
      const phaseOne = await createBuilder({
        configFile: false, logLevel: "silent", root,
        plugins: [host.plugins()],
        environments: {
          client: { build: { outDir: "framework-out/client", rollupOptions: { input: join(root, "framework/entry.ts") } } },
          ssr: { build: { outDir: "framework-out/ssr", rollupOptions: { input: join(root, "framework/entry.ts") } } },
        },
      })
      const names = phaseOne.config.plugins.map(plugin => plugin.name)
      expect(names, "No ViteHub plugin answers the import in the framework's build.").not.toContain("@vite-hub/auth/vite")
      expect(names.indexOf("vite-hub/framework-build"), "The host answers before Vite reads the fallback in the package's imports.").toBeLessThan(names.indexOf("vite:resolve-builtin"))

      for (const name of ["client", "ssr"]) {
        await phaseOne.build(phaseOne.environments[name]!)
        expect(await outputText(join(root, "framework-out", name)), `The ${name} bundle holds the rules of shared/abilities.ts.`).toContain("rule-of-the-app")
      }
    }
    finally {
      delete process.env.VITEHUB_PRERENDER
      delete process.env.VITEHUB_PRERENDER_KV
      delete process.env.VITEHUB_PRERENDER_BLOB
    }
  })

  it("takes the prerender variables back when the framework's build fails", { timeout: 240_000 }, async () => {
    const root = await app()
    const broken: Plugin = { name: "broken", transform: { filter: { id: /framework\/entry/ }, handler() { throw new Error("the framework build failed") } } }
    const phaseOne = await createBuilder({
      configFile: false, logLevel: "silent", root,
      plugins: [frameworkHost(options).plugins(), broken],
      environments: { ssr: { build: { outDir: "framework-out", rollupOptions: { input: join(root, "framework/entry.ts") } } } },
    })
    try {
      await expect(phaseOne.build(phaseOne.environments.ssr!)).rejects.toThrow("the framework build failed")
      expect(process.env.VITEHUB_PRERENDER).toBeUndefined()
      expect(process.env.VITEHUB_PRERENDER_KV).toBeUndefined()
    }
    finally {
      delete process.env.VITEHUB_PRERENDER
      delete process.env.VITEHUB_PRERENDER_KV
    }
  })

  it.each(["/static/", "./", "https://cdn.example.com/assets/", "//cdn.example.com/assets/"])("keeps Waku build assets at %s", async (base) => {
    const key = "import.meta.env.WAKU_CONFIG_BASE_PATH"
    const builder = await createBuilder({
      configFile: false, logLevel: "silent", root: await app(), nitro: { baseURL: "/docs/" },
      plugins: [
        wakuVitehub(options),
        { name: "waku:vite-plugins:environments", config: () => ({ base, define: { [key]: JSON.stringify("/") } }) },
      ],
    })
    expect(builder.config.base).toBe(base)
    expect(builder.config.define?.[key]).toBe(JSON.stringify("/docs/"))
  })

  it("builds the same app again after the framework failed while it prerendered", { timeout: 240_000 }, async () => {
    const root = await app()
    const start = (kv: string) => createBuilder({
      configFile: false, logLevel: "silent", root,
      plugins: [frameworkHost({ ...options, kv: { driver: "fs-lite", base: kv } }).plugins()],
      environments: { ssr: { build: { outDir: "framework-out", rollupOptions: { input: join(root, "framework/entry.ts") } } } },
    })
    try {
      const failed = await start(".kv-failed")
      await failed.build(failed.environments.ssr!)
      expect(process.env.VITEHUB_PRERENDER, "The framework prerenders next, and its page throws. Phase two never starts.").toBe("1")

      const fixed = await start(".kv-fixed")
      await fixed.build(fixed.environments.ssr!)
      expect(JSON.parse(process.env.VITEHUB_PRERENDER_KV ?? "null")).toMatchObject({ store: { base: ".kv-fixed" } })
    }
    finally {
      delete process.env.VITEHUB_PRERENDER
      delete process.env.VITEHUB_PRERENDER_KV
    }
  })

  it.each([
    { base: "/docs", nitro: {} },
    { base: "/", nitro: { baseURL: "/docs/" } },
  ])("serves routes and public files below /docs with framework base $base", { timeout: 240_000 }, async ({ base, nitro }) => {
    const root = await app()
    const host = frameworkHost(options)
    const userPlugin: Plugin = { name: "user-plugin", transform: code => code.includes("__USER_PLUGIN__") ? code.replaceAll("__USER_PLUGIN__", "1") : undefined }
    const phaseOne = await createBuilder({
      configFile: false, logLevel: "silent", root,
      nitro,
      plugins: [[host.plugins()], userPlugin],
      environments: { ssr: { build: { outDir: "framework-out", rollupOptions: { input: join(root, "framework/entry.ts") } } } },
    })
    await phaseOne.build(phaseOne.environments.ssr!)
    await host.buildServer({ base, entry: join(root, "framework-out/entry.js"), publicDir: join(root, "client"), prerenderDir: join(root, "pages"), plugins: host.pluginsBeside() })

    const server = await outputText(join(root, ".output/server"))
    expect(server, "Nitro puts the base before each route.").toContain("/docs/api/plugin")
    expect(server).toContain('"/docs/about.html"')
    expect(server).not.toContain("/docs/docs/")
  })

  it("stops a second framework build in one process while the first waits for phase two", { timeout: 240_000 }, async () => {
    const root = await app()
    const otherRoot = await app()
    const first = frameworkHost({ ...options, kv: { driver: "fs-lite", base: ".kv-one" } })
    const second = frameworkHost({ ...options, kv: { driver: "fs-lite", base: ".kv-two" } })
    const start = (host: ReturnType<typeof frameworkHost>, from = root) => createBuilder({
      configFile: false, logLevel: "silent", root: from,
      plugins: [host.plugins()],
      environments: { ssr: { build: { outDir: "framework-out", rollupOptions: { input: join(from, "framework/entry.ts") } } } },
    })
    try {
      const builder = await start(first)
      await builder.build(builder.environments.ssr!)
      const before = process.env.VITEHUB_PRERENDER_KV

      const other = await start(second, otherRoot)
      await expect(other.build(other.environments.ssr!), "Two builds would share one `process.env`: the second would prerender with the first's store.").rejects.toThrow("VITE_HUB_FRAMEWORK_BUILD_CONCURRENT")
      expect(process.env.VITEHUB_PRERENDER_KV).toBe(before)

      await first.buildServer({ entry: join(root, "framework-out/entry.js"), publicDir: join(root, "client"), prerenderDir: join(root, "pages"), plugins: first.pluginsBeside() })
      expect(process.env.VITEHUB_PRERENDER).toBeUndefined()
      await other.build(other.environments.ssr!)
      expect(JSON.parse(process.env.VITEHUB_PRERENDER_KV ?? "null")).toMatchObject({ store: { base: ".kv-two" } })
    }
    finally {
      delete process.env.VITEHUB_PRERENDER
      delete process.env.VITEHUB_PRERENDER_KV
    }
  })

  it("lets a framework build each environment with its own copy of the plugins, as Vike does", { timeout: 240_000 }, async () => {
    const root = await app()
    const start = () => createBuilder({
      configFile: false, logLevel: "silent", root,
      plugins: [frameworkHost(options).plugins()],
      environments: { ssr: { build: { outDir: "framework-out", rollupOptions: { input: join(root, "framework/entry.ts") } } } },
    })
    try {
      await start()
      expect(process.env.VITEHUB_PRERENDER, "A config that is only resolved does not prerender, as when Vike reads it twice.").toBeUndefined()
      const builder = await start()
      await builder.build(builder.environments.ssr!)
      expect(process.env.VITEHUB_PRERENDER).toBe("1")
      const next = await start()
      await next.build(next.environments.ssr!)
    }
    finally {
      delete process.env.VITEHUB_PRERENDER
      delete process.env.VITEHUB_PRERENDER_KV
    }
  })

  it("stops when the adapter runs before Vite resolved a config", async () => {
    await expect(frameworkHost(options).buildServer({ entry: "entry.js", publicDir: "." })).rejects.toMatchObject({ code: "VITE_HUB_FRAMEWORK_BUILD_NO_CONFIG" })
  })
})
