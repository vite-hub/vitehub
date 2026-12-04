import { randomBytes } from "node:crypto"
import { renameSync, rmSync, writeFileSync } from "node:fs"
import { createServer as createHttpServer } from "node:http"
import { pathToFileURL } from "node:url"
import { parentPort, workerData } from "node:worker_threads"

import type { ViteDevServer } from "vite"

const [root, addressFile, runner] = parentPort
  ? [(workerData as { root: string }).root]
  : [process.argv[2]!, process.argv[3]!, Number(process.argv[4])]

async function startVite(): Promise<ViteDevServer> {
  process.env.VITEST ??= "true"
  const [{ createServer }, { loadViteHubCliConfig }] = await Promise.all([import("vite"), import("./cli-config.ts")])
  let created: ViteDevServer | undefined
  await loadViteHubCliConfig(root, "serve", "test", {
    nodeTest: true,
    async resolveViteConfig(inlineConfig, _command, mode) {
      created = await createServer({
        ...inlineConfig,
        appType: "custom",
        mode,
        logLevel: inlineConfig.logLevel ?? "warn",
        server: { ...inlineConfig.server, hmr: false, middlewareMode: true, watch: null, ws: false },
      })
      return created.config
    },
  })
  // SAFETY: loadViteHubCliConfig calls resolveViteConfig once before it returns.
  return created!
}

const vite = startVite()
vite.catch(() => {})

async function answer(url: URL): Promise<unknown> {
  const { environments, config } = await vite
  if (url.pathname.endsWith("/setup")) {
    // SAFETY: Vitest's `test` options are not part of Vite's config type. The ViteHub plugins add `setupFiles` to it.
    const setupFiles = (config as { test?: { setupFiles?: string | string[] } }).test?.setupFiles ?? []
    return [setupFiles].flat().map(file => pathToFileURL(file).href)
  }
  if (url.pathname.endsWith("/resolve")) {
    const resolved = await environments.ssr.pluginContainer.resolveId(url.searchParams.get("specifier")!, url.searchParams.get("importer") ?? undefined)
    return resolved && !resolved.external ? resolved.id : null
  }
  const loaded = await environments.ssr.pluginContainer.load(url.searchParams.get("id")!)
  return typeof loaded === "string" ? loaded : loaded?.code ?? null
}

const token = randomBytes(16).toString("hex")
const http = createHttpServer((request, response) => {
  const url = new URL(request.url ?? "/", "http://localhost")
  if (!url.pathname.startsWith(`/${token}/`)) {
    response.writeHead(404).end()
    return
  }
  answer(url).then(
    value => response.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify(value)),
    (error: unknown) => response.writeHead(500, { "content-type": "text/plain" }).end(error instanceof Error ? error.stack ?? error.message : String(error)),
  )
})
http.listen(0, "127.0.0.1", () => {
  const address = http.address()
  // SAFETY: A TCP server that listens has an AddressInfo address.
  const url = `http://127.0.0.1:${(address as { port: number }).port}/${token}`
  if (parentPort) {
    parentPort.postMessage(url)
    return
  }
  writeFileSync(`${addressFile}.tmp`, url)
  renameSync(`${addressFile}.tmp`, addressFile!)
  setInterval(() => {
    try {
      process.kill(runner!, 0)
    }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code === "EPERM") return
      rmSync(addressFile!, { force: true })
      rmSync(`${addressFile}.lock`, { force: true })
      process.exit(0)
    }
  }, 1000)
})
