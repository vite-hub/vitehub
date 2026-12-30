/*
 * The dev half of the host for a framework that owns its server, such as SvelteKit or Astro. In `vite dev` Nitro is
 * the outer server, as it is in a build, and the framework answers inside Nitro's request.
 *
 * - The plugin has the name that the shared runtime reads, so the framework's runnable environment gets the module
 *   instances of the `nitro` environment. Nitro must run in the Vite process, so the plugin sets the `self` dev runner.
 *   Another runner in the Vite config or in `NITRO_DEV_RUNNER` stops dev with `VITE_HUB_FRAMEWORK_DEV_RUNNER`.
 * - The plugin writes a catch-all Nitro handler to `.vitehub/framework/pass.ts`. Nitro takes every request first.
 *   What no Nitro route answers reaches that handler, which calls the continuation that a Connect middleware of the
 *   plugin put on the Node request.
 * - The continuation runs Vite's middleware stack, with the framework's own dev middleware, on a Node request and
 *   response that srvx makes for it, and returns a `Response`. Nitro sends it as it sends the response of a service in
 *   a build, so middleware headers and cookies match. Nothing on the real Node response is patched.
 * - Nitro's dev middleware passes a request that has `_nitroHandled` to the next middleware. The continuation sets it
 *   on its own request. A GET that looks like an asset request does not have it after Vite's own middlewares: the
 *   plugin's first middleware there gives it to Nitro, so each request reaches the framework through Nitro.
 * - A config edit makes a new Vite server before it closes the old one, and Nitro's dev worker keeps its environments
 *   by name. The plugin closes the old `nitro` environment first and empties that list.
 * - The plugin copies the base path of the app to `nitro.baseURL`, so Nitro serves its routes below it. It is the Vite
 *   `base`, or what the framework's `base` function tells when the framework sets Vite's later.
 * - Nitro makes a service without a module runner of each environment that has a build input. Without `service` the
 *   plugins hide each build input from Nitro's `configEnvironment` hook and put it back after it.
 * - Nitro's dev worker and a plugin of the framework can both define `__VITE_ENVIRONMENT_RUNNER_IMPORT__`. The plugin
 *   makes it an accessor: Nitro's environments import through their runner, the rest through the function set last.
 * - `service: true` is for a framework whose `ssr` environment has a fetch entry that Nitro serves, as Astro's has. The
 *   continuation then answers only GET and HEAD requests that the framework's dev middleware knows, such as prerendered
 *   pages, with the URL as it came in, as Astro's middleware takes the base off. The service answers the rest, body unread.
 * The module relies on undocumented behaviour of Nitro, h3 and srvx. `test/framework-dev.test.ts` names each one and
 * fails when an upgrade changes it. The module has no framework name and no build part.
 */
import { mkdirSync, writeFileSync } from "node:fs"
import type { IncomingMessage, ServerResponse } from "node:http"
import { dirname, resolve } from "node:path"

import { fetchNodeHandler } from "srvx/node"
import type { Connect, EnvironmentOptions, Plugin, UserConfig } from "vite"

import { viteHubErrorDiagnostics } from "../error-diagnostics.ts"
import { frameworkPluginName } from "./shared-runtime.ts"

const continuationKey = "vite-hub.framework.continue"

const passToFramework = [
  `import { defineHandler } from "nitro/h3"`,
  ``,
  `const key = Symbol.for(${JSON.stringify(continuationKey)})`,
  ``,
  `export default defineHandler(event => event.runtime?.node?.req?.[key]?.(event.req) ?? new Response(null, { status: 404 }))`,
  ``,
].join("\n")

const passToService = [
  `import { defineHandler } from "nitro/h3"`,
  `import { fetchViteEnv } from "nitro/vite/runtime"`,
  ``,
  `const key = Symbol.for(${JSON.stringify(continuationKey)})`,
  ``,
  `export default defineHandler(async (event) => {`,
  `  const next = event.runtime?.node?.req?.[key]`,
  `  if (next && (event.req.method === "GET" || event.req.method === "HEAD")) {`,
  `    const answer = await next(event.req)`,
  `    if (answer.status !== 404) return answer`,
  `  }`,
  `  return fetchViteEnv("ssr", event.req)`,
  `})`,
  ``,
].join("\n")

const nitroOfRoot = new Map<string, { close: () => Promise<void> }>()

const runnerImportKey = "__VITE_ENVIRONMENT_RUNNER_IMPORT__"

function nitroWorkerEnvironment(name: string): unknown {
  const registered: unknown = Reflect.get(globalThis, "__nitro_vite_envs__")
  return registered && typeof registered === "object" ? Reflect.get(registered, name) : undefined
}

function shareRunnerImport(): void {
  const current = Object.getOwnPropertyDescriptor(globalThis, runnerImportKey)
  if (current?.get) return
  let lastSet: unknown = current?.value
  const runnerImport = async (name: string, id: string): Promise<unknown> => {
    const environment = nitroWorkerEnvironment(name)
    const runner: unknown = environment && typeof environment === "object" ? Reflect.get(environment, "runner") : undefined
    const load: unknown = runner && typeof runner === "object" ? Reflect.get(runner, "import") : undefined
    if (typeof load === "function") return Reflect.apply(load, runner, [id])
    if (typeof lastSet === "function") return Reflect.apply(lastSet, globalThis, [name, id])
    throw viteHubErrorDiagnostics.VITE_HUB_FRAMEWORK_DEV_NO_ENVIRONMENT({ name, id })
  }
  Object.defineProperty(globalThis, runnerImportKey, {
    configurable: true,
    get: () => runnerImport,
    set: (value: unknown) => {
      lastSet = value
    },
  })
}

export type FrameworkBase = (config: UserConfig) => string | undefined | Promise<string | undefined>

const inputKeys = ["rolldownOptions", "rollupOptions"] as const
type BuildInput = NonNullable<NonNullable<EnvironmentOptions["build"]>["rolldownOptions"]>["input"]

export function frameworkDevPlugin({ base, service = false }: { base?: FrameworkBase, service?: boolean } = {}): Plugin[] {
  const hidden = new Map<string, Map<typeof inputKeys[number], BuildInput>>()
  let root = ""
  let mine: { close: () => Promise<void> } | undefined
  const main: Plugin = {
    name: frameworkPluginName,
    apply: "serve",
    enforce: "pre",
    async config(config) {
      const asked = config.nitro?.devServer?.runner
      if (asked && asked !== "self") throw viteHubErrorDiagnostics.VITE_HUB_FRAMEWORK_DEV_RUNNER({ runner: asked, source: "`nitro.devServer.runner` in the Vite config" })
      const fromEnv = process.env.NITRO_DEV_RUNNER
      if (fromEnv && fromEnv !== "self") throw viteHubErrorDiagnostics.VITE_HUB_FRAMEWORK_DEV_RUNNER({ runner: fromEnv, source: "The `NITRO_DEV_RUNNER` environment variable" })
      const handler = resolve(config.root ?? process.cwd(), ".vitehub/framework/pass.ts")
      mkdirSync(dirname(handler), { recursive: true })
      writeFileSync(handler, service ? passToService : passToFramework)
      const appBase = await base?.(config) ?? config.base
      return { nitro: { devServer: { runner: "self" }, handlers: [{ route: "/**", handler }], ...appBase && appBase !== "/" && !config.nitro?.baseURL ? { baseURL: appBase } : {} } }
    },
    async configResolved(config) {
      const otherRoot = [...nitroOfRoot.keys()].find(other => other !== config.root)
      if (otherRoot) throw viteHubErrorDiagnostics.VITE_HUB_FRAMEWORK_DEV_ONE_SERVER({ root: config.root, other: otherRoot })
      await nitroOfRoot.get(config.root)?.close()
      nitroOfRoot.delete(config.root)
      const registered: unknown = Reflect.get(globalThis, "__nitro_vite_envs__")
      if (registered && typeof registered === "object") for (const name of Object.keys(registered)) Reflect.set(registered, name, undefined)
    },
    buildEnd() {
      if (nitroOfRoot.get(root) === mine) nitroOfRoot.delete(root)
    },
    configureServer(server) {
      shareRunnerImport()
      root = server.config.root
      mine = server.environments.nitro
      nitroOfRoot.set(root, mine)
      const answer = (request: Request, original: string | undefined) => {
        const { url, method, headers, body, signal } = request
        const ip: unknown = Reflect.get(request, "ip")
        const rest = (req: IncomingMessage, res: ServerResponse) => {
          Reflect.set(req, "_nitroHandled", true)
          if (service && original) req.url = original
          if (typeof ip === "string") Reflect.set(req.socket, "remoteAddress", ip)
          server.middlewares(req, res)
        }
        return fetchNodeHandler(rest, new Request(url, { method, headers, body, signal, duplex: "half" }))
      }
      server.middlewares.use((req, _res, next) => {
        Reflect.set(req, Symbol.for(continuationKey), (request: Request) => answer(request, req.originalUrl))
        next()
      })
      return () => server.middlewares.use((req, res, next) => {
        if (Reflect.get(req, "_nitroHandled")) return next()
        const nitro = server.middlewares.stack.find(layer => typeof layer.handle === "function" && layer.handle.name === "nitroDevMiddleware")
        if (typeof nitro?.handle !== "function") return next(new Error("Nitro's dev middleware is not in the Vite server."))
        Reflect.deleteProperty(req, "_nitroAssetCheck")
        // SAFETY: the middleware that Nitro adds takes a request, a response and a continuation.
        ;(nitro.handle as Connect.NextHandleFunction)(req, res, next)
      })
    },
  }
  if (service) return [main]
  main.configEnvironment = {
    order: "pre",
    handler(name, config) {
      if (name === "client" || name === "nitro" || !config.build) return
      const inputs = new Map<typeof inputKeys[number], BuildInput>()
      hidden.set(name, inputs)
      for (const key of inputKeys) {
        const options = config.build[key]
        if (options?.input === undefined) continue
        inputs.set(key, options.input)
        options.input = undefined
      }
    },
  }
  const putBack: Plugin = {
    name: "vite-hub/framework-inputs",
    apply: "serve",
    configEnvironment: {
      order: "post",
      handler(name, config) {
        for (const [key, input] of hidden.get(name) ?? []) {
          const options = config.build?.[key]
          if (options) options.input = input
        }
      },
    },
  }
  return [main, putBack]
}
