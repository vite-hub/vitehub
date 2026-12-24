import { mkdir, symlink, writeFile } from "node:fs/promises"
import { join, resolve } from "node:path"

import { createServer, isRunnableDevEnvironment, type Plugin } from "vite"
import { describe, expect, it, onTestFinished, vi } from "vitest"

import { frameworkHost } from "../src/internal/framework-host.ts"
import { vitehub as wakuVitehub } from "../src/internal/framework-waku.ts"
import { tempDir } from "./support/slice-b/temp-dir.ts"

const options = { agent: false, console: false, database: false, env: false, host: "node", kv: true } as const

const pinned = {
  nitroHandled: "Nitro's dev middleware must pass a request whose Node `req._nitroHandled` is set. If it does not, the continuation enters Nitro again.",
  nodeRequest: "`event.runtime.node.req` must be the Node request in dev with the `self` runner. The pass handler reads the continuation from it.",
  fetchNodeHandler: "`fetchNodeHandler` of srvx must return the framework's answer as a `Response` and keep each `set-cookie` header apart.",
  requestBody: "`fetchNodeHandler` of srvx must give the framework's middleware the body of the request.",
  stagedHeaders: "h3 must add the headers that a Nitro middleware set to a `Response` that a handler returns, and leave them out from status 400 on.",
  assetRequests: "A request that looks like an asset must still reach a `/**` Nitro handler with the `self` runner.",
  fetchViteEnv: "`fetchViteEnv(\"ssr\", request)` of `nitro/vite/runtime` must answer from the framework's `ssr` environment in dev.",
  serviceOfInput: "Nitro must make a service only of an environment that has a build input when its `configEnvironment` hook runs. The dev plugin hides the input from that hook, so the framework's server environment keeps its module runner.",
  runnerImport: "Nitro's dev worker must import for its environments through `globalThis.__nitro_vite_envs__[name].runner.import`. The dev plugin sends an import for the `nitro` environment there when a framework's plugin has set `__VITE_ENVIRONMENT_RUNNER_IMPORT__` too.",
  registry: "Nitro's dev worker must keep its environments by name in `globalThis.__nitro_vite_envs__`. A config edit makes a new Vite server before the old one closes. The dev plugin closes the old `nitro` environment and empties that list, so the new server does not run on the old module instances.",
}

const standIn = (answers: Record<string, (body: string) => { cookies?: string[], text: string }>): Plugin => ({
  name: "stand-in-framework",
  configureServer: server => () => {
    server.middlewares.use(async (req, res, next) => {
      const answer = answers[`${req.method} ${req.url}`]
      if (!answer) return next()
      const chunks: Buffer[] = []
      for await (const chunk of req) chunks.push(chunk)
      const body = Buffer.concat(chunks).toString()
      const { cookies, text } = answer(body)
      if (cookies) res.setHeader("set-cookie", cookies)
      res.end(text)
    })
  },
})

async function app(): Promise<string> {
  const root = await tempDir(".framework-dev-", import.meta.dirname)
  await mkdir(join(root, "server/api"), { recursive: true })
  await mkdir(join(root, "server/middleware"))
  await mkdir(join(root, "app"))
  await symlink(resolve(import.meta.dirname, "../../../node_modules"), join(root, "node_modules"), "dir")
  await writeFile(join(root, "package.json"), '{"private":true,"type":"module"}\n')
  await writeFile(join(root, "server/middleware/mark.ts"), `
    import { defineHandler } from "nitro/h3"
    export default defineHandler((event) => {
      globalThis.__frameworkDevRuns = (globalThis.__frameworkDevRuns ?? 0) + 1
      event.res.headers.set("x-from-nitro", "yes")
    })
  `)
  await writeFile(join(root, "server/api/boot.get.ts"), `
    import { defineHandler } from "nitro/h3"
    globalThis.__frameworkDevBoots = (globalThis.__frameworkDevBoots ?? 0) + 1
    export default defineHandler(() => ({ boots: globalThis.__frameworkDevBoots }))
  `)
  return root
}

const takesBaseOff = (base: string): Plugin => ({
  name: "stand-in-astro-base",
  configureServer(server) {
    server.middlewares.use((req, res, next) => {
      if (!req.url?.startsWith(`${base}/`)) return res.writeHead(404).end("outside the base")
      req.url = req.url.slice(base.length)
      next()
    })
  },
})

async function dev(root: string, service: boolean, framework: Plugin, base?: string) {
  const server = await createServer({
    appType: "custom", root, configFile: false, logLevel: "silent",
    plugins: [...base ? [takesBaseOff(base)] : [], frameworkHost(options).plugins({ service }), framework],
    server: { host: "127.0.0.1", port: 0, hmr: false, ws: false },
  })
  onTestFinished(() => server.close())
  await server.listen()
  return { server, ask: (path: string, init?: RequestInit) => fetch(new URL(path, server.resolvedUrls?.local[0]), init) }
}

const count = (name: string): number => Reflect.get(globalThis, name) ?? 0

const bootsIn = async (response: Response): Promise<number> => Number(/\d+/.exec(await response.text())?.[0])

describe("vite dev for a framework that owns its server", () => {
  it("answers with the framework inside Nitro's request, as SvelteKit needs it", { timeout: 120_000 }, async () => {
    const root = await app()
    const framework = () => standIn({
      "GET /page": () => ({ cookies: ["a=1; Path=/", "b=2; Path=/"], text: "framework page" }),
      "GET /logo.png": () => ({ text: "framework asset" }),
      "POST /echo": body => ({ text: `framework got ${body}` }),
    })
    const { server, ask } = await dev(root, false, framework())

    const runs = count("__frameworkDevRuns")
    const page = await ask("/page")
    expect(page.status, pinned.nodeRequest).toBe(200)
    expect(await page.text(), pinned.fetchNodeHandler).toBe("framework page")
    expect(count("__frameworkDevRuns") - runs, pinned.nitroHandled).toBe(1)
    expect(page.headers.getSetCookie(), pinned.fetchNodeHandler).toEqual(["a=1; Path=/", "b=2; Path=/"])
    expect(page.headers.get("x-from-nitro"), pinned.stagedHeaders).toBe("yes")

    const missing = await ask("/missing")
    expect(missing.status).toBe(404)
    expect(missing.headers.get("x-from-nitro"), pinned.stagedHeaders).toBeNull()

    const asset = await ask("/logo.png")
    expect([await asset.text(), asset.headers.get("x-from-nitro")], pinned.assetRequests).toEqual(["framework asset", "yes"])

    const echo = await ask("/echo", { method: "POST", body: "a body" })
    expect(await echo.text(), pinned.requestBody).toBe("framework got a body")

    const boots = await bootsIn(await ask("/api/boot"))
    const restarted = await dev(root, false, framework())
    await server.close()
    const again = await restarted.ask("/api/boot")
    expect([again.status, await bootsIn(again)], pinned.registry).toEqual([200, boots + 1])
    expect((await restarted.ask("/page")).status, pinned.registry).toBe(200)
  })

  it("sends the first bytes of a page before the rest", { timeout: 120_000 }, async () => {
    let release!: () => void
    const received = new Promise<void>(resolve => (release = resolve))
    let timedOut = false
    const framework: Plugin = {
      name: "stand-in-framework",
      configureServer: server => () => {
        server.middlewares.use(async (req, res, next) => {
          if (req.url !== "/stream") return next()
          res.write("first-part")
          const timer = setTimeout(() => {
            timedOut = true
            release()
          }, 10_000)
          await received
          clearTimeout(timer)
          res.end("second-part")
        })
      },
    }
    const { ask } = await dev(await app(), false, framework)

    const page = await ask("/stream")
    const reader = page.body!.getReader()
    const first = await reader.read()
    release()
    expect(timedOut, pinned.fetchNodeHandler).toBe(false)
    expect(first.done).toBe(false)
    const decoder = new TextDecoder()
    let body = decoder.decode(first.value)
    for (let chunk = await reader.read(); !chunk.done; chunk = await reader.read()) body += decoder.decode(chunk.value)
    expect(body).toBe("first-partsecond-part")
  })

  it("keeps two cookies on a redirect", { timeout: 120_000 }, async () => {
    const framework: Plugin = {
      name: "stand-in-framework",
      configureServer: server => () => {
        server.middlewares.use((req, res, next) => {
          if (req.url !== "/go") return next()
          res.statusCode = 302
          res.setHeader("location", "/about")
          res.setHeader("set-cookie", ["first=1; Path=/", "second=2; Path=/"])
          res.end()
        })
      },
    }
    const { ask } = await dev(await app(), false, framework)

    const redirect = await ask("/go", { redirect: "manual" })
    expect([redirect.status, redirect.headers.get("location")]).toEqual([302, "/about"])
    expect(redirect.headers.getSetCookie(), pinned.fetchNodeHandler).toEqual(["first=1; Path=/", "second=2; Path=/"])
  })

  it("gives Nitro a request that looks like an asset before a framework middleware that is first", { timeout: 120_000 }, async () => {
    const server = await createServer({
      appType: "custom", root: await app(), configFile: false, logLevel: "silent",
      plugins: [standIn({ "GET /page": () => ({ text: "framework page" }) }), frameworkHost(options).plugins()],
      server: { host: "127.0.0.1", port: 0, hmr: false, ws: false },
    })
    onTestFinished(() => server.close())
    await server.listen()
    const runs = count("__frameworkDevRuns")
    const page = await fetch(new URL("/page", server.resolvedUrls?.local[0]), { headers: { "sec-fetch-dest": "script" } })
    expect([await page.text(), page.headers.get("x-from-nitro"), count("__frameworkDevRuns") - runs], pinned.assetRequests).toEqual(["framework page", "yes", 1])
  })

  it("lets Nitro serve the `ssr` environment and asks the framework first for a GET, as Astro needs it", { timeout: 120_000 }, async () => {
    const root = await app()
    await writeFile(join(root, "app/entry-server.ts"), `
      export default { fetch: async request => new Response("service " + request.method + " " + await request.text()) }
    `)
    const { ask } = await dev(root, true, standIn({
      "GET /static": () => ({ text: "framework static page" }),
      "POST /static": () => ({ text: "framework must not answer a POST" }),
    }))

    const fromFramework = await ask("/static")
    expect([await fromFramework.text(), fromFramework.headers.get("x-from-nitro")], pinned.fetchNodeHandler).toEqual(["framework static page", "yes"])
    expect(await (await ask("/page")).text(), pinned.fetchViteEnv).toBe("service GET ")
    expect(await (await ask("/static", { method: "POST", body: "a body" })).text(), pinned.fetchViteEnv).toBe("service POST a body")
  })

  it("gives the framework's dev middleware the base path back on the continuation, as Astro needs it", { timeout: 120_000 }, async () => {
    const root = await app()
    await writeFile(join(root, "app/entry-server.ts"), `
      export default { fetch: async request => new Response("service " + new URL(request.url).pathname) }
    `)
    const { ask } = await dev(root, true, standIn({ "GET /static": () => ({ text: "framework static page" }) }), "/docs")

    const html = { headers: { accept: "text/html" } }
    expect(await (await ask("/docs/static", html)).text(), "Astro's dev middleware answers 404 to a page request that is outside its base, so the continuation keeps the base.").toBe("framework static page")
    expect(await (await ask("/docs/page", html)).text(), pinned.fetchViteEnv).toBe("service /page")
    expect((await ask("/static", html)).status).toBe(404)
  })

  it("keeps the module runner of a server environment that has a build input, and shares the runner import", { timeout: 120_000 }, async () => {
    const root = await app()
    await writeFile(join(root, "app/rsc.ts"), `export default "from the rsc runner"\n`)
    const input = { index: "/app/rsc.ts" }
    const runnerImport = "__VITE_ENVIRONMENT_RUNNER_IMPORT__"
    const { server, ask } = await dev(root, false, {
      name: "stand-in-framework",
      config: () => ({ environments: { rsc: { build: { rolldownOptions: { input } } } } }),
      configureServer: server => () => {
        Reflect.set(globalThis, runnerImport, async (name: string, id: string) => `the framework imports ${id} in ${name}`)
        server.middlewares.use(async (req, res, next) => {
          if (req.url !== "/rsc") return next()
          const rsc = server.environments.rsc
          res.end(rsc && isRunnableDevEnvironment(rsc) ? (await rsc.runner.import("/app/rsc.ts")).default : "no module runner")
        })
      },
    })

    expect(await (await ask("/rsc")).text(), pinned.serviceOfInput).toBe("from the rsc runner")
    expect(server.config.environments.rsc?.build.rolldownOptions.input).toEqual(input)

    const shared: (name: string, id: string) => Promise<unknown> = Reflect.get(globalThis, runnerImport)
    expect(await shared("rsc", "/app/rsc.ts")).toBe("the framework imports /app/rsc.ts in rsc")
    expect(await shared("nitro", "/app/rsc.ts"), pinned.runnerImport).toMatchObject({ default: "from the rsc runner" })
  })

  it("tells the framework's middleware when the client gives up on a request", { timeout: 120_000 }, async () => {
    let close = (_how: string) => {}
    let enter = () => {}
    const closed = new Promise<string>((resolve) => { close = resolve })
    const entered = new Promise<void>((resolve) => { enter = resolve })
    const { ask } = await dev(await app(), false, {
      name: "stand-in-framework",
      configureServer: server => () => {
        server.middlewares.use((req, res, next) => {
          if (req.url !== "/slow") return next()
          enter()
          res.once("close", () => close("response closed"))
          req.once("close", () => close("request closed"))
        })
      },
    })
    const controller = new AbortController()
    const pending = ask("/slow", { signal: controller.signal }).catch((error: Error) => error.name)
    await entered
    controller.abort()
    expect(await pending).toBe("AbortError")
    expect(await Promise.race([closed, new Promise(resolve => setTimeout(resolve, 3000, "still open"))]), "A framework loader or a streamed page must see the abort.").not.toBe("still open")
  })

  it("gives the framework's middleware the address of the client on the request socket", { timeout: 120_000 }, async () => {
    const { ask } = await dev(await app(), false, {
      name: "stand-in-framework",
      configureServer: server => () => {
        server.middlewares.use((req, res, next) => {
          if (req.url !== "/who") return next()
          res.end(`address:${req.socket.remoteAddress}`)
        })
      },
    })
    const answer = await ask("/who")
    expect(await answer.text(), "A framework such as SvelteKit reads `req.socket.remoteAddress` in dev for `getClientAddress()`.").toMatch(/^address:(::ffff:)?127\.0\.0\.1$|^address:::1$/)
  })

  it("gives Nitro the base path of the app", { timeout: 120_000 }, async () => {
    const baseOf = async (config: { base?: string }, base?: () => string) => {
      const server = await createServer({
        appType: "custom", root: await app(), configFile: false, logLevel: "silent", ...config,
        plugins: [frameworkHost(options).plugins({ base })],
        server: { host: "127.0.0.1", port: 0, hmr: false, ws: false },
      })
      const baseURL = Reflect.get(Reflect.get(server.config, "nitro") ?? {}, "baseURL")
      await server.close()
      return baseURL
    }
    expect(await baseOf({ base: "/docs/" })).toBe("/docs/")
    expect(await baseOf({}, () => "/docs"), "SvelteKit sets the Vite base after the config is read.").toBe("/docs")
    expect(await baseOf({})).toBeUndefined()
  })

  it.each([
    { waku: "/", assets: "/docs/", env: undefined, nitro: { baseURL: "/docs/" }, expected: "/docs/" },
    { waku: "/docs/", assets: "https://cdn.example.com/assets/", env: undefined, nitro: {}, expected: "/docs/" },
    { waku: "/docs/", env: undefined, nitro: {}, expected: "/docs/" },
    { waku: "/", env: "/portal/", nitro: {}, expected: "/portal/" },
    { waku: "/docs/", env: "/portal/", nitro: { baseURL: "/site/" }, expected: "/site/" },
  ])("serves Waku and Nitro under $expected", { timeout: 120_000 }, async ({ waku, assets, env, nitro, expected }) => {
    vi.stubEnv("NITRO_APP_BASE_URL", env)
    onTestFinished(() => { vi.unstubAllEnvs() })
    const key = "import.meta.env.WAKU_CONFIG_BASE_PATH"
    const server = await createServer({
      appType: "custom", root: await app(), configFile: false, logLevel: "silent", nitro,
      plugins: [
        wakuVitehub(options),
        { name: "waku:vite-plugins:environments", config: () => ({ base: assets ?? waku, define: { [key]: JSON.stringify(waku) } }) },
        standIn({ "GET /page": () => ({ text: "page" }) }),
      ],
      server: { host: "127.0.0.1", port: 0, hmr: false, ws: false },
    })
    onTestFinished(() => server.close())
    await server.listen()
    expect(server.config.nitro?.baseURL).toBe(expected)
    expect(server.config.base).toBe(expected)
    expect(server.config.define?.[key]).toBe(JSON.stringify(expected))
    const page = await fetch(new URL(`${expected}page`, server.resolvedUrls?.local[0]))
    expect(page.headers.get("x-from-nitro")).toBe("yes")
    expect(await page.text()).toBe("page")
  })

  it("stops a second dev server of another app in one process, and lets the same app restart", { timeout: 120_000 }, async () => {
    const first = await app()
    const second = await app()
    const a = await dev(first, false, standIn({}))
    await expect(dev(second, false, standIn({})), pinned.registry).rejects.toMatchObject({ code: "VITE_HUB_FRAMEWORK_DEV_ONE_SERVER" })
    expect((await a.ask("/api/boot")).status, "The refused server must not close the Nitro of the first.").toBe(200)

    await a.server.close()
    const again = await dev(second, false, standIn({}))
    expect((await again.ask("/api/boot")).status, "A closed server frees the process for another app.").toBe(200)
  })

  it.each([
    { from: "the Vite config", nitro: { devServer: { runner: "node-worker" } }, env: undefined },
    { from: "NITRO_DEV_RUNNER", nitro: {}, env: "miniflare" },
  ] as const)("stops when $from asks for another dev runner", async ({ nitro, env }) => {
    vi.stubEnv("NITRO_DEV_RUNNER", env)
    onTestFinished(() => { vi.unstubAllEnvs() })
    const start = createServer({ root: await app(), configFile: false, logLevel: "silent", nitro, plugins: [frameworkHost(options).plugins()] })
    await expect(start).rejects.toMatchObject({ code: "VITE_HUB_FRAMEWORK_DEV_RUNNER", message: expect.stringContaining(env ?? "node-worker") })
  })
})
