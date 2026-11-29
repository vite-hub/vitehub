import { spawn } from "node:child_process"
import { createHash, randomBytes } from "node:crypto"
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs"
import { mkdir, readFile, writeFile } from "node:fs/promises"
import { createServer } from "node:net"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { array, object, parse, picklist, string } from "valibot"

import { createVercelBridge } from "../local/vercel-bridge.mjs"
import { repoRoot, run, stopProcessGroup } from "../consumer/packed-app.ts"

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
export const selectedMode: Mode = parse(picklist(modes), process.env.VITEHUB_TEMPLATE_MODE || "dev")
export const selectedTemplates = templates.filter(template => (requested.length === 0 || requested.includes(template.name)))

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

export function nuxt(template: Template, args: string[], preset?: string) {
  return run(join(template.dir, "node_modules/.bin/nuxt"), args, template.dir, {
    ...process.env,
    NUXT_TELEMETRY_DISABLED: "1",
    ...(preset ? { NITRO_PRESET: preset } : {}),
  })
}

function vitehub(template: Template, args: string[]) {
  return run(join(template.dir, "node_modules/.bin/vitehub"), args, template.dir)
}

const hasDatabase = (template: Template) => existsSync(join(template.dir, "server/databases"))

const placeholderD1Id = "00000000-0000-0000-0000-000000000000"

const placeholderKVId = "00000000000000000000000000000000"

const productionSecret = "vitehub-template-smoke-test-secret-0123456789"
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
    const redisPort = await freeHostPort()
    await run("docker", ["run", "--detach", "--rm", "--name", `${name}-redis`, "--network", name, "--publish", `127.0.0.1:${redisPort}:6379`, redisImage], repoRoot)
    const kvPort = await freeHostPort()
    await run("docker", ["run", "--detach", "--rm", "--name", `${name}-upstash`, "--network", name, "--publish", `127.0.0.1:${kvPort}:80`, "--env", "SRH_MODE=env", "--env", `SRH_TOKEN=${token}`, "--env", `SRH_CONNECTION_STRING=redis://${name}-redis:6379`, upstashRestImage], repoRoot)
    const kvUrl = `http://127.0.0.1:${kvPort}`
    const database = hasDatabase(template) ? await startLibsql(name) : {}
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

export interface TemplateServer {
  logs: () => string
  origin: string
  stop: () => Promise<void>
}

export async function startTemplate(template: Template, mode: Mode): Promise<TemplateServer> {
  if (mode === "url") {
    const url = process.env.VITEHUB_TEMPLATE_URL
    if (!url) throw new Error("Mode url needs VITEHUB_TEMPLATE_URL, for example --url https://my-app.example.com.")
    return { logs: () => "", origin: url.replace(/\/$/, ""), stop: async () => {} }
  }

  const port = Number(process.env.VITEHUB_TEMPLATE_PORT) || ports[template.name] || 29644
  await waitForFreePort(port)
  const origin = `http://127.0.0.1:${port}`
  const claim = template.name === "jobs" ? { VITEHUB_ADMIN_CLAIM: jobsClaim } : {}
  const env = { ...templateEnv[template.name], ...claim }
  const productionEnv = { ...env, VITEHUB_SECRET: productionSecret }

  if (mode === "vercel") {
    await nuxt(template, ["build"], "vercel")
    const services = await startVercelServices(template, port, origin)
    Object.assign(process.env, productionEnv, services.env)
    if (hasDatabase(template)) await vitehub(template, ["database", "migrate"])
    const bridge = await createVercelBridge({ outputDir: join(template.dir, ".vercel/output"), port })
    return { logs: () => "", origin, stop: async () => {
      await bridge.close()
      await services.stop()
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
    await nuxt(template, ["build"], "cloudflare_module")
    if (hasDatabase(template)) await applyLocalD1Migrations(template)
    server = spawnServer(join(repoRoot, "node_modules/.bin/wrangler"), ["dev", "--config", ".output/server/wrangler.json", "--persist-to", ".wrangler/state", "--ip", "127.0.0.1", "--port", String(port), "--local", "--show-interactive-dev-session=false", "--enable-containers=false", ...Object.entries(productionEnv).map(([name, value]) => `--var=${name}:${value}`)], template.dir)
  }
  else {
    const image = `vitehub-template-${template.name}:test`
    const container = `vitehub-template-${template.name}-${port}`
    await nuxt(template, ["build"], "node-server")
    await run("docker", ["build", "--tag", image, template.dir], template.dir)
    const volume = hasDatabase(template) ? ["--volume", `${join(template.dir, ".vitehub/data")}:/app/.vitehub/data`] : []
    if (hasDatabase(template)) await vitehub(template, ["database", "migrate"])
    const hostSocket = process.env.DOCKER_HOST?.startsWith("unix://") ? process.env.DOCKER_HOST.slice("unix://".length) : "/var/run/docker.sock"
    const rootlessDockerNeedsRoot = hostSocket === "/var/run/docker.sock" ? [] : ["--user", "root"]
    const sandboxContainersThroughHostDocker = template.primitives.includes("sandbox") ? ["--volume", `${hostSocket}:/var/run/docker.sock`, ...rootlessDockerNeedsRoot] : []
    const docker = spawnServer("docker", ["run", "--rm", "--name", container, "--network", "host", ...sandboxContainersThroughHostDocker, "--env", "HOST=127.0.0.1", "--env", `PORT=${port}`, ...Object.entries(productionEnv).flatMap(([name, value]) => ["--env", `${name}=${value}`]), ...volume, image], template.dir)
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
