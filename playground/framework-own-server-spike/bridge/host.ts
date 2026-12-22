/**
 * Second spike for a framework that owns its server and its build. Nitro stays the outer server.
 * This file has no framework name in it. `sveltekit.ts` and `astro.ts` hold the framework part.
 *
 * - Dev: Nitro runs in the Vite process (`devServer.runner: "self"`) and takes every request first. A catch-all Nitro
 *   route asks the framework for the answer through a continuation that a Connect middleware stored on the Node
 *   request. The framework's own dev middleware answers into a `Response`, and Nitro sends that response as it sends
 *   the response of a framework service in production. Middleware headers, cookies and response wrappers match.
 * - Build: two phases. In phase one the framework builds alone: the ViteHub plugins are switched off in place and
 *   ViteHub server imports stay external. The adapter then calls `buildServer()`: one Vite build with `vitehub()`,
 *   where Nitro bundles the adapter's `{ fetch }` entry as its `ssr` service. Phase two does not load the config file
 *   again, so the framework does not build twice. It takes the alias, `define`, mode, env settings and the user's
 *   `nitro` key from the config that phase one resolved.
 */
import { copyFileSync, existsSync, mkdirSync, readdirSync, writeFileSync } from "node:fs"
import { createRequire } from "node:module"
import { dirname, resolve } from "node:path"
import { pathToFileURL } from "node:url"
import { createBuilder, mergeConfig } from "vite"
import { vitehub } from "vite-hub"
import type { IncomingMessage, ServerResponse } from "node:http"
import type { ConfigEnv, Plugin, PluginOption, ResolvedConfig, UserConfig } from "vite"

type ViteHubOptions = Parameters<typeof vitehub>[0]
type NodeHandler = (req: IncomingMessage, res: ServerResponse) => void
type Continuation = (request: Request) => Promise<Response>
type NitroConfig = { devServer?: { runner?: string }, [key: string]: unknown }
type ConfigWithNitro = UserConfig & { nitro?: NitroConfig }

/** The shared runtime of `vite-hub` reads this plugin name: with it, a runnable dev environment gets Nitro's module instances. */
export const frameworkPluginName = "vite-hub/framework"
const continuationKey = Symbol.for("vite-hub.framework.continue")
const serverImport = /^@?vite-hub\/(?!.*(?:^|\/)(?:vue|client|ui|editor|page)(?:\/|$))[^?#]+$/

async function flatten(option: PluginOption): Promise<Plugin[]> {
  const value = await option
  if (!value) return []
  if (Array.isArray(value)) return (await Promise.all(value.map(flatten))).flat()
  return [value]
}

/** Switches the same plugin objects on or off. Nothing is copied, so a guard that compares plugin objects still works. */
async function gated(option: PluginOption, wanted: (env: ConfigEnv) => boolean): Promise<Plugin[]> {
  const plugins = await flatten(option)
  for (const plugin of plugins) {
    const { apply } = plugin
    plugin.apply = (config, env) => wanted(env) && (typeof apply === "function" ? apply(config, env) : apply === undefined || apply === env.command)
  }
  return plugins
}

/**
 * A prerendered page is kept as `about.html` and as `about/index.html`. Nitro's Node server serves `/about` only from
 * the second, and Cloudflare serves it from the first and redirects to `/about/` when only the folder exists.
 */
function writeBothPageFiles(dir: string): void {
  for (const entry of readdirSync(dir, { recursive: true, withFileTypes: true })) {
    if (!entry.isFile() || !entry.name.endsWith(".html")) continue
    const file = resolve(entry.parentPath, entry.name)
    const twin = entry.name === "index.html" ? `${entry.parentPath}.html` : resolve(file.slice(0, -".html".length), "index.html")
    if (entry.name === "index.html" && entry.parentPath === dir) continue
    if (existsSync(twin)) continue
    mkdirSync(dirname(twin), { recursive: true })
    copyFileSync(file, twin)
  }
}

function runnerDiagnostic(runner: string, source: string): Error {
  return new Error(`[vite-hub] ${source} asks for the Nitro dev runner "${runner}". This framework runs its server code in the Vite process, so ViteHub must run Nitro there too, with the "self" runner. Remove that setting. Cloudflare bindings in dev come from the local drivers of ViteHub, not from Miniflare. Use \`wrangler dev\` on the build output to run the app in workerd.`)
}

export interface FrameworkHost {
  /**
   * The ViteHub plugins for the framework's Vite config. `dev: false` is for a dev server that the framework starts
   * inside a build. `service: true` is for a framework whose `ssr` environment has an entry that Nitro serves in dev.
   */
  plugins: (input?: { dev?: boolean, service?: boolean }) => PluginOption
  /** The root of the app, known when Vite resolved the config. */
  root: () => string
  /** Phase two. `entry` is a file that exports `{ fetch }`. */
  buildServer: (input: { entry: string, publicDir: string }) => Promise<void>
}

export function frameworkHost(options: ViteHubOptions = {}): FrameworkHost {
  let resolved: ResolvedConfig | undefined

  /** Dev and phase one. */
  function framework(dev: boolean, service: boolean): Plugin {
    return {
      name: frameworkPluginName,
      enforce: "pre",
      config(config: ConfigWithNitro, env) {
        if (env.command !== "serve" || !dev) return
        const asked = config.nitro?.devServer?.runner
        if (asked && asked !== "self") throw runnerDiagnostic(asked, "`nitro.devServer.runner` in the Vite config")
        if (process.env.NITRO_DEV_RUNNER && process.env.NITRO_DEV_RUNNER !== "self") throw runnerDiagnostic(process.env.NITRO_DEV_RUNNER, "The `NITRO_DEV_RUNNER` environment variable")
        const handler = resolve(config.root ?? process.cwd(), ".vitehub/framework/pass.ts")
        mkdirSync(dirname(handler), { recursive: true })
        writeFileSync(handler, (service ? [
          `import { defineHandler } from "nitro/h3"`,
          `import { fetchViteEnv } from "nitro/vite/runtime"`,
          ``,
          `const key = Symbol.for("vite-hub.framework.continue")`,
          ``,
          `// Nitro serves the framework's \`ssr\` entry as a service, in dev as in production. The framework's own dev`,
          `// middleware only has the pages that the service leaves out, such as prerendered pages. Those are GET requests,`,
          `// so a request with a body goes to the service with its body unread.`,
          `export default defineHandler(async (event) => {`,
          `  const next = event.runtime?.node?.req?.[key]`,
          `  if (next && (event.req.method === "GET" || event.req.method === "HEAD")) {`,
          `    const answer = await next(event.req)`,
          `    if (answer.status !== 404) return answer`,
          `  }`,
          `  return fetchViteEnv("ssr", event.req)`,
          `})`,
          ``,
        ] : [
          `import { defineHandler } from "nitro/h3"`,
          ``,
          `const key = Symbol.for("vite-hub.framework.continue")`,
          ``,
          `// The framework answers what no Nitro route answers. The continuation runs the framework's own dev middleware.`,
          `export default defineHandler(event => event.runtime?.node?.req?.[key]?.(event.req) ?? new Response(null, { status: 404 }))`,
          ``,
        ]).join("\n"))
        return { nitro: { devServer: { runner: "self" }, handlers: [{ route: "/**", handler }] } } as UserConfig
      },
      configResolved(config) {
        resolved = config
      },
      // Phase one: Nitro bundles these imports one time in phase two, so the framework output must not hold a copy.
      resolveId: {
        order: "pre",
        handler(id) {
          if (this.environment.mode === "build" && this.environment.config.consumer === "server" && serverImport.test(id)) return { id, external: true }
        },
      },
      async configureServer(server) {
        if (!dev) return
        const nitroRequire = createRequire(createRequire(resolve(server.config.root, "package.json")).resolve("nitro/package.json"))
        const { fetchNodeHandler }: { fetchNodeHandler: (handler: NodeHandler, request: Request) => Promise<Response> } = await import(pathToFileURL(nitroRequire.resolve("srvx/node")).href)
        const rest: NodeHandler = (req, res) => {
          // Nitro's dev middleware calls `next()` for a request that carries its own flag, so the rest of the stack answers.
          Reflect.set(req, "_nitroHandled", true)
          server.middlewares(req, res)
        }
        const answer: Continuation = (request) => {
          const { method, headers, body } = request
          // A request without Node objects: srvx then gives the framework a Node pair of its own and returns its answer as a `Response`.
          return fetchNodeHandler(rest, new Request(request.url, { method, headers, body, duplex: "half" } as RequestInit))
        }
        server.middlewares.use((req, _res, next) => {
          Reflect.set(req, continuationKey, answer)
          next()
        })
      },
    } as Plugin
  }

  return {
    plugins: ({ dev = true, service = false } = {}) => [framework(dev, service), gated(vitehub(options), env => env.command === "serve" && dev)],
    root: () => resolved?.root ?? process.cwd(),
    async buildServer(input) {
      if (!resolved) throw new Error("[vite-hub] The framework build did not resolve a Vite config before it called the ViteHub adapter.")
      writeBothPageFiles(input.publicDir)
      const user = resolved as ResolvedConfig & { nitro?: NitroConfig }
      const nitro = mergeConfig(user.nitro ?? {}, {
        services: { ssr: { entry: input.entry } },
        publicAssets: [{ dir: input.publicDir, baseURL: "/" }],
      })
      const builder = await createBuilder({
        root: resolved.root,
        configFile: false,
        mode: resolved.mode,
        envDir: resolved.envDir,
        envPrefix: resolved.envPrefix,
        resolve: { alias: resolved.resolve.alias },
        define: resolved.define,
        plugins: [vitehub(options)],
        nitro,
      } as UserConfig)
      await builder.buildApp()
    },
  }
}
