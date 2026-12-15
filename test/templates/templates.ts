import { spawn } from "node:child_process"
import { createHash, randomBytes } from "node:crypto"
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs"
import { mkdir, readFile, writeFile } from "node:fs/promises"
import { createServer as createHttpServer } from "node:http"
import type { IncomingMessage, ServerResponse } from "node:http"
import { createServer } from "node:net"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { pathToFileURL } from "node:url"

import { array, object, optional, parse, picklist, string } from "valibot"

import { createVercelBridge } from "../local/vercel-bridge.mjs"
import { repoRoot, run, stopProcessGroup } from "../consumer/packed-app.ts"
import { nuxtBuild } from "./nuxt-build.ts"

export const templatesRoot = join(repoRoot, "templates")
export const modes = ["dev", "docker", "cloudflare", "vercel", "url"] as const
export type Mode = typeof modes[number]
export type TemplateFramework = "vite" | "nuxt"

const manifestSchema = object({ description: string(), homeTitle: optional(string()), primitives: array(string()), title: string() })

export const templates = (["nuxt", "vite"] as const satisfies readonly TemplateFramework[])
  .flatMap((framework) => {
    const frameworkDir = join(templatesRoot, framework)
    if (!existsSync(frameworkDir)) return []
    return readdirSync(frameworkDir, { withFileTypes: true })
      .filter(entry => entry.isDirectory())
      .map((entry) => {
        const dir = join(frameworkDir, entry.name)
        const raw: unknown = JSON.parse(readFileSync(join(dir, "template.json"), "utf8"))
        return { dir, framework, name: entry.name, ...parse(manifestSchema, raw) }
      })
  })
  .sort((left, right) => left.name.localeCompare(right.name))

export type Template = typeof templates[number]

const requested = process.env.VITEHUB_TEMPLATE?.split(",").filter(Boolean) ?? []
for (const name of requested) {
  if (!templates.some(template => template.name === name)) throw new Error(`Unknown template "${name}". Use one of: ${templates.map(template => template.name).join(", ")}.`)
}
export const selectedMode: Mode = parse(picklist(modes), process.env.VITEHUB_TEMPLATE_MODE || "dev")
export const selectedTemplates = templates.filter(template => (requested.length === 0 || requested.includes(template.name)))

export const templateEnv: Record<string, Record<string, string>> = {}

const ports: Record<string, number> = { agent: 29642, cms: 29645, dashboard: 29641, jobs: 29643, starter: 29644 }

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

export function vite(template: Template, args: string[], env: NodeJS.ProcessEnv = process.env) {
  const localVite = join(template.dir, "node_modules/.bin/vite")
  if (existsSync(localVite)) return run(localVite, args, template.dir, env)
  return run(join(repoRoot, "node_modules/.bin/vp"), args, template.dir, env)
}

export function typecheckTemplate(template: Template) {
  if (template.framework === "nuxt") return nuxt(template, ["typecheck"])
  return vitehub(template, ["types", "prepare"]).then(() => run(join(template.dir, "node_modules/.bin/tsc"), ["--noEmit"], template.dir))
}

function buildTemplate(template: Template, preset: string) {
  if (template.framework === "nuxt") return nuxtBuild(template.dir, preset)
  return vite(template, ["build"], { ...process.env, NITRO_PRESET: preset })
}

function vitehub(template: Template, args: string[], env: NodeJS.ProcessEnv = process.env) {
  return run(join(template.dir, "node_modules/.bin/vitehub"), args, template.dir, env)
}

const hasDatabase = (template: Template) => existsSync(join(template.dir, "server/databases"))

const placeholderD1Id = "00000000-0000-0000-0000-000000000000"

const placeholderKVId = "00000000000000000000000000000000"

const productionSecret = "vitehub-template-smoke-test-secret-0123456789"
export const dashboardClaimCode = process.env.VITEHUB_TEMPLATE_DASHBOARD_CLAIM_CODE ?? randomBytes(16).toString("hex")
const dashboardClaim = `sha256:${createHash("sha256").update(dashboardClaimCode.toUpperCase()).digest("hex")}`
export const jobsClaimCode = process.env.VITEHUB_TEMPLATE_JOBS_CLAIM_CODE ?? randomBytes(16).toString("hex")
const jobsClaim = `sha256:${createHash("sha256").update(jobsClaimCode.toUpperCase()).digest("hex")}`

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

const redisImage = "redis:8-alpine"
const upstashRestImage = "hiett/serverless-redis-http@sha256:65128347949bca511e448fd7238780d624573d74c22b79155a7563db19e9b678"
const libsqlImage = "ghcr.io/tursodatabase/libsql-server@sha256:6dd3eb276d9d3604e4a48ac4a999a2e267814732d57d7e94c04ba71482333a67"

async function freeHostPort() {
  const server = createServer()
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve))
  const address = server.address()
  await new Promise(resolve => server.close(resolve))
  if (!address || typeof address === "string") throw new Error("The system did not give a free port.")
  return address.port
}

async function startLibsql(name: string) {
  const port = await freeHostPort()
  await run("docker", ["run", "--detach", "--rm", "--name", `${name}-libsql`, "--network", name, "--publish", `127.0.0.1:${port}:8080`, libsqlImage], repoRoot)
  const url = `http://127.0.0.1:${port}`
  const deadline = Date.now() + 60_000
  while ((await fetch(`${url}/health`).catch(() => undefined))?.ok !== true) {
    if (Date.now() > deadline) throw new Error(`The local libSQL server ${url} did not answer in 60 seconds.`)
    await new Promise(resolve => setTimeout(resolve, 500))
  }
  return { TURSO_DATABASE_URL: url }
}

async function startVercelServices(template: Template, port: number, origin: string) {
  const name = `vitehub-template-${template.name}-${port}`
  const token = "local-upstash-token"
  const workflowDataDir = mkdtempSync(join(tmpdir(), `vitehub-${template.name}-workflow-`))
  const stop = async () => {
    await run("docker", ["rm", "--force", `${name}-redis`, `${name}-upstash`, `${name}-libsql`], repoRoot).catch(() => undefined)
    await run("docker", ["network", "rm", name], repoRoot).catch(() => undefined)
    rmSync(workflowDataDir, { force: true, recursive: true })
  }
  await stop()
  try {
    await run("docker", ["network", "create", name], repoRoot)
    const database = hasDatabase(template) ? await startLibsql(name) : {}
    if (!template.primitives.some(id => id === "kv" || id === "workflow")) return { env: database, stop }
    const redisPort = await freeHostPort()
    await run("docker", ["run", "--detach", "--rm", "--name", `${name}-redis`, "--network", name, "--publish", `127.0.0.1:${redisPort}:6379`, redisImage], repoRoot)
    const kvPort = await freeHostPort()
    await run("docker", ["run", "--detach", "--rm", "--name", `${name}-upstash`, "--network", name, "--publish", `127.0.0.1:${kvPort}:80`, "--env", "SRH_MODE=env", "--env", `SRH_TOKEN=${token}`, "--env", `SRH_CONNECTION_STRING=redis://${name}-redis:6379`, upstashRestImage], repoRoot)
    const kvUrl = `http://127.0.0.1:${kvPort}`
    const deadline = Date.now() + 60_000
    while ((await fetch(kvUrl, { body: "[\"PING\"]", headers: { "authorization": `Bearer ${token}`, "content-type": "application/json" }, method: "POST" }).catch(() => undefined))?.ok !== true) {
      if (Date.now() > deadline) throw new Error(`The local Upstash REST endpoint ${kvUrl} did not answer in 60 seconds.`)
      await new Promise(resolve => setTimeout(resolve, 500))
    }
    return {
      env: {
        KV_REST_API_TOKEN: token,
        KV_REST_API_URL: kvUrl,
        REDIS_URL: `redis://127.0.0.1:${redisPort}`,
        ...database,
        WORKFLOW_LOCAL_BASE_URL: origin,
        WORKFLOW_LOCAL_DATA_DIR: workflowDataDir,
        WORKFLOW_TARGET_WORLD: "local",
      },
      stop,
    }
  }
  catch (error) {
    await stop()
    throw error
  }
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
  const isAgent = template.name === "agent"
  const isJobs = template.name === "jobs"
  const claim = isJobs ? jobsClaim : template.name === "dashboard" ? dashboardClaim : undefined
  const productionEnv = { VITEHUB_SECRET: productionSecret, ...claim ? { VITEHUB_ADMIN_CLAIM: claim } : {}, ...templateEnv[template.name] }

  if (mode === "vercel") {
    await buildTemplate(template, "vercel")
    const isStarter = template.name === "starter"
    const services = isJobs || isStarter || template.name === "cms" ? await startVercelServices(template, port, origin) : undefined
    const stopServices = () => services?.stop()
    const defaults = { ...productionEnv, ...services?.env }
    let blob: BlobEmulator | undefined
    const stop = async () => {
      await Promise.all([stopServices(), blob?.close()])
    }
    try {
      if (!isJobs && !isStarter && !(isAgent && process.env.VERCEL_BLOB_API_URL)) blob = await startVercelBlobEmulator()
      if (hasDatabase(template)) await vitehub(template, ["database", "migrate"], { ...process.env, ...defaults })
      const bridge = await createVercelBridge({
        env: { ...defaults, ...blob ? { BLOB_READ_WRITE_TOKEN: "vercel_blob_rw_templates_local", VERCEL_BLOB_API_URL: `${blob.url}/api/blob` } : {} },
        outputDir: join(template.dir, ".vercel/output"),
        port,
      })
      return { logs: () => "", origin, stop: async () => {
        try { await bridge.close() }
        finally { await stop() }
      } }
    }
    catch (error) {
      await stop()
      throw error
    }
  }

  let server: ReturnType<typeof spawnServer>
  if (mode === "dev") {
    if (template.framework === "nuxt") {
      if (hasDatabase(template)) {
        await nuxt(template, ["prepare"])
        await vitehub(template, ["database", "migrate"])
      }
      server = spawnServer(join(template.dir, "node_modules/.bin/nuxt"), ["dev", "--no-fork", "--host", "127.0.0.1", "--port", String(port)], template.dir, productionEnv)
    }
    else {
      const localVite = join(template.dir, "node_modules/.bin/vite")
      const devArgs = ["--host", "127.0.0.1", "--port", String(port), "--strictPort"]
      server = existsSync(localVite)
        ? spawnServer(localVite, devArgs, template.dir, productionEnv)
        : spawnServer(join(repoRoot, "node_modules/.bin/vp"), ["dev", ...devArgs], template.dir, productionEnv)
    }
  }
  else if (mode === "cloudflare") {
    if (hasDatabase(template)) await writePlaceholderProvisionState(template)
    await buildTemplate(template, "cloudflare_module")
    if (hasDatabase(template)) await applyLocalD1Migrations(template)
    server = spawnServer(join(repoRoot, "node_modules/.bin/wrangler"), ["dev", "--config", ".output/server/wrangler.json", "--persist-to", ".wrangler/state", "--ip", "127.0.0.1", "--port", String(port), "--local", "--show-interactive-dev-session=false", ...isJobs ? ["--enable-containers=false"] : [], ...Object.entries(productionEnv).map(([name, value]) => `--var=${name}:${value}`)], template.dir)
  }
  else {
    const image = `vitehub-template-${template.name}:test`
    const container = `vitehub-template-${template.name}-${port}`
    await buildTemplate(template, "node-server")
    await run("docker", ["build", "--tag", image, template.dir], template.dir)
    const volume = !isAgent && hasDatabase(template) ? ["--volume", `${join(template.dir, ".vitehub/data")}:/app/.vitehub/data`] : []
    if (!isAgent && hasDatabase(template)) await vitehub(template, ["database", "migrate"])
    const hostSocket = process.env.DOCKER_HOST?.startsWith("unix://") ? process.env.DOCKER_HOST.slice("unix://".length) : "/var/run/docker.sock"
    const rootlessDockerNeedsRoot = hostSocket === "/var/run/docker.sock" ? [] : ["--user", "root"]
    const sandboxContainersThroughHostDocker = template.primitives.includes("sandbox") ? ["--volume", `${hostSocket}:/var/run/docker.sock`, ...rootlessDockerNeedsRoot] : []
    const network = isAgent || isJobs ? ["--network", "host", "--env", "HOST=127.0.0.1", "--env", `PORT=${port}`] : ["--publish", `127.0.0.1:${port}:3000`]
    const docker = spawnServer("docker", ["run", "--rm", "--name", container, ...network, ...sandboxContainersThroughHostDocker, ...Object.entries(productionEnv).flatMap(([name, value]) => ["--env", `${name}=${value}`]), ...volume, image], template.dir)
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
