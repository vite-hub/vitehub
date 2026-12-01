import { spawn } from "node:child_process"
import { createHash, randomBytes } from "node:crypto"
import { existsSync, readdirSync, readFileSync } from "node:fs"
import { mkdir, readFile, writeFile } from "node:fs/promises"
import { createServer as createHttpServer } from "node:http"
import type { IncomingMessage, ServerResponse } from "node:http"
import { createServer } from "node:net"
import { join } from "node:path"
import { pathToFileURL } from "node:url"

import { array, object, parse, picklist, string } from "valibot"

import { createVercelBridge } from "../local/vercel-bridge.mjs"
import { repoRoot, run, stopProcessGroup } from "../consumer/packed-app.ts"
import { nuxtBuild } from "./nuxt-build.ts"

export const templatesRoot = join(repoRoot, "templates/nuxt")
export const modes = ["dev", "docker", "cloudflare", "vercel", "url"] as const
export type Mode = typeof modes[number]

const manifestSchema = object({ description: string(), primitives: array(string()), title: string() })

export const templates = readdirSync(templatesRoot, { withFileTypes: true })
  .filter(entry => entry.isDirectory())
  .map((entry) => {
    const dir = join(templatesRoot, entry.name)
    return { dir, name: entry.name, ...parse(manifestSchema, JSON.parse(readFileSync(join(dir, "template.json"), "utf8"))) }
  })
  .sort((left, right) => left.name.localeCompare(right.name))

export type Template = typeof templates[number]

const requested = process.env.VITEHUB_TEMPLATE?.split(",").filter(Boolean) ?? []
for (const name of requested) {
  if (!templates.some(template => template.name === name)) throw new Error(`Unknown template "${name}". Use one of: ${templates.map(template => template.name).join(", ")}.`)
}
export const selectedTemplates = templates.filter(template => requested.length === 0 || requested.includes(template.name))
export const selectedMode: Mode = parse(picklist(modes), process.env.VITEHUB_TEMPLATE_MODE || "dev")

export const templateEnv: Record<string, Record<string, string>> = {}

const ports: Record<string, number> = { agent: 29642, dashboard: 29641, jobs: 29643 }

async function portIsFree(port: number) {
  const server = createServer()
  const free = await new Promise<boolean>((resolve) => {
    server.once("error", () => resolve(false))
    server.listen(port, "127.0.0.1", () => resolve(true))
  })
  if (free) await new Promise(resolve => server.close(resolve))
  return free
}

async function waitForFreePort(port: number) {
  for (let attempt = 0; attempt < 50; attempt++) {
    if (await portIsFree(port)) return
    await new Promise(resolve => setTimeout(resolve, 200))
  }
  throw new Error(`Port ${port} is in use. Stop the process that holds it, or pass --port.`)
}

export function nuxt(template: Template, args: string[]) {
  return run(join(template.dir, "node_modules/.bin/nuxt"), args, template.dir, { ...process.env, NUXT_TELEMETRY_DISABLED: "1" })
}

function vitehub(template: Template, args: string[]) {
  return run(join(template.dir, "node_modules/.bin/vitehub"), args, template.dir)
}

const hasDatabase = (template: Template) => existsSync(join(template.dir, "server/databases"))

const placeholderD1Id = "00000000-0000-0000-0000-000000000000"

const placeholderKVId = "00000000000000000000000000000000"

const productionSecret = "vitehub-template-smoke-test-secret-0123456789"
export const dashboardClaimCode = process.env.VITEHUB_TEMPLATE_DASHBOARD_CLAIM_CODE ?? randomBytes(16).toString("hex")
const dashboardClaim = `sha256:${createHash("sha256").update(dashboardClaimCode.toUpperCase()).digest("hex")}`

async function writePlaceholderProvisionState(template: Template) {
  const viteRoot = existsSync(join(template.dir, "app")) ? join(template.dir, "app") : template.dir
  const file = join(viteRoot, ".vitehub/provision.json")
  if (existsSync(file)) return
  const d1 = Object.fromEntries(readdirSync(join(template.dir, "server/databases"))
    .map(entry => entry.replace(/\.ts$/, ""))
    .map(name => [name, placeholderD1Id]))
  await mkdir(join(viteRoot, ".vitehub"), { recursive: true })
  await writeFile(file, `${JSON.stringify({ cloudflare: { d1, kv: { default: placeholderKVId } } }, null, 2)}\n`)
}

async function applyLocalD1Migrations(template: Template) {
  const config = JSON.parse(await readFile(join(template.dir, ".output/server/wrangler.json"), "utf8")) as { d1_databases?: { binding: string }[] }
  for (const { binding } of config.d1_databases ?? []) {
    await run(join(repoRoot, "node_modules/.bin/wrangler"), ["d1", "migrations", "apply", binding, "--local", "--config", ".output/server/wrangler.json", "--persist-to", ".wrangler/state"], template.dir, { ...process.env, CI: "1" })
  }
}

function spawnServer(command: string, args: string[], cwd: string, env: Record<string, string> = {}) {
  const child = spawn(command, args, {
    cwd,
    detached: true,
    env: { ...process.env, ...env, NO_COLOR: "1", NUXT_TELEMETRY_DISABLED: "1" },
    stdio: ["ignore", "pipe", "pipe"],
  })
  let logs = ""
  child.stdout.on("data", chunk => { logs += String(chunk) })
  child.stderr.on("data", chunk => { logs += String(chunk) })
  return {
    exited: () => child.exitCode !== null,
    logs: () => logs,
    stop: () => stopProcessGroup(child.pid!),
  }
}

async function waitForOrigin(origin: string, server: { exited: () => boolean, logs: () => string }) {
  const deadline = Date.now() + 300_000
  while (Date.now() < deadline) {
    if (server.exited()) throw new Error(`The server exited before it served ${origin}.\n${server.logs()}`)
    try {
      const response = await fetch(origin, { signal: AbortSignal.timeout(30_000) })
      if (response.status < 500) return
    }
    catch {
      await new Promise(resolve => setTimeout(resolve, 500))
    }
  }
  throw new Error(`${origin} did not answer in 5 minutes.\n${server.logs()}`)
}

interface BlobEmulator { close: () => Promise<void>, url: string }

async function startVercelBlobEmulator(): Promise<BlobEmulator> {
  const dir = join(repoRoot, "packages/gateways/node_modules/emulate")
  const { main } = parse(object({ main: string() }), JSON.parse(readFileSync(join(dir, "package.json"), "utf8")))
  const { createEmulator } = await import(pathToFileURL(join(dir, main)).href) as { createEmulator: (options: { port: number, service: string }) => Promise<BlobEmulator> }
  const emulator = await createEmulator({ port: 0, service: "vercel" })
  let proxyUrl = ""
  const forward = async (req: IncomingMessage, res: ServerResponse) => {
    const headers = new Headers()
    for (const [key, value] of Object.entries(req.headers)) if (typeof value === "string" && key !== "host") headers.set(key, key === "x-vercel-blob-access" ? "public" : value)
    const body = req.method === "GET" || req.method === "HEAD" ? undefined : Buffer.concat(await Array.fromAsync(req))
    const response = await fetch(new URL(req.url ?? "/", emulator.url), { body, headers, method: req.method })
    const responseHeaders = Object.fromEntries([...response.headers].filter(([key]) => key !== "content-encoding" && key !== "content-length"))
    res.writeHead(response.status, responseHeaders)
    const payload = Buffer.from(await response.arrayBuffer())
    res.end(response.headers.get("content-type")?.includes("json") ? payload.toString("utf8").replaceAll(emulator.url.replace(/\/$/, ""), proxyUrl) : payload)
  }
  const proxy = createHttpServer((req, res) => {
    forward(req, res).catch((error: unknown) => {
      if (!res.headersSent) res.writeHead(502)
      res.end(String(error))
    })
  })
  await new Promise<void>(resolve => proxy.listen(0, "127.0.0.1", resolve))
  const address = proxy.address()
  if (!address || typeof address === "string") throw new Error("The Vercel Blob proxy has no port.")
  proxyUrl = `http://127.0.0.1:${address.port}`
  return {
    close: async () => {
      proxy.closeAllConnections()
      await new Promise(resolve => proxy.close(resolve))
      await emulator.close()
    },
    url: proxyUrl,
  }
}

export interface TemplateServer {
  logs: () => string
  origin: string
  stop: () => Promise<void>
}

function requireDashboardVercelStorage(env: NodeJS.ProcessEnv) {
  const missing = [
    !env.TURSO_DATABASE_URL?.match(/^(https?|libsql|wss?):\/\//) && "TURSO_DATABASE_URL (remote libSQL)",
    !(env.KV_REST_API_URL || env.UPSTASH_REDIS_REST_URL) && "KV_REST_API_URL",
    !(env.KV_REST_API_TOKEN || env.UPSTASH_REDIS_REST_TOKEN) && "KV_REST_API_TOKEN",
  ].filter(Boolean)
  if (missing.length) throw new Error(`Dashboard Vercel smoke needs ${missing.join(", ")}. Use test-only libSQL and Upstash-compatible services.`)
}

export async function startTemplate(template: Template, mode: Mode): Promise<TemplateServer> {
  if (mode === "url") {
    const url = process.env.VITEHUB_TEMPLATE_URL
    if (!url) throw new Error("Mode url needs VITEHUB_TEMPLATE_URL, for example --url https://my-app.example.com.")
    return { logs: () => "", origin: url.replace(/\/$/, ""), stop: async () => {} }
  }

  if (template.name === "dashboard" && mode === "vercel") requireDashboardVercelStorage(process.env)
  const port = Number(process.env.VITEHUB_TEMPLATE_PORT) || ports[template.name] || 29644
  await waitForFreePort(port)
  const origin = `http://127.0.0.1:${port}`

  const env = { VITEHUB_SECRET: productionSecret, ...template.name === "dashboard" ? { VITEHUB_ADMIN_CLAIM: dashboardClaim } : {}, ...templateEnv[template.name] }
  if (mode === "vercel") {
    await nuxtBuild(template.dir, "vercel")
    if (hasDatabase(template)) await vitehub(template, ["database", "migrate"])
    const blob = process.env.VERCEL_BLOB_API_URL && template.name === "agent" ? undefined : await startVercelBlobEmulator()
    const bridge = await createVercelBridge({
      env: { ...blob ? { BLOB_READ_WRITE_TOKEN: "vercel_blob_rw_templates_local", VERCEL_BLOB_API_URL: `${blob.url}/api/blob` } : {}, ...env },
      outputDir: join(template.dir, ".vercel/output"),
      port,
    })
    return { logs: () => "", origin, stop: async () => {
      await bridge.close()
      await blob?.close()
    } }
  }

  let server: ReturnType<typeof spawnServer>
  if (mode === "dev") {
    if (hasDatabase(template)) {
      await nuxt(template, ["prepare"])
      await vitehub(template, ["database", "migrate"])
    }
    server = spawnServer(join(template.dir, "node_modules/.bin/nuxt"), ["dev", "--no-fork", "--host", "127.0.0.1", "--port", String(port)], template.dir, env)
  }
  else if (mode === "cloudflare") {
    if (hasDatabase(template)) await writePlaceholderProvisionState(template)
    await nuxtBuild(template.dir, "cloudflare_module")
    if (hasDatabase(template)) await applyLocalD1Migrations(template)
    server = spawnServer(join(repoRoot, "node_modules/.bin/wrangler"), ["dev", "--config", ".output/server/wrangler.json", "--persist-to", ".wrangler/state", "--ip", "127.0.0.1", "--port", String(port), "--local", ...Object.entries(env).flatMap(([name, value]) => ["--var", `${name}:${value}`]), "--show-interactive-dev-session=false"], template.dir)
  }
  else {
    const image = `vitehub-template-${template.name}:test`
    const container = `vitehub-template-${template.name}-${port}`
    await nuxtBuild(template.dir, "node-server")
    await run("docker", ["build", "--tag", image, template.dir], template.dir)
    const isAgent = template.name === "agent"
    const volume = !isAgent && hasDatabase(template) ? ["--volume", `${join(template.dir, ".vitehub/data")}:/app/.vitehub/data`] : []
    if (!isAgent && hasDatabase(template)) await vitehub(template, ["database", "migrate"])
    const network = isAgent ? ["--network", "host", "--env", "HOST=127.0.0.1", "--env", `PORT=${port}`] : ["--publish", `127.0.0.1:${port}:3000`]
    const docker = spawnServer("docker", ["run", "--rm", "--name", container, ...network, ...Object.entries(env).flatMap(([name, value]) => ["--env", `${name}=${value}`]), ...volume, image], template.dir)
    server = { ...docker, stop: async () => {
      await run("docker", ["rm", "--force", container], template.dir).catch(() => undefined)
      await docker.stop()
      await waitForFreePort(port)
    } }
  }

  try {
    await waitForOrigin(origin, server)
  }
  catch (error) {
    await server.stop()
    throw error
  }
  return { logs: server.logs, origin, stop: server.stop }
}
