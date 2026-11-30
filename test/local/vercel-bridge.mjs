import { AsyncLocalStorage } from "node:async_hooks"
import { createServer, ServerResponse } from "node:http"
import { existsSync } from "node:fs"
import { readFile, realpath, stat } from "node:fs/promises"
import { pathToFileURL } from "node:url"
import { extname, resolve, sep } from "node:path"

const staticContentTypes = new Map([
  [".css", "text/css"],
  [".html", "text/html; charset=utf-8"],
  [".js", "text/javascript"],
  [".json", "application/json"],
  [".mjs", "text/javascript"],
  [".png", "image/png"],
  [".svg", "image/svg+xml"],
  [".woff2", "font/woff2"],
])
const queueFunctionEnv = "VITEHUB_VERCEL_QUEUE_FUNCTION"
let pendingQueueFunctionImport = Promise.resolve()

async function serveStatic(root, path, req, res) {
  if (!root || (req.method !== "GET" && req.method !== "HEAD")) return false
  let pathname
  try {
    pathname = decodeURIComponent(path)
  }
  catch {
    return false
  }
  if (pathname.includes("\0")) return false
  const candidate = resolve(root, `.${pathname}`)
  if (!candidate.startsWith(`${root}${sep}`)) return false

  const asset = await realpath(candidate).catch((error) => {
    if (error.code === "ENOENT" || error.code === "ENOTDIR") return undefined
    throw error
  })
  if (!asset?.startsWith(`${root}${sep}`)) return false
  const info = await stat(asset)
  if (!info.isFile()) return false

  const body = req.method === "HEAD" ? undefined : await readFile(asset)
  res.setHeader("content-type", staticContentTypes.get(extname(candidate)) ?? "application/octet-stream")
  res.setHeader("content-length", body?.length ?? info.size)
  res.end(body)
  return true
}

async function loadFunction(outputDir, funcPath) {
  const entry = resolve(outputDir, "functions", funcPath, "index.mjs")
  if (!existsSync(entry)) throw new Error(`[e2e:local] Missing Vercel function entry: ${entry}`)
  const entryUrl = pathToFileURL(entry).href
  const mod = funcPath.startsWith("api/vitehub/queues/vercel/")
    ? await importQueueFunction(entryUrl, resolve(outputDir, "functions", funcPath, ".vc-config.json"))
    : await import(entryUrl)
  const exported = mod.default ?? mod.handler ?? mod.fetch ?? mod.POST
  const handler = typeof exported?.fetch === "function" ? request => exported.fetch(request) : exported
  if (typeof handler !== "function") {
    throw new Error(`[e2e:local] Vercel function at ${entry} has no callable default/handler/fetch/POST export.`)
  }
  return handler
}

function importQueueFunction(entryUrl, configFile) {
  const pending = pendingQueueFunctionImport.then(async () => {
    const config = JSON.parse(await readFile(configFile, "utf8"))
    const previous = process.env[queueFunctionEnv]
    const consumer = config.environment?.[queueFunctionEnv]
    if (consumer === undefined) delete process.env[queueFunctionEnv]
    else process.env[queueFunctionEnv] = consumer
    try {
      return await import(entryUrl)
    }
    finally {
      if (previous === undefined) delete process.env[queueFunctionEnv]
      else process.env[queueFunctionEnv] = previous
    }
  })
  pendingQueueFunctionImport = pending.then(() => {}, () => {})
  return pending
}

function nodeRequestToWebRequest(req, origin) {
  const url = new URL(req.url, origin)
  const headers = new Headers()
  for (const [key, value] of Object.entries(req.headers)) {
    if (typeof value === "string") headers.set(key, value)
    else if (Array.isArray(value)) for (const item of value) headers.append(key, item)
  }
  const body = req.method === "GET" || req.method === "HEAD" ? undefined : req
  return new Request(url, { body, duplex: body ? "half" : undefined, headers, method: req.method })
}

export async function writeWebResponse(res, response) {
  res.statusCode = response.status
  const cookies = response.headers.getSetCookie()
  if (cookies.length) res.setHeader("set-cookie", cookies)
  response.headers.forEach((value, key) => {
    if (key !== "set-cookie") res.setHeader(key, value)
  })
  if (!response.body) return res.end()
  for await (const chunk of response.body) res.write(chunk)
  res.end()
}

const vercelRequestContextKey = Symbol.for("@vercel/request-context")

function installRequestContext() {
  const existing = globalThis[vercelRequestContextKey]
  if (existing?.storage instanceof AsyncLocalStorage) return existing.storage
  const storage = new AsyncLocalStorage()
  globalThis[vercelRequestContextKey] = { get: () => storage.getStore(), storage }
  return storage
}

export async function createVercelBridge({ outputDir, port, env = {} }) {
  Object.assign(process.env, env)
  const serverHandler = await loadFunction(outputDir, "__server.func")
  const staticDir = resolve(outputDir, "static")
  const staticRoot = existsSync(staticDir) ? await realpath(staticDir) : undefined
  const functionRoutes = []
  const workflowPath = "/.well-known/workflow/v1/flow"
  const workflowFunc = `${workflowPath.slice(1)}.func`
  if (existsSync(resolve(outputDir, "functions", workflowFunc, "index.mjs"))) {
    functionRoutes.push({
      load: () => loadFunction(outputDir, workflowFunc),
      match: path => path === workflowPath,
    })
  }
  const scheduleFuncRoot = resolve(outputDir, "functions/api/vitehub/schedules")
  if (existsSync(scheduleFuncRoot)) {
    functionRoutes.push({
      load: path => loadFunction(outputDir, `${path.slice(1)}.func`),
      match: path => path.startsWith("/api/vitehub/schedules/"),
    })
  }
  const loaded = new Map()

  const server = createServer(async (req, res) => {
    try {
      const path = new URL(req.url, "http://localhost").pathname
      let handler = serverHandler
      const route = functionRoutes.find(candidate => candidate.match(path))
      if (route) {
        if (!loaded.has(path)) loaded.set(path, await route.load(path))
        handler = loaded.get(path)
      }
      else if (await serveStatic(staticRoot, path, req, res)) return
      if (handler.length >= 2) {
        await handler(req, res)
        return
      }
      const result = await handler(nodeRequestToWebRequest(req, `http://127.0.0.1:${port}`))
      if (result instanceof Response) {
        await writeWebResponse(res, result)
        return
      }
      res.statusCode = 204
      res.end()
    }
    catch (error) {
      res.statusCode = 500
      res.end(`[e2e:local] bridge error: ${error instanceof Error ? error.stack : error}`)
    }
  })

  const requestContext = installRequestContext()
  server.on("upgrade", (req, socket, head) => {
    const context = {
      upgradeWebSocket: () => ({ head, req, socket }),
      waitUntil: (promise) => {
        Promise.resolve(promise).catch(() => {})
      },
    }
    requestContext.run(context, async () => {
      try {
        await serverHandler(req, new ServerResponse(req))
      }
      catch (error) {
        console.error("[e2e:local] bridge upgrade error:", error)
        socket.destroy()
      }
    })
  })

  await new Promise((resolvePromise, rejectPromise) => {
    server.once("error", rejectPromise)
    server.listen(port, "127.0.0.1", resolvePromise)
  })

  return {
    close: () => new Promise(resolvePromise => server.close(resolvePromise)),
  }
}
