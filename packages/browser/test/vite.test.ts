import { execFile } from "node:child_process"
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { dirname, join, parse, resolve } from "node:path"
import { pathToFileURL } from "node:url"
import { promisify } from "node:util"

import { collectViteHubProviderOutputEntries } from "@vite-hub/internal/inspect"
import { describe, expect, it, onTestFinished, vi } from "vitest"
import { nitro } from "nitro/vite"
import { build, createServer, resolveConfig } from "vite"

import { hubBrowser, selectBrowserDriver } from "../src/vite.ts"

const execFileAsync = promisify(execFile)
const tsc = resolve(import.meta.dirname, "../../../node_modules/typescript/bin/tsc")

interface BrowserBuildConfig extends Record<string, unknown> {
  build: { outDir: string }
  command: "build"
  mode: string
  nitro: Record<string, unknown>
  root: string
}

async function runHook(hook: unknown, ...args: unknown[]): Promise<unknown> {
  return await runHookWithContext(hook, undefined, ...args)
}

async function runHookWithContext(hook: unknown, context: unknown, ...args: unknown[]): Promise<unknown> {
  if (hook instanceof Function) {
    return await Reflect.apply(hook, context, args)
  }
  if (hook instanceof Object && "handler" in hook && hook.handler instanceof Function) {
    return await Reflect.apply(hook.handler, context, args)
  }
  throw new TypeError("Expected a callable Vite hook")
}

async function runBrowserProviderOutput(plugin: ReturnType<typeof hubBrowser>, config: BrowserBuildConfig): Promise<void> {
  await runHook(plugin.configResolved, config)
  await runHook(plugin.buildStart)
  await runHook(plugin.buildEnd)
  await runHook(plugin.closeBundle)
}

async function tempRoot(prefix: string, base = tmpdir()): Promise<string> {
  const root = await mkdtemp(join(base, prefix))
  onTestFinished(async () => {
    await rm(root, { force: true, recursive: true })
  })
  return root
}

async function writeBrowserFile(root: string, name: string, source: string): Promise<void> {
  await mkdir(join(root, "server", "browsers"), { recursive: true })
  await writeFile(join(root, "server", "browsers", name), source, "utf8")
}

function buildConfig(root: string, nitro: Record<string, unknown> = { preset: "cloudflare-module" }): BrowserBuildConfig {
  return { build: { outDir: "dist" }, command: "build", mode: "production", nitro, root }
}

function serveConfig(root: string) {
  return { build: { outDir: "dist" }, command: "serve", mode: "development", nitro: { preset: "cloudflare-module" }, root }
}

function wranglerOutputFile(root: string): string {
  return join(root, "dist", root.split("/").at(-1)!.toLowerCase(), "wrangler.json")
}

function bundledCode(buildResult: Awaited<ReturnType<typeof build>>): string {
  const results = Array.isArray(buildResult) ? buildResult : [buildResult]
  return results
    .flatMap(result => "output" in result ? result.output : [])
    .flatMap(chunk => chunk.type === "chunk" ? [chunk.code] : [])
    .join("\n")
}

describe("hubBrowser", () => {
  it("inspects the Browser artifact written under a nested Vite root", async () => {
    const root = await tempRoot("vitehub-browser-inspection-root-")
    const appRoot = join(root, "app")
    await mkdir(appRoot)
    await writeFile(join(root, "package.json"), '{"type":"module"}')
    const plugin = hubBrowser({ binding: "BROWSER" })
    await runBrowserProviderOutput(plugin, buildConfig(appRoot))
    const [entry] = await collectViteHubProviderOutputEntries([plugin])
    expect(entry?.path).toBe(join(appRoot, "dist/app/wrangler.json"))
    await expect(readFile(entry!.path, "utf8")).resolves.toContain("BROWSER")
  })

  it.each([
    ["cloudflare-module", true],
    ["vercel", true],
    ["node-server", false],
  ])("warns on a %s build when a Browser Definition sets extensions it cannot load", async (preset, warns) => {
    const root = await tempRoot("vitehub-browser-extensions-")
    await writeFile(join(root, "package.json"), '{"type":"module"}')
    await writeBrowserFile(
      root,
      "capture.ts",
      "const extensions = { paths: ['./extensions/consent'], required: false }; const task = { run: async () => undefined }; export default defineBrowser({ extensions, ...task })\n",
    )
    await writeBrowserFile(root, "title.ts", "export default defineBrowser({ run: async () => ({ extensions: [] }) })\n")
    const warn = vi.fn()
    const plugin = hubBrowser({})
    const config = { ...buildConfig(root, { preset }), logger: { warn } }
    await runHook(plugin.config, config, { command: "build" })
    await runBrowserProviderOutput(plugin, config)

    expect(warn).toHaveBeenCalledTimes(warns ? 1 : 0)
    if (warns) expect(warn.mock.calls[0]![0]).toContain('Browser Definition "capture" (server/browsers/capture.ts) sets `extensions`')
  })

  it.each([
    ["cloudflare-module", "'public'", true],
    ["cloudflare-module", "{ access: 'public' }", true],
    ["cloudflare-module", "{ access: 'public', enforce: 'connections' }", true],
    ["vercel", "'public'", true],
    ["vercel", "{ access: 'public', enforce: 'connections' }", true],
    ["node-server", "'public'", false],
  ])("fails a %s build when a Browser Definition with network %s needs per-connection checks that the driver lacks", async (preset, network, fails) => {
    const root = await tempRoot("vitehub-browser-enforce-")
    await writeFile(join(root, "package.json"), '{"type":"module"}')
    await writeBrowserFile(root, "scan.ts", `export default defineBrowser({ network: ${network}, run: async () => undefined })\n`)
    await writeBrowserFile(root, "title.ts", "export default defineBrowser({ network: { access: 'public', enforce: 'requests' }, run: async () => undefined })\n")
    const plugin = hubBrowser({})
    const config = { ...buildConfig(root, { preset }), logger: { warn: vi.fn() } }
    await runHook(plugin.config, config, { command: "build" })
    const build = runBrowserProviderOutput(plugin, config)
    if (fails) await expect(build).rejects.toMatchObject({ code: "BROWSER_NETWORK_ENFORCE_UNAVAILABLE", message: expect.stringContaining('Browser Definition "scan" (server/browsers/scan.ts)') })
    else await expect(build).resolves.toBeUndefined()
  })

  it.each([
    ["a later spread can replace the policy", "export default defineBrowser({ network: { access: 'public', enforce: 'connections' }, ...overrides, run: async () => undefined })\n"],
    ["a strict helper is not the exported definition", "const strict = defineBrowser({ network: 'public', run: async () => undefined })\nexport default defineBrowser({ network: { access: 'public', enforce: 'requests' }, run: async () => undefined })\n"],
    ["the policy is a variable", "const network = 'public'\nexport default defineBrowser({ network, run: async () => undefined })\n"],
  ])("leaves the check to run time when %s", async (_case, source) => {
    const root = await tempRoot("vitehub-browser-enforce-")
    await writeFile(join(root, "package.json"), '{"type":"module"}')
    await writeBrowserFile(root, "scan.ts", source)
    const plugin = hubBrowser({})
    const config = { ...buildConfig(root), logger: { warn: vi.fn() } }
    await runHook(plugin.config, config, { command: "build" })
    await expect(runBrowserProviderOutput(plugin, config)).resolves.toBeUndefined()
  })

  it("serializes shared Provider Output finalization", () => {
    expect(hubBrowser().closeBundle).toMatchObject({ order: "post", sequential: true })
  })

  it("refuses the removed engine option", () => {
    // @ts-expect-error
    expect(() => hubBrowser({ engine: "chromium" })).toThrow(expect.objectContaining({ code: "BROWSER_B0002", fix: expect.stringContaining("require") }))
  })

  it("composes the Cloudflare binding into Nitro config", async () => {
    const config: Record<string, unknown> = {
      nitro: {
        cloudflare: { wrangler: { compatibility_flags: ["existing"] } },
        preset: "cloudflare-module",
        rollupConfig: { external: ["existing-module"] },
      },
    }
    const plugin = hubBrowser({ binding: "MY_BROWSER", remote: true })

    await runHook(plugin.config, config)

    expect(config).toHaveProperty("nitro.cloudflare.wrangler.browser", { binding: "MY_BROWSER", remote: true })
    expect(config).toHaveProperty("nitro.cloudflare.nodeCompat", true)
    expect(config).toHaveProperty("nitro.cloudflare.wrangler.compatibility_flags", ["existing"])
    expect(config).toHaveProperty("nitro.rollupConfig.external", ["existing-module", "cloudflare:workers"])
  })

  it("honors top-level Browser config", async () => {
    const config: Record<string, unknown> = {
      nitro: { preset: "cloudflare-module" },
    }
    const plugin = hubBrowser({ binding: "TOP_LEVEL_BROWSER" })

    await runHook(plugin.config, config)

    expect(config).toHaveProperty("nitro.cloudflare.wrangler.browser", { binding: "TOP_LEVEL_BROWSER" })
    expect(plugin.api.getConfig()).toEqual({ binding: "TOP_LEVEL_BROWSER", remote: false })
  })

  it("selects Browser Run on Cloudflare, a remote CDP browser on serverless hosts, and local Chromium elsewhere", () => {
    expect(selectBrowserDriver("cloudflare", true, false)).toBe("cloudflare")
    expect(selectBrowserDriver("cloudflare", false, false)).toBe("local")
    expect(selectBrowserDriver("cloudflare", false, true)).toBe("cloudflare")
    expect(selectBrowserDriver("aws-lambda", true, false)).toBe("cdp")
    expect(selectBrowserDriver("vercel", true, false)).toBe("cdp")
    expect(selectBrowserDriver("vercel", false, false)).toBe("local")
    expect(selectBrowserDriver("node", true, false)).toBe("local")
    expect(selectBrowserDriver(undefined, true, false)).toBe("local")
  })

  it.each(["config file", "plugin options"])("uses the Nitro preset from %s", async (source) => {
    const root = await tempRoot(".browser-host-", import.meta.dirname)
    await writeFile(join(root, "server.ts"), "export default () => new Response('ok')\n")
    if (source === "config file") await writeFile(join(root, "nitro.config.ts"), "export default { preset: 'vercel' }\n")
    const plugin = hubBrowser()
    await resolveConfig({ configFile: false, root, plugins: [nitro({ preset: source === "plugin options" ? "vercel" : undefined }), plugin] }, "build")
    expect(plugin.api.getDriver()).toBe("cdp")
  })

  it("rejects local Chromium in Nitro Miniflare dev before serving requests", async () => {
    const root = await tempRoot(".browser-host-", import.meta.dirname)
    await writeFile(join(root, "server.ts"), "export default () => new Response('ok')\n")
    await expect(createServer({ configFile: false, root, plugins: [nitro({ preset: "cloudflare-module" }), hubBrowser()] }))
      .rejects.toMatchObject({ code: "BROWSER_MINIFLARE_REQUIRES_REMOTE", fix: expect.stringContaining("node-worker") })
  })

  it.each([
    { driver: "local", hostDriver: true, nitro: { preset: "node-server" }, wrangler: false },
    { driver: "cdp", hostDriver: true, nitro: { preset: "vercel" }, wrangler: false },
    { driver: "cloudflare", hostDriver: false, nitro: { preset: "cloudflare-module" }, wrangler: true },
  ])("generates the $driver runtime for a $nitro.preset build", async ({ driver, hostDriver, nitro, wrangler }) => {
    const plugin = hubBrowser()
    const config: Record<string, unknown> = { nitro: { ...nitro }, root: tmpdir() }
    await runHook(plugin.config, config, { command: "build", mode: "production" })

    const runtime = String(await runHook(plugin.load, await runHook(plugin.resolveId, "#vitehub/browser/runtime")))
    expect(plugin.api.getDriver()).toBe(driver)
    expect(runtime).toContain(`"driver": "${driver}"`)
    expect(runtime.includes("hostBrowserDriver")).toBe(hostDriver)
    const nitroConfig = config.nitro as { cloudflare?: { wrangler?: { browser?: unknown } } }
    expect(nitroConfig.cloudflare?.wrangler?.browser).toEqual(wrangler ? { binding: "BROWSER" } : undefined)
  })

  it.each([
    { installed: false, root: parse(import.meta.dirname).root },
    { installed: true, root: import.meta.dirname },
  ])("imports @cloudflare/playwright in the Cloudflare runtime only when it is installed: $installed", async ({ installed, root }) => {
    const plugin = hubBrowser()
    await runHook(plugin.config, { nitro: { preset: "cloudflare-module" }, root }, { command: "build", mode: "production" })
    const runtime = String(await runHook(plugin.load, await runHook(plugin.resolveId, "#vitehub/browser/runtime")))
    expect(runtime.includes(`import("@cloudflare/playwright")`)).toBe(installed)
  })

  it("filters resolveId and load to the Browser virtual modules", () => {
    const plugin = hubBrowser()
    const resolveFilter = (plugin.resolveId as { filter: { id: RegExp } }).filter.id
    const loadFilter = (plugin.load as { filter: { id: RegExp } }).filter.id
    const ids = ["#vitehub/browser/registry", "#vitehub/browser/runtime", "#vitehub/browser/availability"]

    expect([...ids, "#vitehub/browser/other", "@vite-hub/browser"].map(id => resolveFilter.test(id))).toEqual([true, true, true, false, false])
    expect([...ids.map(id => `\0${id}`), ids[0]].map(id => loadFilter.test(id))).toEqual([true, true, true, false])
  })

  it("generates the provider runtime and discovered Browser Definition registry", async () => {
    const root = await tempRoot("vitehub-browser-registry-")
    await writeBrowserFile(root, "code-image.ts", "export default defineBrowser({ run: async () => new Uint8Array() })\n")
    const plugin = hubBrowser({ binding: "CODE_BROWSER" })
    const config = serveConfig(root)

    await runHook(plugin.config, config)
    await runHook(plugin.configResolved, config)

    const registryId = await runHook(plugin.resolveId, "#vitehub/browser/registry")
    const runtimeId = await runHook(plugin.resolveId, "#vitehub/browser/runtime")
    const registry = await runHook(plugin.load, registryId)
    const runtime = await runHook(plugin.load, runtimeId)
    const types = await readFile(join(root, ".vitehub", "types", "browser.d.ts"), "utf8")

    expect(registry).toContain('["code-image"]: async () => import(')
    expect(registry).toContain("server/browsers/code-image.ts")
    expect(runtime).toContain('"binding": "CODE_BROWSER"')
    expect(runtime).not.toContain('"engine"')
    expect(runtime).toContain("export const loadCloudflarePlaywright = undefined")
    expect(types).toContain("interface ViteHubBrowserDefinitionModules")
    expect(types).toContain('"code-image": typeof import(')
    expect(types).toContain('typeof import("../../server/browsers/code-image.ts")')
    expect(types).not.toContain(root)

    const jsxDefinition = join(root, "server", "browsers", "jsx-browser.jsx")
    await writeFile(jsxDefinition, "export default defineBrowser({ run: async () => undefined })\n", "utf8")
    await runHook(plugin.handleHotUpdate, {
      file: jsxDefinition,
      server: {
        config: { root },
        moduleGraph: {
          getModuleById: () => undefined,
          invalidateModule: () => {},
        },
      },
    })
    await expect(readFile(join(root, ".vitehub", "types", "browser.d.ts"), "utf8")).resolves.toContain(
      "server/browsers/jsx-browser.jsx",
    )
  })

  it("generates whether the build enables Browser", async () => {
    const load = async (options?: false) => {
      const plugin = hubBrowser(options)
      ;(plugin.config as unknown as (config: Record<string, unknown>) => void)({ nitro: { preset: "cloudflare-module" }, root: tmpdir() })
      const id = await runHook(plugin.resolveId, "#vitehub/browser/availability")
      return await runHook(plugin.load, id)
    }

    expect(await load()).toBe('export default {"available":true}\n')
    expect(await load(false)).toContain('"available":false')
  })

  it("tells the runtime which host the build targets, so it can pick a Browser provider", async () => {
    const load = async (preset: string, command: "build" | "serve") => {
      const plugin = hubBrowser()
      await runHook(plugin.config, { nitro: { preset }, root: tmpdir() }, { command })
      const id = await runHook(plugin.resolveId, "#vitehub/browser/runtime")
      return await runHook(plugin.load, id)
    }

    const vercel = await load("vercel", "build")
    expect(vercel).toContain('"host": "vercel"')
    expect(vercel).not.toContain("cloudflare:workers")
    const worker = await load("cloudflare-module", "build")
    expect(worker).toContain('"host": "cloudflare"')
    expect(worker).toContain('import { env } from "cloudflare:workers"')
    expect(await load("cloudflare-module", "serve")).not.toContain("cloudflare:workers")
  })

  it("executes a generated registry with an own __proto__ Browser Definition", async () => {
    const root = await tempRoot("vitehub-browser-prototype-registry-")
    await writeBrowserFile(root, "__proto__.mjs", 'export default { run: async () => "prototype-browser" }\n')
    const plugin = hubBrowser()
    const config = serveConfig(root)
    await runHook(plugin.config, config)
    await runHook(plugin.configResolved, config)
    const registryId = await runHook(plugin.resolveId, "#vitehub/browser/registry")
    const registry = await runHook(plugin.load, registryId)
    const registryFile = join(root, "registry.mjs")
    await writeFile(registryFile, String(registry), "utf8")

    const { stdout } = await execFileAsync(process.execPath, [
      "--input-type=module",
      "--eval",
      [
        `import registry from ${JSON.stringify(pathToFileURL(registryFile).href)}`,
        'const definition = await registry["__proto__"]()',
        'console.log(JSON.stringify({ own: Object.hasOwn(registry, "__proto__"), prototype: Object.getPrototypeOf(registry) === Object.prototype, result: await definition.default.run() }))',
      ].join("\n"),
    ])

    expect(JSON.parse(stdout)).toEqual({
      own: true,
      prototype: true,
      result: "prototype-browser",
    })
  })

  it("discovers Browser Definitions from the project root when Vite runs from app", async () => {
    const root = await tempRoot("vitehub-browser-app-root-")
    const appRoot = join(root, "app")
    await mkdir(appRoot)
    await writeBrowserFile(root, "parent-definition.ts", "export default defineBrowser({ run: async () => undefined })\n")
    const plugin = hubBrowser({})
    const config = serveConfig(appRoot)

    await runHook(plugin.config, config)
    await runHook(plugin.configResolved, config)

    await expect(readFile(join(root, ".vitehub", "types", "browser.d.ts"), "utf8")).resolves.toContain(
      "server/browsers/parent-definition.ts",
    )
  })

  it("generates an empty Browser registry when disabled", async () => {
    const root = await tempRoot("vitehub-browser-disabled-")
    await writeBrowserFile(root, "disabled-definition.ts", "export default defineBrowser({ run: async () => undefined })\n")
    const plugin = hubBrowser(false)
    const config = serveConfig(root)

    await runHook(plugin.config, config)
    await runHook(plugin.configResolved, config)

    const types = await readFile(join(root, ".vitehub", "types", "browser.d.ts"), "utf8")
    expect(types).not.toContain("disabled-definition")
  })

  it("compiles generated useBrowser names, inputs, and results", async () => {
    const root = await tempRoot("vitehub-browser-types-")
    await writeBrowserFile(
      root,
      "code-image.ts",
      [
        `import { defineBrowser } from "@vite-hub/browser"`,
        `export default defineBrowser({ run: async (input: { code: string }) => ({ length: input.code.length }) })`,
        "",
      ].join("\n"),
    )
    const plugin = hubBrowser({})
    const config = serveConfig(root)

    await runHook(plugin.config, config)
    await runHook(plugin.configResolved, config)
    await writeFile(
      join(root, "consumer.ts"),
      [
        `import { useBrowser } from "@vite-hub/browser"`,
        `export async function measure(): Promise<number> {`,
        `  const [error, image] = await useBrowser("code-image").run({ code: "const ok = true" })`,
        `  if (error) throw error`,
        `  return image.length`,
        `}`,
        `// @ts-expect-error unknown Browser Definition`,
        `useBrowser("missing")`,
        `// @ts-expect-error incorrect input`,
        `useBrowser("code-image").run({ url: "https://example.com" })`,
        "",
      ].join("\n"),
      "utf8",
    )
    await writeFile(
      join(root, "tsconfig.json"),
      JSON.stringify({
        compilerOptions: {
          module: "ESNext",
          moduleResolution: "Bundler",
          noEmit: true,
          paths: {
            "@vite-hub/browser": [resolve(import.meta.dirname, "../dist/index.d.ts")],
          },
          skipLibCheck: true,
          strict: true,
          target: "ESNext",
        },
        files: [
          ".vitehub/types/browser.d.ts",
          "consumer.ts",
          "server/browsers/code-image.ts",
        ],
      }, null, 2),
      "utf8",
    )

    try {
      await execFileAsync(process.execPath, [tsc, "-p", root], { cwd: root })
    }
    catch (error) {
      const output = error as Error & { stderr?: string, stdout?: string }
      throw new Error([output.message, output.stdout, output.stderr].filter(Boolean).join("\n"), { cause: error })
    }
  })

  it("bundles discovered Browser Definitions without provider imports in application code", async () => {
    const root = await tempRoot("vitehub-browser-build-")
    await writeFile(join(root, "package.json"), JSON.stringify({ private: true, type: "module" }), "utf8")
    await writeBrowserFile(
      root,
      "code-image.ts",
      [
        `import { defineBrowser } from "@vite-hub/browser"`,
        `export default defineBrowser({`,
        `  run: async (_input, { browser }) => {`,
        `    const [error, session] = await browser.open()`,
        `    if (error) throw error`,
        `    const { page } = session`,
        `    await page.goto(_input.url)`,
        `    return await page.locator("title").count()`,
        `  },`,
        `})`,
        "",
      ].join("\n"),
    )
    await writeFile(
      join(root, "server.ts"),
      [
        `import { useBrowser } from "@vite-hub/browser"`,
        `export async function render() { return await useBrowser("code-image").run() }`,
        "",
      ].join("\n"),
      "utf8",
    )

    const buildResult = await build({
      build: {
        outDir: "dist",
        rolldownOptions: {
          external: [
            "@vite-hub/runtime",
            "cloudflare:workers",
          ],
        },
        ssr: "server.ts",
      },
      logLevel: "silent",
      plugins: [hubBrowser({ binding: "CODE_BROWSER" })],
      resolve: {
        alias: {
          "@vite-hub/browser": join(import.meta.dirname, "../dist/index.js"),
        },
      },
      root,
    })

    const output = bundledCode(buildResult)
    expect(output).toContain("code-image")
    expect(output).toContain("CODE_BROWSER")
    expect(output).toContain("Target.getTargets")
    expect(output).not.toContain("@vite-hub/browser/drivers/cloudflare")
    expect(output).not.toContain("playwright-core")
  })

  it("bundles Browser Run actions without Playwright", async () => {
    vi.stubEnv("NITRO_PRESET", "cloudflare-module")
    onTestFinished(() => { vi.unstubAllEnvs() })
    const root = await tempRoot("vitehub-browser-action-build-")
    await writeFile(join(root, "package.json"), JSON.stringify({ private: true, type: "module" }), "utf8")
    await writeFile(
      join(root, "server.ts"),
      [
        `import { useBrowser } from "@vite-hub/browser"`,
        `export async function render() { return await useBrowser().content("https://example.com") }`,
        "",
      ].join("\n"),
      "utf8",
    )

    const buildResult = await build({
      build: {
        outDir: "dist",
        rolldownOptions: {
          external: ["cloudflare:workers"],
        },
        ssr: "server.ts",
      },
      logLevel: "silent",
      plugins: [hubBrowser({ binding: "CODE_BROWSER" })],
      resolve: {
        alias: [{ find: /^@vite-hub\/browser$/, replacement: join(import.meta.dirname, "../dist/index.js") }],
      },
      root,
    })

    const output = bundledCode(buildResult)
    expect(output).toContain("quickAction")
    expect(output).toContain("CODE_BROWSER")
    expect(output).not.toMatch(/from\s*["']@cloudflare\/playwright["']/)
    expect(output).not.toContain("playwright-core")
  })

  it("writes and cleans owned standalone Provider Output", async () => {
    const root = await tempRoot("vitehub-browser-vite-")
    const outputFile = wranglerOutputFile(root)
    await mkdir(dirname(outputFile), { recursive: true })
    await writeFile(outputFile, JSON.stringify({
      compatibility_flags: ["custom"],
      queues: { producers: [{ binding: "JOBS", queue: "jobs" }] },
    }))
    const plugin = hubBrowser({ binding: "BROWSER", remote: true })
    await runBrowserProviderOutput(plugin, buildConfig(root))

    const enabledOutput = {
      compatibility_date: "2026-04-20",
      queues: { producers: [{ binding: "JOBS", queue: "jobs" }] },
      browser: { binding: "BROWSER", remote: true },
      compatibility_flags: ["custom", "nodejs_compat"],
    }
    await expect(readFile(outputFile, "utf8")).resolves.toBe(`${JSON.stringify(enabledOutput, null, 2)}\n`)

    const disabledPlugin = hubBrowser(false)
    await runBrowserProviderOutput(disabledPlugin, buildConfig(root))
    const disabledOutput = {
      compatibility_date: "2026-04-20",
      queues: { producers: [{ binding: "JOBS", queue: "jobs" }] },
      compatibility_flags: ["custom", "nodejs_compat"],
    }
    await expect(readFile(outputFile, "utf8")).resolves.toBe(`${JSON.stringify(disabledOutput, null, 2)}\n`)
  })

  it("preserves an existing standalone compatibility date", async () => {
    const root = await tempRoot("vitehub-browser-date-")
    const outputFile = wranglerOutputFile(root)
    await mkdir(dirname(outputFile), { recursive: true })
    await writeFile(outputFile, JSON.stringify({ compatibility_date: "2026-08-01" }))
    const plugin = hubBrowser()
    await runBrowserProviderOutput(plugin, buildConfig(root))

    await expect(readFile(outputFile, "utf8").then(JSON.parse)).resolves.toMatchObject({
      compatibility_date: "2026-08-01",
    })
  })

  it("replaces Browser output after an interrupted build without closeBundle", async () => {
    const root = await tempRoot("vitehub-browser-repeat-")
    const config = buildConfig(root)
    const first = hubBrowser({ binding: "STALE_BROWSER" })
    const second = hubBrowser({ binding: "CURRENT_BROWSER", remote: true })
    await runHook(first.configResolved, config)
    await runHook(first.buildStart)
    await runHook(first.buildEnd)

    await runHook(second.configResolved, config)
    await runHook(second.buildStart)
    await runHook(second.buildEnd)
    await runHook(second.closeBundle)

    const outputFile = wranglerOutputFile(root)
    await expect(readFile(outputFile, "utf8").then(JSON.parse)).resolves.toMatchObject({
      browser: { binding: "CURRENT_BROWSER", remote: true },
    })
  })

  it("keeps a peer environment's output when another environment fails", async () => {
    const root = await tempRoot("vitehub-browser-environments-")
    const config = buildConfig(root)
    const plugin = hubBrowser({ binding: "PEER_BROWSER" })
    const failed = { environment: {} }
    const peer = { environment: {} }
    await runHook(plugin.configResolved, config)
    await runHookWithContext(plugin.buildStart, failed)
    await runHookWithContext(plugin.buildStart, peer)
    await runHookWithContext(plugin.buildEnd, peer)
    await runHookWithContext(plugin.buildEnd, failed, new Error("failed environment"))
    await runHookWithContext(plugin.closeBundle, peer)

    const outputFile = wranglerOutputFile(root)
    await expect(readFile(outputFile, "utf8").then(JSON.parse)).resolves.toMatchObject({
      browser: { binding: "PEER_BROWSER" },
    })
  })

  it("validates Browser options", () => {
    expect(() => hubBrowser({ binding: "bad-binding" })).toThrow("valid Cloudflare binding name")
  })
})
