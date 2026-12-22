/**
 * Second spike for a framework that owns its server and its build. Nitro stays the outer server.
 * This file has no framework name in it. `sveltekit.ts` and `astro.ts` hold the framework part.
 *
 * - Dev (this file): Nitro runs in the Vite process (`devServer.runner: "self"`) and takes every request first. A
 *   catch-all Nitro route asks the framework for the answer through a continuation that a Connect middleware stored on
 *   the Node request. The framework's own dev middleware answers into a `Response`, and Nitro sends that response as it
 *   sends the response of a framework service in production. Middleware headers, cookies and response wrappers match.
 * - Build: `packages/vite-hub/src/internal/framework-host.ts`. It has no public entry yet, so this file loads the
 *   built module by path from the installed `vite-hub` package.
 */
import { mkdirSync, writeFileSync } from "node:fs"
import { createRequire } from "node:module"
import { dirname, resolve } from "node:path"
import { pathToFileURL } from "node:url"
import type { IncomingMessage, ServerResponse } from "node:http"
import type { Plugin, PluginOption, UserConfig } from "vite"
import type * as BuildHalf from "../../../packages/vite-hub/src/internal/framework-host.ts"

const { frameworkBuild }: typeof BuildHalf = await import(new URL("../node_modules/vite-hub/dist/internal/framework-host.js", import.meta.url).href)

type ViteHubOptions = Parameters<typeof frameworkBuild>[0]
type NodeHandler = (req: IncomingMessage, res: ServerResponse) => void
type Continuation = (request: Request) => Promise<Response>
type NitroConfig = { devServer?: { runner?: string }, [key: string]: unknown }
type ConfigWithNitro = UserConfig & { nitro?: NitroConfig }

/** The shared runtime of `vite-hub` reads this plugin name: with it, a runnable dev environment gets Nitro's module instances. */
export const frameworkPluginName = "vite-hub/framework"
const continuationKey = Symbol.for("vite-hub.framework.continue")

function runnerDiagnostic(runner: string, source: string): Error {
  return new Error(`[vite-hub] ${source} asks for the Nitro dev runner "${runner}". This framework runs its server code in the Vite process, so ViteHub must run Nitro there too, with the "self" runner. Remove that setting. Cloudflare bindings in dev come from the local drivers of ViteHub, not from Miniflare. Use \`wrangler dev\` on the build output to run the app in workerd.`)
}

export interface FrameworkHost extends Omit<BuildHalf.FrameworkBuild, "plugins"> {
  /**
   * The ViteHub plugins for the framework's Vite config. `dev: false` is for a dev server that the framework starts
   * inside a build. `service: true` is for a framework whose `ssr` environment has an entry that Nitro serves in dev.
   */
  plugins: (input?: { dev?: boolean, service?: boolean }) => PluginOption
}

export function frameworkHost(options: ViteHubOptions = {}): FrameworkHost {
  const build = frameworkBuild(options)

  /** Dev only. */
  function framework(dev: boolean, service: boolean): Plugin {
    // SAFETY: the `nitro` key in the `config` hook's return is Nitro's augmentation of the Vite config, which this file does not load.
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
        // SAFETY: `nitro` is Nitro's own key in the Vite config, declared by a module augmentation this file does not load.
        return { nitro: { devServer: { runner: "self" }, handlers: [{ route: "/**", handler }] } } as UserConfig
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
          // SAFETY: `duplex` is a field of the Fetch standard that the DOM type of `RequestInit` does not list.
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
    ...build,
    plugins: ({ dev = true, service = false } = {}) => [framework(dev, service), build.plugins({ dev })],
  }
}
