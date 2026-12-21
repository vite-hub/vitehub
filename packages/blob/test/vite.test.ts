import { execFile } from "node:child_process"
import { existsSync } from "node:fs"
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"
import { fileURLToPath, pathToFileURL } from "node:url"
import { promisify } from "node:util"

import { build as bundle } from "esbuild"
import ts from "typescript"
import { installStandardContext } from "@vite-hub/runtime/internal/h3"
import { H3, setResponseHeader } from "h3"
import { afterAll, describe, expect, it, onTestFinished, vi } from "vitest"
import { resolveConfig as resolveViteConfig } from "vite"
import { createProviderDeploymentOutputGenerationState, getProviderRuntimeModule, getVercelRuntimePackages, useProviderOutputCatalog } from "@vite-hub/internal/build/deployment-output"
import type { UserConfig } from "vite"
import { VITEHUB_DEPLOYMENT_HOST, VITEHUB_FEATURES, VITEHUB_NITRO_CONFIG_CONTEXT, VITEHUB_PREPARE, VITEHUB_SERVER_DIRS } from "@vite-hub/internal/build/vite"

import { BLOB_VIRTUAL_CONFIG_ID, hubBlob } from "../src/vite.ts"

const temporaryDirectories: string[] = []

afterAll(async () => {
  await Promise.all(temporaryDirectories.splice(0).map(directory => rm(directory, { force: true, recursive: true })))
})

async function temporaryDirectory(prefix: string, parent = tmpdir()) {
  const directory = await mkdtemp(join(parent, prefix))
  temporaryDirectories.push(directory)
  return directory
}

const execFileAsync = promisify(execFile)
const workspaceRoot = resolve(import.meta.dirname, "../../..")
async function serveRouteRequest(artifactFile: string, routeBase = "", priorCacheControl?: string, baseURL = "", requestBase = routeBase) {
  routeBase = routeBase.replace(/\/+$/, "").replace(/\[([^\]]+)\]/g, ":$1")
  requestBase = requestBase.replace(/\/+$/, "")
  const artifact = await import(pathToFileURL(artifactFile).href) as {
    default: { fetch: (request: Request) => Promise<Response> }
  }
  const app = new H3({ onRequest: event => installStandardContext(event) })
  app.use((event) => {
    if (priorCacheControl) setResponseHeader(event, "Cache-Control", priorCacheControl)
    event.res.headers.append("set-cookie", "a=1; Path=/")
    event.res.headers.append("set-cookie", "b=2; Path=/")
    event.res.headers.set("x-middleware", "yes")
  })
  app.all(`${baseURL}${routeBase}/**`, artifact.default)
  return (pathname: string, headers: Record<string, string> = {}, method = "GET") => app.fetch(new Request(`http://localhost${baseURL}${requestBase}/${pathname}`, { headers, method }))
}

function driverImports(source: string) {
  return source.match(/from\s+["'][^"']+\/drivers\/[^"']+["']/g) || []
}

function runConfig(plugin: ReturnType<typeof hubBlob>, userConfig: Record<string, unknown>, command: "build" | "serve" = "build") {
  const hook = typeof plugin.config === "function" ? plugin.config : plugin.config?.handler
  return Reflect.apply(hook as (...args: unknown[]) => unknown, undefined, [userConfig, { command }])
}

async function runConfigResolved(plugin: ReturnType<typeof hubBlob>, config: Record<string, unknown>) {
  await Reflect.apply(plugin.configResolved as (...args: unknown[]) => unknown, undefined, [config])
}

function stubEnvs(values: Record<string, string | undefined>) {
  for (const [key, value] of Object.entries(values)) vi.stubEnv(key, value)
  onTestFinished(() => {
    vi.unstubAllEnvs()
  })
}

function readGenerated(root: string, ...segments: string[]) {
  return readFile(join(root, ".vitehub", ...segments), "utf8")
}

function bundleNode(options: Parameters<typeof bundle>[0]) {
  return bundle({
    bundle: true,
    format: "esm",
    logLevel: "silent",
    platform: "node",
    target: "node24",
    ...options,
  })
}

function expectOnlyNodeExternals(result: Awaited<ReturnType<typeof bundle>>) {
  const externalImports = Object.values(result.metafile!.outputs)
    .flatMap(output => output.imports)
    .filter(imported => imported.external)
    .map(imported => imported.path)
  expect(externalImports.every(path => path.startsWith("node:"))).toBe(true)
}

function blobRouteStubPlugin(name: string, contents: string) {
  return {
    name,
    setup(build: Parameters<NonNullable<Parameters<typeof bundle>[0]["plugins"]>[number]["setup"]>[0]) {
      build.onResolve({ filter: /^virtual:blob-test\/media$/ }, () => ({ path: join(workspaceRoot, "packages/blob/src/media/variant.ts") }))
      build.onResolve({ filter: /^virtual:blob-test$/ }, () => ({ namespace: name, path: "blob" }))
      build.onLoad({ filter: /.*/, namespace: name }, () => ({ contents, loader: "js" as const, resolveDir: workspaceRoot }))
    },
  }
}

describe("hubBlob", () => {
  it("imports without the optional Vite peer", async () => {
    const script = [
      'import { registerHooks } from "node:module"',
      'registerHooks({ resolve(specifier, context, nextResolve) {',
      '  if (specifier === "vite" || specifier.startsWith("vite/")) {',
      '    throw Object.assign(new Error("Cannot find package vite"), { code: "ERR_MODULE_NOT_FOUND" })',
      '  }',
      '  return nextResolve(specifier, context)',
      '} })',
      'const { hubBlob } = await import("@vite-hub/blob/vite")',
      'console.log(typeof hubBlob)',
    ].join("\n")
    const { stdout } = await execFileAsync(process.execPath, ["--input-type=module", "--eval", script], {
      cwd: resolve(import.meta.dirname, ".."),
    })
    expect(stdout.trim()).toBe("function")
  })

  it.each([undefined, { access: "public" } as const, { authorize: true } as const])("only restarts authorized Blob serving for Auth discovery changes (%j)", async (serve) => {
    const root = await temporaryDirectory("vitehub-blob-auth-watcher-")
    const plugin = hubBlob({ driver: "fs", serve })
    await runConfigResolved(plugin, {
      build: { outDir: "dist" },
      plugins: [{ name: "@vite-hub/auth/vite", api: { getConfig: () => ({ definitionPath: join(root, "server.auth.ts") }) } }],
      root,
    })
    const listeners = new Map<string, (file: string) => void>()
    const restart = vi.fn()
    const add = vi.fn()
    await (plugin.configureServer as (server: unknown) => void)({
      config: {},
      middlewares: { use: vi.fn() },
      restart,
      watcher: { add, on: (event: string, listener: (file: string) => void) => listeners.set(event, listener) },
    })
    expect(listeners.has("change")).toBe(false)
    for (const event of ["add", "unlink"]) {
      listeners.get(event)?.(join(root, "server.auth.ts"))
      listeners.get(event)?.(join(root, "server", "auth.ts"))
      listeners.get(event)?.(join(root, "server", "other.ts"))
    }
    expect(restart).toHaveBeenCalledTimes(serve?.authorize ? 4 : 0)
    expect(add).toHaveBeenCalledTimes(serve?.authorize ? 1 : 0)
  })

  it("uses the bundled driver in the Nitro Vercel shared runtime", async () => {
    const root = await temporaryDirectory("vitehub-blob-nitro-vercel-runtime-")
    const plugin = hubBlob({ access: "private", driver: "vercel" })
    await runConfigResolved(plugin, { build: { outDir: "dist" }, nitro: { preset: "vercel" }, plugins: [{ name: "nitro:main" }], root })

    const runtime = await readGenerated(root, "nitro", "blob", "runtime.mjs")
    expect(runtime).toContain("/drivers/vercel-bundled")
    expect(runtime).not.toContain('/drivers/vercel"')
  })

  it.each([
    ["cloudflare_module", "cloudflare", { binding: "BLOB", bucketName: "assets", driver: "cloudflare" }],
    ["vercel", "vercel", { access: "private", driver: "vercel" }],
  ] as const)("gives sibling %s host functions the Nitro Blob runtime module", async (preset, provider, store) => {
    const root = await temporaryDirectory("vitehub-blob-sibling-runtime-")
    const plugin = hubBlob(store)
    const resolvedConfig = { build: { outDir: "dist" }, command: "build", nitro: { preset }, plugins: [{ name: "nitro:main" }], root }
    await runConfigResolved(plugin, resolvedConfig)
    const context = { environment: {} }
    const sibling = createProviderDeploymentOutputGenerationState()
    const catalog = useProviderOutputCatalog(resolvedConfig)
    sibling.capture(context, catalog)
    Reflect.apply(plugin.buildStart as () => void, context, [])

    const generation = sibling.get(context)
    expect(getProviderRuntimeModule(catalog, "blob", provider, generation)).toBe(join(root, ".vitehub", "nitro", "blob", "runtime.mjs"))
    expect(getVercelRuntimePackages(catalog, "blob", generation).map(runtimePackage => runtimePackage.name))
      .toEqual(provider === "vercel" ? ["@vite-hub/blob"] : [])
  })

  it("gives sibling host functions no Blob runtime for local fs stores", async () => {
    const root = await temporaryDirectory("vitehub-blob-sibling-fs-")
    const plugin = hubBlob({ driver: "fs" })
    const resolvedConfig = { build: { outDir: "dist" }, command: "build", nitro: { preset: "vercel" }, plugins: [{ name: "nitro:main" }], root }
    await runConfigResolved(plugin, resolvedConfig)
    Reflect.apply(plugin.buildStart as () => void, { environment: {} }, [])

    expect(getProviderRuntimeModule(useProviderOutputCatalog(resolvedConfig), "blob", "vercel")).toBeUndefined()
  })

  it("uses the bundled driver when Vercel is detected from the environment", async () => {
    const root = await temporaryDirectory("vitehub-blob-nitro-vercel-env-runtime-")
    stubEnvs({ VERCEL: "1" })
    const plugin = hubBlob({ access: "private", driver: "vercel" })
    await runConfigResolved(plugin, { build: { outDir: "dist" }, plugins: [{ name: "nitro:main" }], root })

    expect(await readGenerated(root, "nitro", "blob", "runtime.mjs")).toContain("/drivers/vercel-bundled")
  })

  it("resolves Blob config from the Vite layer", () => {
    const plugin = hubBlob({ driver: "fs", base: ".cache/blob" })

    expect(plugin.api.getConfig()).toEqual({
      blob: {
        store: {
          base: ".cache/blob",
          driver: "fs",
        },
      },
    })
  })

  it("lets top-level config override inline plugin options", async () => {
    const plugin = hubBlob({ driver: "fs", base: ".inline/blob" })

    await runConfigResolved(plugin, {
      [VITEHUB_FEATURES]: { blob: { base: ".top-level/blob", driver: "fs" } },
      build: { outDir: "dist" },
      root: process.cwd(),
    })

    expect(plugin.api.getConfig()).toEqual({
      blob: { store: { base: ".top-level/blob", driver: "fs" } },
    })
  })

  it("exposes resolved config through a stable ViteHub import path", async () => {
    const plugin = hubBlob({ driver: "fs", base: ".virtual/blob" })
    const resolveId = plugin.resolveId as { filter: { id: RegExp }, handler: (id: string) => string | undefined }
    const load = plugin.load as { filter: { id: RegExp }, handler: (id: string) => string | undefined }
    const resolvedId = resolveId.handler(BLOB_VIRTUAL_CONFIG_ID)
    const code = load.handler(resolvedId!)

    expect([BLOB_VIRTUAL_CONFIG_ID, "#vitehub/blob/config.ts", "@vite-hub/blob"].map(id => resolveId.filter.id.test(id))).toEqual([true, false, false])
    expect([resolvedId!, BLOB_VIRTUAL_CONFIG_ID].map(id => load.filter.id.test(id))).toEqual([true, false])

    expect(code).toContain("export const blob =")
    expect(code).toContain(".virtual/blob")
  })

  it("registers Nitro runtime setup without Blob serving", async () => {
    const root = await temporaryDirectory("vitehub-blob-nitro-runtime-")
    const plugin = hubBlob({ driver: "fs", base: ".runtime/blob" })
    const userConfig = { nitro: { plugins: ["server/plugin.ts"] } }

    expect(await runConfig(plugin, userConfig)).toBeUndefined()
    expect(userConfig).toMatchObject({ nitro: { plugins: ["server/plugin.ts", ".vitehub/nitro/blob/plugin.ts"] } })
    const existingPluginConfig = { nitro: { plugins: [".vitehub/nitro/blob/plugin.ts"] } }
    expect(await runConfig(plugin, existingPluginConfig)).toBeUndefined()
    expect(existingPluginConfig).toMatchObject({ nitro: { plugins: [".vitehub/nitro/blob/plugin.ts"] } })
    await runConfigResolved(plugin, { build: { outDir: "dist" }, root })

    const nitroPlugin = await readGenerated(root, "nitro", "blob", "plugin.ts")
    const nitroRuntime = await readGenerated(root, "nitro", "blob", "runtime.mjs")
    expect(nitroRuntime).toContain('"base": ".runtime/blob"')
    expect(nitroPlugin).not.toContain("#vitehub/blob/config")
    expect(nitroPlugin).toContain("setBlobRuntimeConfig(blobConfig)")
    expect(driverImports(nitroRuntime)).toHaveLength(1)
    expect(driverImports(nitroRuntime)[0]).toContain("/drivers/fs")
  })

  it("resolves generated paths while a framework replays Blob config", () => {
    const root = process.cwd()
    const plugin = hubBlob({ driver: "fs" })
    const userConfig = { [VITEHUB_NITRO_CONFIG_CONTEXT]: true, nitro: {}, root }

    runConfig(plugin, userConfig)

    expect(userConfig.nitro).toMatchObject({
      plugins: [resolve(root, ".vitehub/nitro/blob/plugin.ts")],
    })
  })

  it("resolves generated Nitro registrations from the final Vite root", async () => {
    const root = await temporaryDirectory("vitehub-blob-nitro-root-")
    const staleRoot = await temporaryDirectory("vitehub-blob-nitro-stale-root-")
    await writeFile(join(root, "package.json"), "{}\n")
    const plugin = hubBlob({
      bucketName: "assets",
      driver: "cloudflare",
      serve: { access: "public" },
    })
    const generatedPlugin = ".vitehub/nitro/blob/plugin.ts"
    const generatedMiddleware = ".vitehub/nitro/blob/middleware.ts"
    const generatedServeHandler = ".vitehub/blob/serve-route.ts"
    const resolvedPlugin = resolve(root, generatedPlugin)
    const resolvedMiddleware = resolve(root, generatedMiddleware)
    const resolvedServeHandler = resolve(root, generatedServeHandler)
    const userConfig: {
      nitro: { handlers?: unknown[], plugins?: string[], preset: string }
    } = { nitro: { preset: "cloudflare_module" } }

    runConfig(plugin, userConfig)
    expect(userConfig).toHaveProperty("nitro.plugins", [generatedPlugin])
    expect(userConfig).toHaveProperty("nitro.handlers", [
      { handler: generatedMiddleware, middleware: true, route: "/**" },
      { handler: generatedServeHandler, route: "/_vitehub/blob/**" },
    ])

    const resolvedConfig = {
      build: { outDir: "dist" },
      nitro: {
        ...userConfig.nitro,
        handlers: [
          ...(userConfig.nitro.handlers ?? []),
          { handler: resolve(staleRoot, generatedMiddleware), middleware: true, route: "/**" },
          { handler: resolve(staleRoot, generatedServeHandler), route: "/_vitehub/blob/**" },
          { handler: resolvedMiddleware, middleware: true, route: "/**" },
          { handler: resolvedServeHandler, route: "/_vitehub/blob/**" },
        ],
        plugins: [
          ...(userConfig.nitro.plugins ?? []),
          resolve(staleRoot, generatedPlugin),
          resolvedPlugin,
        ],
      },
      root,
    }

    await runConfigResolved(plugin, resolvedConfig)
    await runConfigResolved(plugin, resolvedConfig)

    expect(root).not.toBe(process.cwd())
    expect(resolvedConfig).toHaveProperty("nitro.plugins", [resolvedPlugin])
    expect(resolvedConfig).toHaveProperty("nitro.handlers", [
      { handler: resolvedMiddleware, middleware: true, route: "/**" },
      { handler: resolvedServeHandler, route: "/_vitehub/blob/**" },
    ])
  })

  it("generates Nitro Blob files from the Nuxt project root", async () => {
    const root = await temporaryDirectory("vitehub-blob-nuxt-root-")
    const appRoot = join(root, "app")
    const generatedPlugin = join(root, ".vitehub", "nitro", "blob", "plugin.ts")
    await mkdir(appRoot)
    await writeFile(join(root, "package.json"), JSON.stringify({ name: "blob-nuxt-app" }))
    const plugin = hubBlob({ driver: "fs" })
    const resolvedConfig = { build: { outDir: "dist" }, nitro: {}, root: appRoot }

    await runConfigResolved(plugin, resolvedConfig)

    expect(resolvedConfig).toHaveProperty("nitro.plugins", [generatedPlugin])
    expect(existsSync(generatedPlugin)).toBe(true)
    expect(existsSync(join(appRoot, ".vitehub"))).toBe(false)
  })

  it("runs selected default and named Blob stores from a standalone Node artifact", async () => {
    const root = await temporaryDirectory("vitehub-blob-nitro-node-")
    const artifactRoot = await temporaryDirectory("vitehub-blob-nitro-artifact-")
    const plugin = hubBlob({
      stores: {
        archive: { base: ".data/archive", driver: "fs" },
        default: { base: ".data/default", driver: "fs" },
        remote: { driver: "vercel" },
      },
    })
    await runConfigResolved(plugin, { build: { outDir: "dist" }, root })

    const runtimeSource = await readGenerated(root, "nitro", "blob", "runtime.mjs")
    expect(driverImports(runtimeSource)).toHaveLength(2)
    expect(driverImports(runtimeSource)[0]).toContain("/drivers/fs")
    expect(runtimeSource).not.toContain("/drivers/netlify-blobs")
    expect(runtimeSource).toContain("/drivers/vercel")

    const entryFile = join(root, "entry.mjs")
    const artifactFile = join(artifactRoot, "server.mjs")
    await writeFile(entryFile, [
      "import './.vitehub/nitro/blob/runtime.mjs'",
      `import { blob } from ${JSON.stringify(join(import.meta.dirname, "../dist/index.js"))}`,
      "const [defaultPutError] = await blob.put('default.txt', 'default-store')",
      "if (defaultPutError) throw defaultPutError",
      "const [archivePutError] = await blob.store('archive').put('archive.txt', 'named-store')",
      "if (archivePutError) throw archivePutError",
      "const [defaultGetError, defaultBlob] = await blob.get('default.txt')",
      "if (defaultGetError) throw defaultGetError",
      "const [archiveGetError, archiveBlob] = await blob.store('archive').get('archive.txt')",
      "if (archiveGetError) throw archiveGetError",
      "const defaultValue = await defaultBlob?.text()",
      "const archiveValue = await archiveBlob?.text()",
      "console.log(JSON.stringify({ archiveValue, defaultValue }))",
      "",
    ].join("\n"), "utf8")
    const buildResult = await bundleNode({ entryPoints: [entryFile], metafile: true, outfile: artifactFile })

    expectOnlyNodeExternals(buildResult)
    const { stdout } = await execFileAsync(process.execPath, [artifactFile], { cwd: artifactRoot })
    expect(JSON.parse(stdout)).toEqual({ archiveValue: "named-store", defaultValue: "default-store" })
  })

  it("does not initialize an unused env-backed default store during startup", async () => {
    const root = await temporaryDirectory("vitehub-blob-nitro-lazy-default-")
    const artifactRoot = await temporaryDirectory("vitehub-blob-nitro-lazy-artifact-")
    const plugin = hubBlob({ driver: "vercel" })
    await runConfigResolved(plugin, { build: { outDir: "dist" }, root })

    const entryFile = join(root, "entry.mjs")
    const artifactFile = join(artifactRoot, "server.mjs")
    await writeFile(entryFile, "import './.vitehub/nitro/blob/runtime.mjs'\nconsole.log('started')\n", "utf8")
    await bundleNode({ entryPoints: [entryFile], outfile: artifactFile })

    const { stdout } = await execFileAsync(process.execPath, [artifactFile], {
      cwd: artifactRoot,
      env: { ...process.env, BLOB_READ_WRITE_TOKEN: undefined },
    })
    expect(stdout.trim()).toBe("started")
  })

  it.each(["vercel", "netlify-blobs"] as const)("preserves generated default and named %s stores when Nitro installs its plugin", async (driver) => {
    const root = await temporaryDirectory("vitehub-blob-nitro-replay-")
    stubEnvs({ ASSETS_BLOB_TOKEN: "assets-token" })
    const store = (name: string) => driver === "netlify-blobs" ? { driver, name } : { driver, ...(name === "assets" ? { token: "assets-token" } : {}) }
    const plugin = hubBlob({ stores: { default: store("default"), assets: store("assets") } })
    await runConfigResolved(plugin, {
      build: { outDir: "dist" },
      nitro: { preset: driver === "vercel" ? "vercel" : "netlify" },
      plugins: [{ name: "nitro:main" }],
      root,
    })
    const entryFile = join(root, "entry.mjs")
    const artifactFile = join(root, "server.mjs")
    await writeFile(entryFile, [
      "import installBlob from './.vitehub/nitro/blob/plugin.ts'",
      `import { getNamedBlobRuntimeStorage } from ${JSON.stringify(join(import.meta.dirname, "../dist/runtime/state.js"))}`,
      "const stores = ['default', 'assets'].map(name => getNamedBlobRuntimeStorage(name))",
      "installBlob()",
      "installBlob()",
      "for (const [index, name] of ['default', 'assets'].entries()) {",
      "  if (!stores[index] || getNamedBlobRuntimeStorage(name) !== stores[index]) throw new Error(`Lost generated store: ${name}`)",
      "}",
      "console.log('preserved')",
    ].join("\n"))
    await bundleNode({
      alias: { "@vite-hub/blob/runtime/state": join(import.meta.dirname, "../dist/runtime/state.js") },
      entryPoints: [entryFile],
      outfile: artifactFile,
    })
    const { stdout } = await execFileAsync(process.execPath, [artifactFile], { cwd: root })
    expect(stdout.trim()).toBe("preserved")
  })

  it("generates only the selected Netlify Blob driver for Nitro", async () => {
    const root = await temporaryDirectory("vitehub-blob-nitro-netlify-")
    const artifactRoot = await temporaryDirectory("vitehub-blob-netlify-artifact-")
    stubEnvs({ VITEHUB_HOST: "netlify" })
    const plugin = hubBlob()
    await runConfigResolved(plugin, { build: { outDir: "dist" }, root })

    const runtimeSource = await readGenerated(root, "nitro", "blob", "runtime.mjs")
    expect(driverImports(runtimeSource)).toHaveLength(1)
    expect(driverImports(runtimeSource)[0]).toContain("/drivers/netlify-blobs")
    expect(runtimeSource).not.toContain("/drivers/fs")
    expect(runtimeSource).not.toContain("/drivers/vercel")

    const entryFile = join(root, "entry.mjs")
    const artifactFile = join(artifactRoot, "server.mjs")
    await writeFile(entryFile, [
      "const values = new Map()",
      "globalThis.fetch = async (input, init = {}) => {",
      "  const url = new URL(input.toString())",
      "  const method = (init.method || 'GET').toUpperCase()",
      "  if (url.hostname === 'api.netlify.com') return Response.json({ url: 'https://signed.items.example.test/netlify.txt' })",
      "  if (method === 'PUT') {",
      "    const bytes = await new Response(init.body).arrayBuffer()",
      "    values.set(url.pathname, { bytes, metadata: new Headers(init.headers).get('x-amz-meta-user') })",
      "    return new Response(null, { headers: { etag: 'netlify-etag' }, status: 200 })",
      "  }",
      "  const value = values.get(url.pathname)",
      "  return value",
      "    ? new Response(value.bytes, { headers: { etag: 'netlify-etag', 'x-amz-meta-user': value.metadata } })",
      "    : new Response(null, { status: 404 })",
      "}",
      "const { default: installBlob } = await import('./.vitehub/nitro/blob/plugin.ts')",
      "installBlob()",
      `const { blob } = await import(${JSON.stringify(join(import.meta.dirname, "../dist/index.js"))})`,
      "const [putError] = await blob.put('netlify.txt', 'netlify-store', { contentType: 'text/plain' })",
      "if (putError) throw putError",
      "const [getError, object] = await blob.get('netlify.txt')",
      "if (getError) throw getError",
      "console.log(await object?.text())",
      "",
    ].join("\n"), "utf8")
    const buildResult = await bundleNode({
      alias: { "@vite-hub/blob/runtime/state": join(import.meta.dirname, "../dist/runtime/state.js") },
      entryPoints: [entryFile],
      metafile: true,
      outfile: artifactFile,
    })
    const artifactSource = await readFile(artifactFile, "utf8")
    expect(artifactSource).toContain("netlify-etag")
    expect(artifactSource).not.toContain("files-sdk/netlify-blobs")
    expect(artifactSource).not.toContain("files-sdk/vercel-blob")
    expect(artifactSource).not.toContain("files-sdk/s3")
    expectOnlyNodeExternals(buildResult)
    const netlifyContext = Buffer.from(JSON.stringify({ siteID: "test-site", token: "test-token" })).toString("base64")
    const { stdout } = await execFileAsync(process.execPath, [artifactFile], {
      cwd: artifactRoot,
      env: { ...process.env, NETLIFY_BLOBS_CONTEXT: netlifyContext },
    })
    expect(stdout.trim()).toBe("netlify-store")
  })

  it("contributes deduplicated R2 bindings when Nitro owns Cloudflare output", async () => {
    const root = await temporaryDirectory("vitehub-blob-nitro-r2-")
    const plugin = hubBlob({
      stores: {
        default: { binding: "ASSETS", bucketName: "assets", driver: "cloudflare", jurisdiction: "eu" },
        media: { binding: "MEDIA", bucketName: "media", driver: "cloudflare" },
      },
    })
    const userConfig = { nitro: { preset: "cloudflare_module" }, plugins: [{ name: "nitro:main" }], root }

    runConfig(plugin, userConfig)
    expect(userConfig).toHaveProperty("nitro.cloudflare.wrangler.r2_buckets", [
      { binding: "ASSETS", bucket_name: "assets", jurisdiction: "eu" },
      { binding: "MEDIA", bucket_name: "media" },
    ])
    expect(userConfig).toHaveProperty("nitro.handlers", [{
      handler: resolve(root, ".vitehub/nitro/blob/middleware.ts"),
      middleware: true,
      route: "/**",
    }])

    const resolved = {
      [VITEHUB_FEATURES]: { blob: {
        stores: {
          default: { binding: "ASSETS", bucketName: "assets", driver: "cloudflare", jurisdiction: "eu" },
          media: { binding: "MEDIA", bucketName: "media", driver: "cloudflare" },
        },
      } },
      build: { outDir: "dist" },
      nitro: {
        ...(userConfig as { nitro?: object }).nitro,
        cloudflare: {
          wrangler: {
            compatibility_flags: ["custom"],
            r2_buckets: [{ binding: "ASSETS", bucket_name: "assets", jurisdiction: "eu", preview_bucket_name: "assets-preview" }],
            routes: ["example.com/*"],
          },
        },
        preset: "cloudflare_module",
      },
      plugins: [{ name: "nitro:main" }],
      root,
    }
    await runConfigResolved(plugin, resolved)

    expect(resolved).toHaveProperty("nitro.cloudflare.wrangler.r2_buckets", [
      { binding: "ASSETS", bucket_name: "assets", jurisdiction: "eu", preview_bucket_name: "assets-preview" },
      { binding: "MEDIA", bucket_name: "media" },
    ])
    expect(resolved).toHaveProperty("nitro.cloudflare.wrangler.routes", ["example.com/*"])
    expect(resolved).toHaveProperty("nitro.cloudflare.wrangler.compatibility_flags", ["custom", "nodejs_compat"])
    expect(resolved).toHaveProperty("nitro.rollupConfig.external", ["cloudflare:workers"])
    expect(resolved).not.toHaveProperty("nitro.cloudflare.wrangler.observability")
  })

  it("contributes R2 bindings from the Cloudflare Nitro preset", () => {
    const plugin = hubBlob({ bucketName: "vitehub-blob", driver: "cloudflare" })
    const userConfig = { nitro: { preset: "cloudflare-module" } }

    runConfig(plugin, userConfig)

    expect(userConfig).toHaveProperty("nitro.cloudflare.wrangler.r2_buckets", [
      { binding: "BLOB", bucket_name: "vitehub-blob" },
    ])
  })

  it("passes the R2 jurisdiction to the wrangler binding", () => {
    const plugin = hubBlob({
      stores: {
        default: { bucketName: "eu-assets", driver: "cloudflare", jurisdiction: "eu" },
        archive: { binding: "ARCHIVE", bucketName: "archive", driver: "cloudflare" },
      },
    })
    const userConfig = { nitro: { preset: "cloudflare-module" } }

    runConfig(plugin, userConfig)

    expect(userConfig).toHaveProperty("nitro.cloudflare.wrangler.r2_buckets", [
      { binding: "BLOB", bucket_name: "eu-assets", jurisdiction: "eu" },
      { binding: "ARCHIVE", bucket_name: "archive" },
    ])
    expect(userConfig).not.toHaveProperty("nitro.cloudflare.wrangler.r2_buckets.1.jurisdiction")
  })

  it("rejects a wrangler R2 binding in another jurisdiction", () => {
    const plugin = hubBlob({ bucketName: "assets", driver: "cloudflare", jurisdiction: "eu" })
    const userConfig = {
      nitro: {
        cloudflare: { wrangler: { r2_buckets: [{ binding: "BLOB", bucket_name: "assets" }] } },
        preset: "cloudflare-module",
      },
    }

    expect(() => runConfig(plugin, userConfig)).toThrow("Cloudflare binding \"BLOB\" from blob is already assigned to an incompatible resource.")
  })

  it("bundles Cloudflare middleware and reads Standard Context bindings on H3 requests", async () => {
    const tempDir = join(workspaceRoot, ".cache/blob-middleware")
    await mkdir(tempDir, { recursive: true })
    const root = await temporaryDirectory("nitro-", tempDir)
    await writeFile(join(root, "package.json"), JSON.stringify({ name: "blob-nitro-middleware", private: true }))
    const plugin = hubBlob({ driver: "cloudflare", bucketName: "assets" })
    const config: { build: { outDir: string }, nitro: { preset: string, handlers?: Array<{ handler: string, route?: string }> }, root: string } = {
      build: { outDir: "dist" }, nitro: { preset: "cloudflare_module" }, root,
    }
    await runConfigResolved(plugin, config)
    const middleware = join(root, ".vitehub/nitro/blob/middleware.ts")
    const nitroEntry = fileURLToPath(import.meta.resolve("nitro"))
    const runtimeState = join(import.meta.dirname, "../dist/runtime/state.js")
    const result = await bundle({
      stdin: {
        contents: `export { default as middleware } from ${JSON.stringify(middleware)}; export { state } from ${JSON.stringify(runtimeState)}`,
        resolveDir: root,
      },
      alias: { nitro: nitroEntry, h3: fileURLToPath(import.meta.resolve("h3")) },
      bundle: true,
      format: "esm",
      packages: "external",
      platform: "node",
      write: false,
      plugins: [{
        name: "cloudflare-middleware-boundaries",
        setup(build) {
          build.onResolve({ filter: /^cloudflare:workers$/ }, args => ({ path: args.path, namespace: "middleware-test" }))
          build.onResolve({ filter: /runtime[\\/]state\.js$/ }, args => args.path === runtimeState ? { path: "runtime-state", namespace: "middleware-test" } : undefined)
          build.onLoad({ filter: /.*/, namespace: "middleware-test" }, args => ({
            resolveDir: root,
            contents: args.path === "cloudflare:workers"
              ? 'export const env = { source: "module" }'
              : 'export const state = {}; export function setActiveCloudflareEnv(env) { state.env = env }; export function getRequestCloudflareEnv(event) { return event["~standard"].runtime?.cloudflare?.env }',
          }))
          build.onResolve({ filter: /^\./ }, args => args.importer === nitroEntry ? { path: args.path, external: true } : undefined)
        },
      }],
    })
    const { middleware: handle, state } = await import(`data:text/javascript;base64,${Buffer.from(result.outputFiles[0]!.text).toString("base64")}`) as {
      middleware: (event: unknown) => void
      state: { env: unknown }
    }
    const env = { source: "request" }
    expect(handle({ "~standard": { runtime: { cloudflare: { env } } } })).toBeUndefined()
    expect(state.env).toBe(env)
    handle({ "~standard": { runtime: {} } })
    expect(state.env).toEqual({ source: "module" })

    const registration = config.nitro.handlers?.find(handler => handler.handler === middleware)
    expect(registration).toBeDefined()
    const app = new H3({
      onRequest(event) {
        event.context.cloudflare = { env }
        installStandardContext(event)
        handle(event)
      },
    }).get("/ordinary-route", () => state.env)
    const response = await app.fetch(new Request("http://localhost/ordinary-route"))
    expect(response.status).toBe(200)
    expect(await response.json()).toEqual(env)
  })

  it("writes Cloudflare plugin and middleware files that typecheck with the cloudflare:workers declaration of vite-hub/nuxt", { timeout: 30_000 }, async () => {
    const root = await temporaryDirectory("vitehub-blob-cloudflare-types-")
    await writeFile(join(root, "package.json"), "{}\n")
    const plugin = hubBlob({ driver: "cloudflare", bucketName: "assets", images: { sizes: [320, 640] } })
    await runConfigResolved(plugin, { build: { outDir: "dist" }, nitro: { preset: "cloudflare_module" }, root })
    const files = [join(root, ".vitehub/nitro/blob/plugin.ts"), join(root, ".vitehub/nitro/blob/middleware.ts")]
    for (const file of files) await expect(readFile(file, "utf8")).resolves.toContain("from 'cloudflare:workers'")
    const program = ts.createProgram([...files, join(import.meta.dirname, "../../vite-hub/templates/cloudflare-workers.d.ts")], {
      module: ts.ModuleKind.ESNext,
      moduleResolution: ts.ModuleResolutionKind.Bundler,
      noEmit: true,
      skipLibCheck: true,
      strict: true,
      target: ts.ScriptTarget.ES2022,
      types: [],
    })
    expect(ts.getPreEmitDiagnostics(program).map(diagnostic => ts.flattenDiagnosticMessageText(diagnostic.messageText, "\n"))).toEqual([])
  })

  it("uses Cloudflare defaults for the Nitro runtime when hosting is inferred", { timeout: 30_000 }, async () => {
    const root = await temporaryDirectory("vitehub-blob-inferred-cloudflare-")
    stubEnvs({ BLOB_BUCKET_NAME: "assets", VITEHUB_HOST: "cloudflare" })
    const plugin = hubBlob()
    const value = { nitro: {}, build: { outDir: "dist" }, plugins: [{ name: "nitro:main" }], root }

    runConfig(plugin, value)
    await runConfigResolved(plugin, value)

    expect(value).toHaveProperty("nitro.cloudflare.wrangler.r2_buckets", [
      { binding: "BLOB", bucket_name: "assets" },
    ])
    const nitroPlugin = await readGenerated(root, "nitro", "blob", "plugin.ts")
    expect(nitroPlugin).toContain('"driver":"cloudflare"')
    expect(nitroPlugin).toContain('"bucketName":"assets"')
    const middleware = await readGenerated(root, "nitro", "blob", "middleware.ts")
    expect(middleware).not.toContain("from 'nitro'")
    expect(middleware).toContain("setActiveCloudflareEnv(env)")

    await symlink(join(workspaceRoot, "node_modules"), join(root, "node_modules"), "dir")
    const writeTsconfig = (files: string[]) => writeFile(join(root, "tsconfig.json"), `${JSON.stringify({
      compilerOptions: { module: "Preserve", moduleResolution: "Bundler", noEmit: true, skipLibCheck: true, strict: true, types: [] },
      files,
    }, null, 2)}\n`)
    await writeTsconfig([".vitehub/nitro/blob/middleware.ts"])
    await execFileAsync(process.execPath, [join(workspaceRoot, "node_modules/typescript/bin/tsc"), "-p", root], { cwd: root })
    await writeFile(join(root, "runtime-types.d.ts"), "declare module 'cloudflare:workers' {\n  export const env: unknown\n}\n")
    await writeTsconfig(["runtime-types.d.ts", ".vitehub/nitro/blob/middleware.ts"])
    await execFileAsync(process.execPath, [join(workspaceRoot, "node_modules/typescript/bin/tsc"), "-p", root], { cwd: root })
  })

  it("does not import cloudflare:workers in vite dev, where the Nitro dev runner can be Node", async () => {
    const root = await temporaryDirectory("vitehub-blob-cloudflare-dev-")
    const plugin = hubBlob({ bucketName: "assets", driver: "cloudflare" })
    const value = { nitro: { preset: "cloudflare-module" }, build: { outDir: "dist" }, plugins: [{ name: "nitro:main" }], root }

    runConfig(plugin, value, "serve")
    await runConfigResolved(plugin, value)

    const nitroPlugin = await readGenerated(root, "nitro", "blob", "plugin.ts")
    const middleware = await readGenerated(root, "nitro", "blob", "middleware.ts")
    expect(nitroPlugin).not.toContain("cloudflare:workers")
    expect(nitroPlugin).toContain('"driver":"cloudflare"')
    expect(middleware).not.toContain("cloudflare:workers")
    expect(middleware).toContain("const env = getRequestCloudflareEnv(event)")
    expect(middleware).toContain("if (env) setActiveCloudflareEnv(env)")
    expect(value).toHaveProperty("nitro.handlers", expect.arrayContaining([
      expect.objectContaining({ handler: resolve(root, ".vitehub/nitro/blob/middleware.ts"), middleware: true, route: "/**" }),
    ]))
  })

  it("uses final Nitro ownership when the resolved preset changes", { timeout: 30_000 }, async () => {
    const root = await temporaryDirectory("vitehub-blob-final-nitro-host-")
    const plugin = hubBlob({ binding: "ASSETS", bucketName: "assets", driver: "cloudflare" })
    const value = { nitro: { preset: "cloudflare_module" }, plugins: [{ name: "nitro:main" }] }

    runConfig(plugin, value)
    const resolved = {
      build: { outDir: "dist/client" },
      nitro: { cloudflare: { wrangler: { routes: ["inactive.example/*"] } }, preset: "vercel" },
      plugins: [{ name: "nitro:main" }],
      root,
    }
    await runConfigResolved(plugin, resolved)

    expect(await readGenerated(root, "nitro", "blob", "plugin.ts")).not.toContain("cloudflare:workers")
    const resolvedHandlers = ((resolved as { nitro: { handlers?: { handler: string }[] } }).nitro.handlers) ?? []
    expect(resolvedHandlers).not.toContainEqual(expect.objectContaining({ handler: ".vitehub/nitro/blob/middleware.ts" }))
  })

  it("does not yield Cloudflare output to a non-Cloudflare Nitro host", async () => {
    const plugin = hubBlob({ binding: "ASSETS", bucketName: "assets", driver: "cloudflare" })
    const value = {
      nitro: { cloudflare: { wrangler: { routes: ["example.com/*"] } }, preset: "vercel" },
      plugins: [{ name: "nitro:main" }],
    }

    runConfig(plugin, value)

    expect(value).not.toHaveProperty("nitro.cloudflare.wrangler.r2_buckets")
  })

  it("removes an early R2 contribution when the final Nitro host changes", async () => {
    const root = await temporaryDirectory("vitehub-blob-final-nitro-cleanup-")
    const plugin = hubBlob({ binding: "ASSETS", bucketName: "assets", driver: "cloudflare" })
    const value = { nitro: { preset: "cloudflare_module" }, plugins: [{ name: "nitro:main" }], root }

    runConfig(plugin, value)
    ;(value.nitro as Record<string, unknown>).preset = "vercel"
    const resolved = { ...value, build: { outDir: "dist" } }
    await runConfigResolved(plugin, resolved)

    expect(resolved).not.toHaveProperty("nitro.cloudflare.wrangler.r2_buckets.0")
  })

  it("does not contribute R2 bindings for non-R2 stores", () => {
    const fsOnCloudflare = { nitro: { preset: "cloudflare_module" }, plugins: [{ name: "nitro:main" }] }
    runConfig(hubBlob({ base: ".vitehub/data/blob", driver: "fs" }), fsOnCloudflare)
    expect(fsOnCloudflare).not.toHaveProperty("nitro.cloudflare.wrangler.r2_buckets")
    expect(fsOnCloudflare).toHaveProperty("nitro.cloudflare.wrangler.compatibility_flags", ["nodejs_compat"])
  })

  it("masks credentials embedded in Nitro runtime setup", async () => {
    const root = await temporaryDirectory("vitehub-blob-nitro-masked-")
    stubEnvs({ BLOB_READ_WRITE_TOKEN: "private-token" })
    await runConfigResolved(hubBlob(), { build: { outDir: "dist" }, root })

    expect(await readGenerated(root, "nitro", "blob", "plugin.ts")).not.toContain("private-token")
    const runtime = await readGenerated(root, "nitro", "blob", "runtime.mjs")
    expect(runtime).toContain('"token": "********"')
    expect(runtime).not.toContain("private-token")
  })

  it("registers an opt-in Nitro serving route", async () => {
    const plugin = hubBlob({ serve: { access: "public" } })
    const userConfig = {}
    expect(await runConfig(plugin, userConfig, "serve")).toBeUndefined()
    expect(userConfig).toMatchObject({
      nitro: {
        plugins: [".vitehub/nitro/blob/plugin.ts"],
        handlers: [
          { handler: expect.stringMatching(/runtime[/\\]signed\.(?:js|ts)$/), route: "/_vitehub/blob-signed/**" },
          { handler: ".vitehub/blob/serve-route.ts", route: "/_vitehub/blob/**" },
        ],
      },
    })
  })

  it("registers the signed route only when a store uses the fs driver", async () => {
    async function handlers(options: Parameters<typeof hubBlob>[0]) {
      const userConfig: { nitro?: { handlers?: unknown[] } } = {}
      await runConfig(hubBlob(options), userConfig)
      return userConfig.nitro?.handlers
    }
    const signed = { handler: expect.stringMatching(/runtime[/\\]signed\.(?:js|ts)$/), meta: { vitehubOwnAccess: true }, route: "/_vitehub/blob-signed/**" }

    expect(await handlers({ driver: "fs" })).toEqual([signed])
    expect(await handlers({ stores: { default: { bucketName: "assets", driver: "cloudflare" }, local: { driver: "fs" } } })).toEqual([signed])
    expect(await handlers({ bucketName: "assets", driver: "cloudflare" })).toEqual([])
    expect(await handlers({ bucket: "assets", driver: "s3" })).toEqual([])
  })

  it.each([
    ["serve", 1],
    ["build", 0],
  ] as const)("registers the signed route once for the local fallback of R2 in %s", async (command, count) => {
    const plugin = hubBlob()
    const config: Record<string, unknown> & { nitro: { handlers?: Array<{ route?: string }>, preset: string } } = {
      build: { outDir: "dist" },
      command,
      nitro: { preset: "cloudflare_module" },
      plugins: [{ name: "nitro:main" }],
      root: await temporaryDirectory("vitehub-blob-signed-route-"),
    }
    await runConfig(plugin, config, command)
    await runConfigResolved(plugin, config)
    await runConfigResolved(plugin, config)

    expect(config.nitro.handlers?.filter(handler => handler.route === "/_vitehub/blob-signed/**")).toHaveLength(count)
  })

  it.each([
    ["the local store of an inferred Vercel Blob store", "serve", { BLOB_READ_WRITE_TOKEN: "secret-token" }, {}, 1],
    ["the local fallback of R2", "serve", {}, { preset: "cloudflare_module" }, 1],
    ["a hosted Vercel Blob store", "build", { BLOB_READ_WRITE_TOKEN: "secret-token" }, {}, 0],
  ] as const)("registers the signed route in the Nitro instance for %s in %s", async (_name, command, env, nitroConfig, count) => {
    const { nitro }: { nitro: () => unknown } = await import("nitro/vite" as string)
    const root = await temporaryDirectory("vitehub-blob-signed-nitro-")
    await writeFile(join(root, "package.json"), "{}")
    for (const [name, value] of Object.entries(env)) vi.stubEnv(name, value)
    let handlers: Array<{ route?: string }> | undefined
    let close: (() => Promise<void>) | undefined
    onTestFinished(async () => {
      await close?.()
      vi.unstubAllEnvs()
    })
    await resolveViteConfig({
      configFile: false,
      logLevel: "silent",
      nitro: nitroConfig,
      plugins: [
        hubBlob({ images: false }),
        nitro() as never,
        { name: "capture-nitro", nitro: { setup(instance: { close: () => Promise<void>, options: { handlers: Array<{ route?: string }> } }) {
          handlers = instance.options.handlers
          close = () => instance.close()
        } } } as never,
      ],
      root,
    } as UserConfig, command)

    expect(handlers?.filter(handler => handler.route === "/_vitehub/blob-signed/**")).toHaveLength(count)
  })

  it("writes the generated Nitro serving route handler", async () => {
    const root = await temporaryDirectory("vitehub-blob-serve-route-")
    const plugin = hubBlob({
      serve: {
        headers: {
          "Cache-Control": "public, max-age=300",
          "X-Content-Type-Options": "nosniff",
        },
        access: "public",
        route: "/assets",
        store: "media",
      },
      stores: {
        default: {
          driver: "fs",
        },
        media: {
          driver: "fs",
        },
      },
    })
    await runConfigResolved(plugin, { build: { outDir: "dist" }, root })

    const handler = await readGenerated(root, "blob", "serve-route.ts")
    expect(handler).not.toContain("from 'nitro/cache'")
    expect(handler).toContain("const storeName = \"media\"")
    expect(handler).toContain("headers: {\"Cache-Control\":\"public, max-age=300\",\"X-Content-Type-Options\":\"nosniff\"}")
    expect(handler).not.toMatch(/from ['"]h3['"]/)
    expect(handler).toContain("blob.store(storeName).serve(request, pathname, options)")
  })

  it.each([undefined, "https://cdn.example.com/mount/"])("links to the mounted Blob route with public base %s", async (publicBaseUrl) => {
    const { nitro } = await import("nitro/vite")
    const root = await temporaryDirectory("vitehub-blob-mounted-url-")
    await writeFile(join(root, "package.json"), "{}")
    let close: (() => Promise<void>) | undefined
    onTestFinished(async () => {
      await close?.()
    })
    await resolveViteConfig({
      configFile: false,
      logLevel: "silent",
      plugins: [
        hubBlob({ driver: "fs", base: join(root, "files"), images: false, serve: { access: "public", route: "/assets", publicBaseUrl } }),
        nitro({ baseURL: "/app/" }),
        { name: "close-nitro", nitro: { setup(instance) { close = () => instance.close() } } },
      ],
      root,
    }, "serve")

    const artifactFile = join(root, "mounted.mjs")
    await bundle({
      bundle: true,
      stdin: {
        contents: [
          "export { blob } from './.vitehub/nitro/blob/runtime.mjs'",
          "export { default as handler } from './.vitehub/blob/serve-route.ts'",
        ].join("\n"),
        resolveDir: root,
      },
      alias: { "@vite-hub/blob": join(root, ".vitehub/nitro/blob/runtime.mjs"), "@vite-hub/blob/media": join(workspaceRoot, "packages/blob/src/media/variant.ts") },
      format: "esm",
      nodePaths: [join(workspaceRoot, "node_modules")],
      outfile: artifactFile,
      platform: "node",
    })

    const { blob, handler } = await import(pathToFileURL(artifactFile).href) as {
      blob: import("../src/types.ts").BlobStorage
      handler: { fetch: (request: Request) => Promise<Response> }
    }
    const [putError, object] = await blob.put("cover image.png", "cover")
    expect(putError).toBeUndefined()
    const [error, url] = await blob.url("cover image.png")
    expect(error).toBeUndefined()
    expect(url).toBe(`${publicBaseUrl ? "https://cdn.example.com/mount" : "/app"}/assets/cover%20image.png`)
    expect(object?.url).toBe(url)
    if (!publicBaseUrl) {
      const app = new H3({ onRequest: event => installStandardContext(event) })
      app.all("/app/assets/**", handler)
      const response = await app.fetch(new Request(new URL(url!, "http://localhost")))
      expect(response.status).toBe(200)
      expect(await response.text()).toBe("cover")
    }
  })

  const serveCacheCases: Array<{ baseURL?: string, expectedCacheControl: string, headers?: Record<string, string>, name: string, requestRoute?: string, route?: string }> = [
    {
      expectedCacheControl: "public, max-age=0, s-maxage=0",
      headers: { "Access-Control-Allow-Origin": "*" },
      name: "CORS headers, also on error responses",
    },
    {
      expectedCacheControl: "public, max-age=0, s-maxage=0",
      headers: undefined,
      name: "default",
    },
    {
      expectedCacheControl: "private, max-age=60",
      headers: { "Cache-Control": "private, max-age=60" },
      name: "configured",
    },
    {
      expectedCacheControl: "private, max-age=60",
      headers: { "cache-control": "private, max-age=60" },
      name: "lowercase configured",
    },
    {
      expectedCacheControl: "public, max-age=300",
      headers: { "Cache-Control": "private, max-age=60", "cache-control": "public, max-age=300" },
      name: "duplicate lowercase last",
    },
    {
      expectedCacheControl: "private, max-age=60",
      headers: { "cache-control": "public, max-age=300", "Cache-Control": "private, max-age=60" },
      name: "duplicate canonical last",
    },
    ...[
      { name: "root route behind a base URL", route: "/", baseURL: "/app" },
      { name: "route repeated in the base URL", route: "/assets", baseURL: "/assets" },
      { name: "overlapping route segments", route: "/api/files", baseURL: "/api/files/api" },
      { name: "literal space in the route", route: "/my files", baseURL: "/app" },
      { name: "encoded space in the route", route: "/my%20files", baseURL: "/app" },
      { name: "parameterized route", route: "/files/:tenant", baseURL: "/files/acme", requestRoute: "/files/acme" },
      { name: "bracket parameter route", route: "/files/[tenant]", baseURL: "/files/acme", requestRoute: "/files/acme" },
    ].map(test => ({ ...test, expectedCacheControl: "public, max-age=0, s-maxage=0" })),
  ]
  it.each(serveCacheCases)("preserves the Blob path and response with $name", async ({ expectedCacheControl, headers, route: serveRoute = "/_vitehub/blob", baseURL = "", requestRoute = serveRoute }) => {
    const root = await temporaryDirectory("vitehub-blob-cached-route-")
    const plugin = hubBlob({
      driver: "fs",
      serve: { headers, access: "public", route: serveRoute },
    }, { importBase: "virtual:blob-test" })
    await runConfigResolved(plugin, { build: { outDir: "dist" }, root })

    const artifactFile = join(root, "serve-route.mjs")
    await bundleNode({
      entryPoints: [join(root, ".vitehub", "blob", "serve-route.ts")],
      nodePaths: [join(workspaceRoot, "node_modules")],
      outfile: artifactFile,
      plugins: [blobRouteStubPlugin("blob-route-stub", [
        `import { createBlobStorage } from ${JSON.stringify(join(workspaceRoot, "packages/blob/src/storage.ts"))}`,
        "const storage = createBlobStorage({",
        "  name: 'blob-route-test',",
        "  async head(pathname) {",
        "    globalThis.__vitehubBlobHeadPaths?.push(pathname)",
        "    if (pathname === 'missing.bin') return null",
        "    return { pathname, contentType: 'application/octet-stream', size: 5, etag: '\"binary-v1\"', uploadedAt: new Date(0), metadata: {} }",
        "  },",
        "  async get() { return new Blob([new Uint8Array([0, 128, 255, 195, 40])], { type: 'application/octet-stream' }) },",
        "})",
        "export const blob = { store(name) {",
        "  if (name !== 'default') throw new Error(`Unexpected store: ${name}`)",
        "  return storage",
        "} }",
      ].join("\n"))],
    })

    const request = await serveRouteRequest(artifactFile, serveRoute, undefined, baseURL, requestRoute)
    const response = await request("binary.bin")

    expect(response.headers.get("Cache-Control")).toBe(expectedCacheControl)
    expect(response.headers.get("Content-Type")).toBe("application/octet-stream")
    expect(new Uint8Array(await response.arrayBuffer())).toEqual(new Uint8Array([0, 128, 255, 195, 40]))
    const etag = response.headers.get("etag")!
    expect(etag).toBeTruthy()
    const notModified = await request("binary.bin", { "If-None-Match": etag })

    expect(notModified.status).toBe(304)
    expect(notModified.headers.get("Cache-Control")).toBe(expectedCacheControl)
    expect(notModified.headers.get("Content-Length")).toBeNull()
    expect(await notModified.text()).toBe("")

    const conditions: Array<Record<string, string>> = [
      { "If-None-Match": `"other,tag", W/${etag}` },
      { "If-None-Match": "*" },
    ]
    for (const condition of conditions) {
      const conditional = await request("binary.bin", condition)
      expect(conditional.status).toBe(304)
      expect(conditional.headers.getSetCookie()).toEqual(["a=1; Path=/", "b=2; Path=/"])
    }
    const changed = await request("binary.bin", { "If-None-Match": '"older"' })
    expect(changed.status).toBe(200)
    expect(new Uint8Array(await changed.arrayBuffer())).toEqual(new Uint8Array([0, 128, 255, 195, 40]))
    const head = await request("binary.bin", {}, "HEAD")
    expect(head.status).toBe(200)
    expect(head.headers.get("Content-Length")).toBe("5")
    expect(await head.text()).toBe("")
    const partial = await request("binary.bin", { Range: "bytes=1-2" })
    expect(partial.status).toBe(206)
    expect(partial.headers.get("Content-Range")).toBe("bytes 1-2/5")
    expect(new Uint8Array(await partial.arrayBuffer())).toEqual(new Uint8Array([128, 255]))
    const invalidRange = await request("binary.bin", { Range: "bytes=99-" })
    expect(invalidRange.status).toBe(416)
    expect(invalidRange.headers.get("Cache-Control")).toBe(expectedCacheControl)
    expect(invalidRange.headers.get("Content-Range")).toBe("bytes */5")
    expect(invalidRange.headers.get("Content-Length")).toBe("0")
    expect(await invalidRange.text()).toBe("")
    const invalidVariant = await request("binary.bin?w=invalid")
    expect(invalidVariant.status).toBe(400)
    const missing = await request("missing.bin", { "If-None-Match": "*" })
    expect(missing.status).toBe(404)
    expect(missing.headers.get("Cache-Control")).toBeNull()
    for (const result of [response, head, partial, invalidRange, invalidVariant, missing]) {
      expect(result.headers.getSetCookie(), `status ${result.status}`).toEqual(["a=1; Path=/", "b=2; Path=/"])
      expect(result.headers.get("x-middleware"), `status ${result.status}`).toBe("yes")
    }

    const invalidPath = await request("..%2Fsecret")
    expect(invalidPath.status).toBe(400)
    expect(invalidPath.headers.getSetCookie()).toEqual(["a=1; Path=/", "b=2; Path=/"])

    const paths: string[] = []
    Reflect.set(globalThis, "__vitehubBlobHeadPaths", paths)
    const withBase = await serveRouteRequest(artifactFile, serveRoute, undefined, baseURL || "/app", requestRoute)
    expect((await withBase("dir/a%20b%2Fc.bin", {}, "HEAD")).status).toBe(200)
    expect(paths).toEqual(["dir/a b/c.bin"])
    const emptyPath = await withBase("")
    expect(emptyPath.status).toBe(404)
    expect(emptyPath.headers.getSetCookie()).toEqual(["a=1; Path=/", "b=2; Path=/"])

    const { default: route } = await import(pathToFileURL(artifactFile).href) as { default: { fetch: (request: Request) => Promise<Response> } }
    const direct = await route.fetch(new Request(`http://localhost${requestRoute.replace(/\/+$/, "")}/binary.bin`, { headers: { Range: "bytes=1-2" } }))
    expect(direct.status).toBe(206)
    expect(direct.headers.get("Content-Range")).toBe("bytes 1-2/5")
    expect(direct.headers.get("Cache-Control")).toBe(expectedCacheControl)
    expect(new Uint8Array(await direct.arrayBuffer())).toEqual(new Uint8Array([128, 255]))
    for (const [pathname, status] of [["", 404], ["missing.bin", 404], ["..%2Fsecret", 400], ["binary.bin?w=invalid", 400]] as const) {
      const errorHead = await route.fetch(new Request(`http://localhost${requestRoute.replace(/\/+$/, "")}/${pathname}`, { method: "HEAD" }))
      expect(errorHead.status).toBe(status)
      expect(errorHead.body).toBeNull()
      expect(errorHead.headers.get("access-control-allow-origin")).toBe(headers?.["Access-Control-Allow-Origin"] ?? null)
    }
    Reflect.deleteProperty(globalThis, "__vitehubBlobHeadPaths")
  })

  it("keeps the Blob sandbox and a middleware CSP on the generated route", async () => {
    const root = await temporaryDirectory("vitehub-blob-route-csp-")
    const plugin = hubBlob({ driver: "fs", serve: { access: "public" } }, { importBase: "virtual:blob-test" })
    await runConfigResolved(plugin, { build: { outDir: "dist" }, root })
    const artifactFile = join(root, "serve-route.mjs")
    await bundleNode({
      entryPoints: [join(root, ".vitehub", "blob", "serve-route.ts")],
      nodePaths: [join(workspaceRoot, "node_modules")],
      outfile: artifactFile,
      plugins: [blobRouteStubPlugin("blob-route-csp-stub", [
        `import { createBlobStorage } from ${JSON.stringify(join(workspaceRoot, "packages/blob/src/storage.ts"))}`,
        "const types = { 'page.html': 'text/html', 'photo.png': 'image/png' }",
        "const storage = createBlobStorage({",
        "  name: 'blob-route-csp-test',",
        "  async head(pathname) { return { pathname, contentType: types[pathname], size: 7, etag: '\"v1\"', uploadedAt: new Date(0), metadata: {} } },",
        "  async get(pathname) { return new Blob(['content'], { type: types[pathname] }) },",
        "})",
        "export const blob = { store() { return storage } }",
      ].join("\n"))],
    })
    const artifact = await import(pathToFileURL(artifactFile).href) as { default: { fetch: (request: Request) => Promise<Response> } }
    for (const appPolicy of ["default-src 'self'", ""]) {
      const app = new H3({ onRequest: event => installStandardContext(event) })
      app.use((event) => {
        event.res.headers.set("content-security-policy", appPolicy)
      })
      app.all("/_vitehub/blob/**", artifact.default)
      const request = (pathname: string, headers: Record<string, string> = {}, method = "GET") =>
        app.fetch(new Request(`http://localhost/_vitehub/blob/${pathname}`, { headers, method }))
      const pagePolicy = appPolicy ? `${appPolicy}, sandbox` : "sandbox"

      const page = await request("page.html")
      expect(page.status).toBe(200)
      expect(page.headers.get("content-security-policy"), JSON.stringify(appPolicy)).toBe(pagePolicy)
      expect(await page.text()).toBe("content")
      const etag = page.headers.get("etag")!
      for (const [headers, method, status] of [[{}, "HEAD", 200], [{ Range: "bytes=0-1" }, "GET", 206], [{ "If-None-Match": etag }, "GET", 304], [{ "If-None-Match": etag }, "HEAD", 304]] as const) {
        const response = await request("page.html", headers, method)
        expect(response.status, `${method} ${status}`).toBe(status)
        expect(response.headers.get("content-security-policy"), `${JSON.stringify(appPolicy)} ${method} ${status}`).toBe(pagePolicy)
        await response.body?.cancel()
      }
      const photo = await request("photo.png")
      expect(photo.headers.get("content-security-policy")).toBe(appPolicy)
      await photo.body?.cancel()
    }
  })

  describe("serve authorization", () => {
    const authPlugin = { name: "@vite-hub/auth/vite", api: { getConfig: () => ({ definition: {} }) } }

    function trackServeCalls() {
      const calls: string[] = []
      Reflect.set(globalThis, "__vitehubBlobServeCalls", calls)
      onTestFinished(() => void Reflect.deleteProperty(globalThis, "__vitehubBlobServeCalls"))
      return calls
    }

    async function bundleServeRoute(root: string, priorCacheControl?: string, route = "/photos") {
      const artifactFile = join(root, "serve-route.mjs")
      await bundleNode({
        entryPoints: [join(root, ".vitehub", "blob", "serve-route.ts")],
        nodePaths: [join(workspaceRoot, "node_modules")],
        outfile: artifactFile,
        plugins: [
          blobRouteStubPlugin("blob-authorize-route-stub", [
            `import { createBlobStorage } from ${JSON.stringify(join(workspaceRoot, "packages/blob/src/storage.ts"))}`,
            "const storage = createBlobStorage({",
            "  name: 'blob-auth-test',",
            "  async head(pathname) { return { pathname, contentType: 'image/jpeg', size: 3, etag: '\"photo-v1\"', uploadedAt: new Date(0), metadata: {} } },",
            "  async get() { return new Blob([new Uint8Array([1, 2, 3])], { type: 'image/jpeg' }) },",
            "})",
            "export const blob = { store() { return {",
            "  serve(event, pathname, options) {",
            "    globalThis.__vitehubBlobServeCalls.push(pathname)",
            "    return storage.serve(event, pathname, options)",
            "  },",
            "} } }",
          ].join("\n")),
          {
            name: "auth-provider-test",
            setup(build) {
              build.onResolve({ filter: /^#vitehub\/auth\/server$/ }, () => ({
                path: join(workspaceRoot, "packages/auth/src/internal/server.ts"),
              }))
              build.onResolve({ filter: /^(?:better-auth|#vitehub\/auth\/definition)$/ }, (args) => {
                if (args.path === "better-auth" && ![
                  join(workspaceRoot, "packages/auth/src/internal/server.ts"),
                  join(workspaceRoot, "packages/auth/src/auth-instance.ts"),
                ].includes(args.importer)) return
                return { namespace: "auth-provider-test", path: args.path }
              })
              build.onLoad({ filter: /^#vitehub\/auth\/definition$/, namespace: "auth-provider-test" }, () => ({
                contents: [
                  `import { defineAuth } from ${JSON.stringify(join(workspaceRoot, "packages/auth/src/index.ts"))}`,
                  'export default defineAuth({ appName: "Blob test" })',
                  "export const getAuthApp = () => undefined",
                ].join("\n"),
                loader: "js",
                resolveDir: workspaceRoot,
              }))
              build.onLoad({ filter: /^better-auth$/, namespace: "auth-provider-test" }, () => ({
                contents: [
                  "export * from 'better-auth'",
                  "export function betterAuth() {",
                  "  return { api: { getSession({ headers }) {",
                  "    const cookie = headers.get('cookie') || ''",
                  "    if (!cookie.startsWith('session=')) return { headers: new Headers(), response: null }",
                  "    const id = cookie.slice(8)",
                  "    return { headers: new Headers(), response: { user: { id }, session: { id: 'blob-session', userId: id } } }",
                  "  } } }",
                  "}",
                ].join("\n"),
                loader: "js",
                resolveDir: join(workspaceRoot, "packages/auth"),
              }))
            },
          },
        ],
      })
      return await serveRouteRequest(artifactFile, route, priorCacheControl)
    }

    it("requires a session before the store read and before conditional handling", async () => {
      const root = await temporaryDirectory("vitehub-blob-authorize-session-")
      const calls = trackServeCalls()
      const plugin = hubBlob({ driver: "fs", serve: { authorize: true, route: "/photos" } }, { importBase: "virtual:blob-test" })
      await runConfigResolved(plugin, { build: { outDir: "dist" }, plugins: [authPlugin], root })
      expect(await readGenerated(root, "blob", "serve-route.ts")).toContain("import { withAuthorization } from \"#vitehub/auth/server\"")

      const request = await bundleServeRoute(root, "public, max-age=3600")
      const anonymous = await request("u1/meal.jpg")
      expect(anonymous.status).toBe(401)
      const conditionalAnonymous = await request("u1/meal.jpg", { "If-None-Match": '"photo-v1"' })
      expect(conditionalAnonymous.status).toBe(401)
      expect(calls).toEqual([])

      const signedIn = await request("u1/meal.jpg", { cookie: "session=u1" })
      expect(signedIn.status).toBe(200)
      expect(signedIn.headers.get("Cache-Control")).toBe("private, no-cache")
      expect(new Uint8Array(await signedIn.arrayBuffer())).toEqual(new Uint8Array([1, 2, 3]))
      const conditional = await request("u1/meal.jpg", { "cookie": "session=u1", "If-None-Match": signedIn.headers.get("etag")! })
      expect(conditional.status).toBe(304)
      expect(calls).toEqual(["u1/meal.jpg", "u1/meal.jpg"])
      const invalidRange = await request("u1/meal.jpg", { cookie: "session=u1", Range: "bytes=99-" })
      expect(invalidRange.status).toBe(416)
      expect(invalidRange.headers.get("Cache-Control")).toBe("private, no-cache")
      expect(invalidRange.headers.getSetCookie()).toEqual(["a=1; Path=/", "b=2; Path=/"])
    })

    it.each([
      { extension: ".ts", policy: "export const authorize = ({ request, user }) => new URL(request.url).pathname.startsWith(`/photos/${user.id}/`)" },
      ...[".cts", ".cjs"].flatMap(extension => {
        const callback = extension === ".cts"
          ? "({ request, user }: { request: Request, user: { id: string } }) => new URL(request.url).pathname.startsWith(`/photos/${user.id}/`)"
          : "({ request, user }) => new URL(request.url).pathname.startsWith(`/photos/${user.id}/`)"
        return [
          { extension, policy: `exports.authorize = ${callback}` },
          { extension, policy: `exports["authorize"] = ${callback}` },
          { extension, policy: `Object.defineProperty(exports, "authorize", { enumerable: true, value: ${callback} })` },
        ]
      }),
    ])("runs the authorize export from server/blob$extension: $policy", async ({ extension, policy }) => {
      const root = await temporaryDirectory("vitehub-blob-authorize-module-")
      const calls = trackServeCalls()
      await mkdir(join(root, "server"), { recursive: true })
      await writeFile(join(root, "server", `blob${extension}`), `${policy}\n`)
      const plugin = hubBlob({
        driver: "fs",
        serve: { authorize: true, headers: { "Cache-Control": "private, max-age=60" }, route: "/photos" },
      }, { importBase: "virtual:blob-test" })
      await runConfigResolved(plugin, { build: { outDir: "dist" }, plugins: [[authPlugin]], root })
      expect(await readGenerated(root, "blob", "serve-route.ts")).toContain(`import { authorize } from ${JSON.stringify(join(root, "server", `blob${extension}`))}`)

      const request = await bundleServeRoute(root)
      const own = await request("u1/meal.jpg", { cookie: "session=u1" })
      expect(own.status).toBe(200)
      expect(own.headers.get("Cache-Control")).toBe("private, max-age=60")
      const other = await request("u2/meal.jpg", { cookie: "session=u1" })
      expect(other.status).toBe(403)
      expect(calls).toEqual(["u1/meal.jpg"])
    })

    it.each([false, true])("gives the authorize export the H3 event of the route (anonymous: %s)", async (anonymous) => {
      const root = await temporaryDirectory("vitehub-blob-authorize-event-")
      trackServeCalls()
      await mkdir(join(root, "server"), { recursive: true })
      await writeFile(join(root, "server", "blob.ts"), [
        "export const authorize = ({ event, user }) => {",
        "  event.res.headers.set('x-reader', user?.id ?? 'anonymous')",
        "  return event.context.params._ === `${user?.id ?? 'public'}/meal.jpg`",
        "}",
        "",
      ].join("\n"))
      const plugin = hubBlob({ driver: "fs", serve: { ...(anonymous ? { anonymous: true } : {}), authorize: true, route: "/photos" } }, { importBase: "virtual:blob-test" })
      await runConfigResolved(plugin, { build: { outDir: "dist" }, plugins: [authPlugin], root })

      const request = await bundleServeRoute(root)
      const own = await request("u1/meal.jpg", { cookie: "session=u1" })
      expect(own.status).toBe(200)
      expect(own.headers.get("x-reader")).toBe("u1")
      expect((await request("u2/meal.jpg", { cookie: "session=u1" })).status).toBe(403)
      if (anonymous) {
        const shared = await request("public/meal.jpg")
        expect(shared.status).toBe(200)
        expect(shared.headers.get("x-reader")).toBe("anonymous")
      }
    })

    it("runs the anonymous authorize export for signed-out callers", async () => {
      const root = await temporaryDirectory("vitehub-blob-authorize-anonymous-")
      const calls = trackServeCalls()
      await mkdir(join(root, "server"), { recursive: true })
      await writeFile(join(root, "server", "blob.ts"), [
        "export const authorize = ({ request, session, user }) => {",
        "  const pathname = new URL(request.url).pathname",
        "  if (pathname.startsWith('/f/public/')) return session === null || typeof session.id === 'string'",
        "  if (pathname.startsWith('/f/gone/')) return new Response('Not found', { status: 404 })",
        "  return user !== null && pathname.startsWith(`/f/${user.id}/`)",
        "}",
        "",
      ].join("\n"))
      const plugin = hubBlob({ driver: "fs", serve: { anonymous: true, authorize: true, route: "/f" } }, { importBase: "virtual:blob-test" })
      await runConfigResolved(plugin, { build: { outDir: "dist" }, plugins: [authPlugin], root })
      expect(await readGenerated(root, "blob", "serve-route.ts")).toContain("import { withAnonymousAuthorization } from \"#vitehub/auth/server\"")

      const request = await bundleServeRoute(root, "public, max-age=3600", "/f")
      const shared = await request("public/meal.jpg")
      expect(shared.status).toBe(200)
      expect(shared.headers.get("Cache-Control")).toBe("private, no-cache")
      expect(new Uint8Array(await shared.arrayBuffer())).toEqual(new Uint8Array([1, 2, 3]))
      expect((await request("public/meal.jpg", { "If-None-Match": shared.headers.get("etag")! })).status).toBe(304)
      expect((await request("public/meal.jpg", { cookie: "session=u1" })).status).toBe(200)
      expect((await request("gone/meal.jpg")).status).toBe(404)
      const signedOut = await request("u1/meal.jpg")
      expect(signedOut.status).toBe(401)
      expect((await request("u1/meal.jpg", { "If-None-Match": '"photo-v1"' })).status).toBe(401)
      expect((await request("u1/meal.jpg", { cookie: "session=u1" })).status).toBe(200)
      expect((await request("u1/meal.jpg", { cookie: "session=u2" })).status).toBe(403)
      expect(calls).toEqual(["public/meal.jpg", "public/meal.jpg", "public/meal.jpg", "u1/meal.jpg"])
    })

    it("fails the build when anonymous serving has no authorize export", async () => {
      const root = await temporaryDirectory("vitehub-blob-authorize-anonymous-missing-")
      const plugin = hubBlob({ driver: "fs", serve: { anonymous: true, authorize: true } })
      await expect(runConfigResolved(plugin, { build: { outDir: "dist" }, plugins: [authPlugin], root }))
        .rejects.toThrow("`blob.serve.anonymous` requires an `authorize` export")
    })

    it("fails the build when serve authorization has no Auth Definition", async () => {
      const root = await temporaryDirectory("vitehub-blob-authorize-no-auth-")
      for (const plugins of [[], [{ name: "@vite-hub/auth/vite", api: { getConfig: () => undefined } }]]) {
        const plugin = hubBlob({ driver: "fs", serve: { authorize: true } })
        await expect(runConfigResolved(plugin, { build: { outDir: "dist" }, plugins, root }))
          .rejects.toThrow("`blob.serve.authorize` requires an Auth Definition.")
      }
    })

    it("fails the build when server/blob.ts exports authorize without serve authorization", async () => {
      const root = await temporaryDirectory("vitehub-blob-authorize-disabled-")
      await mkdir(join(root, "server"), { recursive: true })
      await writeFile(join(root, "server", "blob.ts"), "export const authorize = () => true\n")
      const plugin = hubBlob({ driver: "fs", serve: { access: "public", route: "/photos" } })
      await expect(runConfigResolved(plugin, { build: { outDir: "dist" }, plugins: [authPlugin], root }))
        .rejects.toThrow("but `blob.serve.authorize` is not true")
    })

    it("does not scan the default server directory when the host selects none", async () => {
      const root = await temporaryDirectory("vitehub-blob-authorize-empty-server-dirs-")
      await mkdir(join(root, "server"), { recursive: true })
      await writeFile(join(root, "server", "blob.ts"), "export const authorize = () => true\n")
      const plugin = hubBlob({ driver: "fs", serve: { authorize: true } })
      await runConfigResolved(plugin, { build: { outDir: "dist" }, plugins: [authPlugin], root, [VITEHUB_SERVER_DIRS]: [] })
      const handler = await readGenerated(root, "blob", "serve-route.ts")
      expect(handler).not.toContain(JSON.stringify(join(root, "server", "blob.ts")))
      expect(handler).toContain("export default defineHandler(event => withAuthorization(true, () => serveBlob(event.req))(event))")
    })
  })

  it("imports the public root through the package base and its runtime state by file path", async () => {
    const root = await temporaryDirectory("vitehub-blob-import-base-")
    const plugin = hubBlob({ driver: "fs", serve: { access: "public" } }, { importBase: "vite-hub/blob" })
    await runConfigResolved(plugin, { build: { outDir: "dist" }, root })

    const nitroPlugin = await readGenerated(root, "nitro", "blob", "plugin.ts")
    const middleware = await readGenerated(root, "nitro", "blob", "middleware.ts")
    const handler = await readGenerated(root, "blob", "serve-route.ts")
    const runtimeState = JSON.stringify(join(import.meta.dirname, "../dist/runtime/state.js"))
    expect(nitroPlugin).toContain(`from ${runtimeState}`)
    expect(middleware).toContain(`from ${runtimeState}`)
    expect(handler).toContain("from 'vite-hub/blob'")
    expect(`${nitroPlugin}\n${middleware}\n${handler}`).not.toContain("@vite-hub/blob")
  })
})

describe("hubBlob in vite dev", () => {
  async function resolveConfig(plugin: ReturnType<typeof hubBlob>, command: "build" | "serve", nitro: Record<string, unknown> = {}) {
    const root = await temporaryDirectory("vitehub-blob-dev-remote-")
    await runConfigResolved(plugin, { build: { outDir: "dist" }, command, nitro, plugins: [{ name: "nitro:main" }], root })
    return root
  }

  it.each(["build", "serve"] as const)("keeps Blob resources and development definitions inspectable in %s", async (command) => {
    const plugin = hubBlob({ bucketName: "uploads" })
    await resolveConfig(plugin, command, { preset: "cloudflare_module" })

    const inspection = plugin.vitehub.inspect!()
    expect(await inspection.resources?.()).toEqual([
      { binding: "BLOB", definition: "default", host: "cloudflare", kind: "cloudflare-r2-bucket", name: "uploads", owner: "blob", source: "name" },
    ])
    const [definitions] = inspection.definitions!
    expect(definitions?.kind).toBe("blob")
    expect(await definitions?.list()).toMatchObject([
      { fields: [{ label: "Development", value: expect.stringContaining("Local.") }], name: "default" },
    ])
  })

  it.each([
    ["vercel", { driver: "vercel" }, false],
    ["vercel", { driver: "vercel" }, true],
    ["netlify", { driver: "netlify-blobs", name: "vitehub-blob" }, false],
    ["netlify", { driver: "netlify-blobs", name: "vitehub-blob" }, true],
    ["cloudflare", { driver: "cloudflare" }, false],
    ["cloudflare", { driver: "cloudflare" }, true],
  ] as const)("keeps the %s host (%o, remote=%s) when ViteHub replaces Blob options", async (preset, options, remote) => {
    stubEnvs({ BLOB_READ_WRITE_TOKEN: "", BLOB_STORE_ID: "" })
    const plugin = hubBlob(options, { presetDriver: effective => effective === options })
    if (plugin.config && typeof plugin.config !== "function") plugin.config.order = "post"
    const root = await temporaryDirectory("vitehub-blob-app-remote-")
    await resolveViteConfig({
      configFile: false,
      logLevel: "silent",
      plugins: [
        { name: "app-blob-config", config: () => ({ [VITEHUB_FEATURES]: { blob: { remote } }, [VITEHUB_DEPLOYMENT_HOST]: preset }) as UserConfig },
        plugin,
      ],
      root,
    }, "serve")

    const developmentDriver = preset === "vercel" && !remote ? "fs" : options.driver
    expect(plugin.api.getConfig().blob).toMatchObject({
      store: { driver: developmentDriver, ...(remote ? { remote: true } : {}) },
    })
    const runtime = await readGenerated(root, "nitro", "blob", "runtime.mjs")
    expect(runtime).toContain(`/drivers/${developmentDriver === "vercel" ? "vercel" : developmentDriver === "cloudflare" ? "cloudflare" : developmentDriver}`)
    const [inspector] = plugin.vitehub.inspect!().definitions!
    expect(await inspector?.list()).toMatchObject([{ fields: [{
      label: "Development",
      value: remote ? expect.stringContaining("Remote.") : preset === "netlify" ? expect.stringContaining("configured `netlify-blobs`") : expect.stringContaining("Local."),
    }] }])
  })

  it("keeps a Vercel Blob token in env out of the dev runtime", async () => {
    stubEnvs({ BLOB_READ_WRITE_TOKEN: "secret-token" })
    const plugin = hubBlob()
    const root = await resolveConfig(plugin, "serve")

    expect(plugin.api.getConfig().blob).toMatchObject({ store: { driver: "fs" } })
    const runtime = await readGenerated(root, "nitro", "blob", "runtime.mjs")
    expect(runtime).toContain("/drivers/fs")
    expect(runtime).not.toContain("/drivers/vercel")
  })

  it("keeps the build on Vercel Blob with or without remote", async () => {
    stubEnvs({ BLOB_READ_WRITE_TOKEN: "secret-token" })
    const runtimes = await Promise.all([hubBlob(), hubBlob({ remote: true })].map(async (plugin) => {
      const root = await resolveConfig(plugin, "build")
      return readGenerated(root, "nitro", "blob", "runtime.mjs")
    }))

    expect(runtimes[0]).toContain("/drivers/vercel")
    expect(runtimes[1]).toBe(runtimes[0])
  })

  it.each([
    ["inferred cloudflare store", undefined],
    ["explicit cloudflare store", { binding: "TASK_ASSETS", driver: "cloudflare" as const }],
  ])("gives %s a local fs fallback in the dev plugin", async (_label, options) => {
    const root = await resolveConfig(hubBlob(options), "serve", { preset: "cloudflare_module" })
    expect(await readGenerated(root, "nitro", "blob", "plugin.ts")).toContain('"localFallback":{"base":".vitehub/data/blob","driver":"fs"}')
  })

  it("keeps the Nitro files that the dev server loads when nuxt prepare replays the build", async () => {
    const plugin = hubBlob({ bucketName: "app-blob", driver: "cloudflare" }, { presetDriver: true })
    const nitro = { preset: "cloudflare_module" }
    const root = await resolveConfig(plugin, "serve", nitro)
    const read = () => Promise.all(["plugin.ts", "middleware.ts", "runtime.mjs"].map(file => readGenerated(root, "nitro", "blob", file)))
    const development = await read()

    await runConfigResolved(plugin, { build: { outDir: "dist" }, command: "build", nitro, plugins: [{ name: "nitro:main" }], root, [VITEHUB_PREPARE]: true })

    expect(await read()).toEqual(development)
  })

  it("gives the generated dev runtime of a vitehub() R2 store a local fs fallback", async () => {
    const base = await temporaryDirectory("vitehub-blob-dev-fallback-")
    stubEnvs({ BLOB_FS_BASE: base })
    const root = await resolveConfig(hubBlob({ bucketName: "app-blob", driver: "cloudflare" }, { presetDriver: true }), "serve")
    const runtime = await import(pathToFileURL(join(root, ".vitehub", "nitro", "blob", "runtime.mjs")).href) as { blob: import("../src/types.ts").BlobStorage }

    const [error] = await runtime.blob.put("hello.txt", "hello")

    expect(error).toBeUndefined()
    expect(await readFile(join(base, "hello.txt"), "utf8")).toBe("hello")
  })

  it.each([
    [{ remote: true }, "Remote. `vite dev` uses the real store, so writes change real data."],
    [undefined, "Local. `vite dev` uses the `fs` driver in .vitehub/data/blob."],
  ] as const)("shows the development store of %o in inspect", async (options, development) => {
    stubEnvs({ BLOB_READ_WRITE_TOKEN: "secret-token" })
    const plugin = hubBlob(options)
    await resolveConfig(plugin, "serve")
    const [inspector] = plugin.vitehub.inspect!().definitions!

    expect(inspector?.kind).toBe("blob")
    expect(await inspector?.list()).toEqual([{ fields: [{ label: "Development", value: development }], file: "vite.config", name: "default", source: "blob config" }])
  })
})
