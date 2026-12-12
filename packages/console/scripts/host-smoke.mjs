import { spawn, spawnSync } from "node:child_process"
import { randomBytes } from "node:crypto"
import { existsSync, mkdtempSync, readFileSync, realpathSync, rmSync, statSync } from "node:fs"
import { createServer } from "node:http"
import { createRequire } from "node:module"
import { tmpdir } from "node:os"
import { extname, join, resolve } from "node:path"
import { DatabaseSync } from "node:sqlite"
import { Readable } from "node:stream"
import { pipeline } from "node:stream/promises"
import { pathToFileURL } from "node:url"
import { format } from "node:util"

import { assetChecks } from "./asset-smoke.mjs"
import { envKey, envOffChecks, envOnChecks, envOtherKeyChecks, seedOwner } from "./env-smoke.mjs"
import { check, json, request, runChecks, smoke } from "./smoke.mjs"

const root = resolve(import.meta.dirname, "..")
const wrangler = resolve(root, "../../node_modules/.bin/wrangler")
const vitehub = resolve(root, "node_modules/.bin/vitehub")
const host = process.argv[2]
const port = Number(process.env.PORT ?? 3000)
const base = `http://127.0.0.1:${port}`
const secrets = { BETTER_AUTH_SECRET: randomBytes(32).toString("hex"), VITEHUB_CONSOLE_SECRET: randomBytes(32).toString("hex") }
const temp = mkdtempSync(join(tmpdir(), `vitehub-console-${host}-`))
const children = []
const cleanups = []
const output = []
const print = text => process.stdout.write(`${text}\n`)
const printError = text => process.stderr.write(`${text}\n`)
const signInMethodsPath = "/api/sign-in-methods"

function githubSignIn(expected) {
  return [`reports GitHub sign-in ${expected ? "on" : "off"}`, async (base) => {
    const { response, text } = await request(base, signInMethodsPath)
    check(response.status === 200, `GET ${signInMethodsPath} answered ${response.status}`)
    check(json(text, signInMethodsPath).github === expected, `GET ${signInMethodsPath} expected github: ${expected}, got ${text}`)
  }]
}

function selfLinkChecks(link) {
  const call = (method, path, ctx, body) => request(base, path, {
    method,
    headers: { "authorization": `Bearer ${ctx.ownerKey}`, "content-type": "application/json", "origin": new URL(base).origin },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  })
  return {
    create: [["links the Console to its own URL", async (base, ctx) => {
      const linked = await call("POST", "/api/projects", ctx, { label: "Self", url: base })
      check(linked.response.status === 201, `POST /api/projects for ${base} answered ${linked.response.status}: ${linked.text.slice(0, 300)}`)
      const { project } = json(linked.text, "/api/projects")
      check(typeof project?.keyVariable === "string" && typeof project?.publicKey === "string", `POST /api/projects answered no key: ${linked.text.slice(0, 300)}`)
      Object.assign(link, { id: project.id, publicKey: project.publicKey, variable: project.keyVariable })
    }]],
    check: [["checks the signed self-link with the runtime public URL", async (base, ctx) => {
      const checked = await call("POST", `/api/projects/${encodeURIComponent(link.id)}/check`, ctx)
      check(checked.response.status === 200, `POST /api/projects/<id>/check answered ${checked.response.status}: ${checked.text.slice(0, 300)}`)
      check(json(checked.text, "/api/projects/<id>/check").linked === true, `the self-link is not linked: ${checked.text.slice(0, 300)}`)
    }]],
  }
}

function run(command, args, env = {}) {
  const child = spawn(command, args, { cwd: root, detached: true, env: { ...process.env, ...env }, stdio: ["ignore", "pipe", "pipe"] })
  child.stdout.on("data", chunk => output.push(chunk))
  child.stderr.on("data", chunk => output.push(chunk))
  children.push(child)
  return child
}

async function exec(command, args, env) {
  const child = run(command, args, env)
  const stdout = []
  child.stdout.on("data", chunk => stdout.push(chunk))
  const code = await new Promise(done => child.on("exit", done))
  if (code !== 0) throw new Error(`${command} ${args.join(" ")} exited with ${code}`)
  return Buffer.concat(stdout).toString()
}

async function halt(child) {
  const exited = child.exitCode === null && child.signalCode === null ? new Promise(done => child.once("exit", done)) : undefined
  const signal = (name) => {
    try {
      process.kill(-child.pid, name)
    }
    catch (error) {
      if (error.code !== "ESRCH") throw error
    }
  }
  if (exited) {
    signal("SIGTERM")
    const timeout = Symbol("timeout")
    if (await Promise.race([exited, new Promise(done => setTimeout(done, 15_000, timeout))]) === timeout) {
      signal("SIGKILL")
      await exited
    }
  }
  for (let tries = 0; tries < 60; tries++) {
    try {
      await fetch(base, { signal: AbortSignal.timeout(1_000) })
      await new Promise(done => setTimeout(done, 500))
    }
    catch {
      return
    }
  }
  throw new Error(`${base} still answers after the server stopped`)
}

function sqlite(file) {
  return (text) => {
    const db = new DatabaseSync(file, { timeout: 10_000 })
    try {
      if (/^\s*select/i.test(text)) return db.prepare(text).all()
      db.exec(text)
      return []
    }
    finally {
      db.close()
    }
  }
}

async function ready(child) {
  const deadline = Date.now() + 120_000
  while (Date.now() < deadline) {
    if (child && child.exitCode !== null) throw new Error(`The server exited with ${child.exitCode} before it answered`)
    try {
      await fetch(base, { signal: AbortSignal.timeout(5_000) })
      return
    }
    catch {
      await new Promise(done => setTimeout(done, 500))
    }
  }
  throw new Error(`${base} did not answer within 2 minutes`)
}

function need(path, build) {
  if (!existsSync(resolve(root, path))) throw new Error(`${path} is missing. Build it first: ${build}`)
}

const hosts = {
  async node() {
    need(".output/server/index.mjs", "VITEHUB_HOST=node vp build")
    const dataDir = resolve(root, process.env.VITEHUB_DATA_DIR ?? ".data")
    const database = join(dataDir, "database/sqlite.db")
    return {
      async start(vars) {
        const child = run(process.execPath, [".output/server/index.mjs"], { ...secrets, ...vars, HOST: "127.0.0.1", PORT: String(port) })
        await ready(child)
        return () => halt(child)
      },
      sql: sqlite(database),
      extra: [["keeps SQLite in the data folder", () => {
        if (!existsSync(database)) throw new Error(`${database} does not exist`)
      }]],
    }
  },
  async docker() {
    const image = process.argv[3]
    if (!image) throw new Error("Pass the image: node scripts/host-smoke.mjs docker <image>")
    const name = `vitehub-console-smoke-${randomBytes(4).toString("hex")}`
    const database = "/data/database/sqlite.db"
    let container
    let starts = 0
    for (const volume of [name, `${name}-upgrade`]) cleanups.push(() => spawnSync("docker", ["volume", "rm", "--force", volume], { stdio: "ignore" }))
    const inside = (args, env) => exec("docker", ["exec", ...Object.keys(env ?? {}).flatMap(key => ["--env", key]), container, ...args], env)
    return {
      async start(vars, { from = image, volume = name } = {}) {
        const env = { ...secrets, BETTER_AUTH_URL: base, PORT: String(port), VITEHUB_PUBLIC_URL: base, ...vars }
        container = `${name}-${++starts}`
        const current = container
        cleanups.unshift(() => spawnSync("docker", ["rm", "--force", current], { stdio: "ignore" }))
        const child = run("docker", ["run", "--rm", "--name", current, "--publish", `127.0.0.1:${port}:${port}`, "--volume", `${volume}:/data`, ...Object.keys(env).flatMap(key => ["--env", key]), from], env)
        await ready(child)
        return async () => {
          await exec("docker", ["rm", "--force", current])
          await halt(child)
        }
      },
      async sql(text) {
        const script = "const { DatabaseSync } = require('node:sqlite'); const db = new DatabaseSync(process.argv[1], { timeout: 10000 }); const text = process.env.SMOKE_SQL; try { process.stdout.write(JSON.stringify(/^\\s*select/i.test(text) ? db.prepare(text).all() : (db.exec(text), []))) } finally { db.close() }"
        return JSON.parse(await inside(["node", "-e", script, database], { SMOKE_SQL: text }))
      },
      upgradeDataVolume: `${name}-upgrade`,
      async upgradeVolume() {
        const chown = owner => exec("docker", ["run", "--rm", "--user", "0:0", "--volume", `${name}:/data`, "--entrypoint", "chown", image, "-R", owner, "/data"])
        await chown("0:0")
        await exec("docker", ["run", "--rm", "--volume", `${name}:/data`, "--entrypoint", "test", image, "!", "-w", database])
        await chown("node:node")
      },
      extra: [
        ["keeps SQLite in the /data volume", () => inside(["test", "-f", database])],
        ["runs as a user that is not root", async () => {
          const uid = (await inside(["id", "-u"])).trim()
          check(uid !== "0", `the container runs as uid ${uid}`)
        }],
        ["passes the image health check", async () => {
          const deadline = Date.now() + 60_000
          let status
          while (Date.now() < deadline) {
            status = (await exec("docker", ["inspect", "--format", "{{.State.Health.Status}}", container])).trim()
            if (status === "healthy") return
            await new Promise(done => setTimeout(done, 1_000))
          }
          check(false, `the container health is ${status}`)
        }],
      ],
      selfLink: true,
    }
  },
  async cloudflare() {
    need(".output/server/wrangler.json", "VITEHUB_HOST=cloudflare vp build")
    const config = ".output/server/wrangler.json"
    const state = join(temp, "wrangler")
    await exec(wrangler, ["d1", "migrations", "apply", "DB", "--local", "--config", config, "--persist-to", state])
    const built = JSON.parse(readFileSync(resolve(root, config), "utf8")).compatibility_date
    const supported = workerdCompatibilityDate()
    const date = supported && supported < built ? supported : built
    return {
      async start(vars) {
        const child = run(wrangler, [
          "dev", "--config", config, "--local", "--ip", "127.0.0.1", "--port", String(port), "--persist-to", state,
          "--compatibility-date", date, "--show-interactive-dev-session=false",
          ...Object.entries({ ...secrets, ...vars }).flatMap(([name, value]) => ["--var", `${name}:${value}`]),
        ])
        await ready(child)
        return () => halt(child)
      },
      async sql(text) {
        const out = await exec(wrangler, ["d1", "execute", "DB", "--local", "--config", config, "--persist-to", state, "--json", "--command", text])
        const results = JSON.parse(out.slice(out.indexOf("[")))
        return results.at(-1)?.results ?? []
      },
      extra: [],
    }
  },
  async vercel() {
    need(".vercel/output/functions/__server.func/index.mjs", "VITEHUB_HOST=vercel vp build")
    const file = join(temp, "console.db")
    const database = { TURSO_DATABASE_URL: pathToFileURL(file).href, TURSO_AUTH_TOKEN: "" }
    await exec(vitehub, ["database", "migrate"], { ...database, VITEHUB_HOST: "vercel" })
    Object.assign(process.env, secrets, database)
    await serveVercel(resolve(root, ".vercel/output"))
    for (const level of ["debug", "error", "info", "log", "warn"]) console[level] = (...args) => output.push(Buffer.from(`${format(...args)}\n`))
    return {
      async start(vars) {
        Object.assign(process.env, vars)
        await ready()
        return () => {
          for (const name of Object.keys(vars)) delete process.env[name]
        }
      },
      sql: sqlite(file),
      extra: [],
    }
  },
}

function workerdCompatibilityDate() {
  try {
    const fromWrangler = createRequire(realpathSync(resolve(root, "../../node_modules/wrangler/package.json")))
    const fromMiniflare = createRequire(fromWrangler.resolve("miniflare"))
    return fromMiniflare("workerd").compatibilityDate
  }
  catch {
    return undefined
  }
}

const types = { ".css": "text/css", ".html": "text/html", ".js": "text/javascript", ".json": "application/json", ".mjs": "text/javascript", ".svg": "image/svg+xml", ".wasm": "application/wasm", ".woff2": "font/woff2" }

async function serveVercel(dir) {
  const handler = (await import(pathToFileURL(join(dir, "functions/__server.func/index.mjs")).href)).default
  const server = createServer(async (req, res) => {
    try {
      const url = new URL(req.url, base)
      const file = join(dir, "static", decodeURIComponent(url.pathname))
      if ((req.method === "GET" || req.method === "HEAD") && file.startsWith(join(dir, "static")) && existsSync(file) && statSync(file).isFile()) {
        res.writeHead(200, { "content-type": types[extname(file)] ?? "application/octet-stream" })
        res.end(req.method === "HEAD" ? undefined : readFileSync(file))
        return
      }
      const body = req.method === "GET" || req.method === "HEAD" ? undefined : Readable.toWeb(req)
      const headers = new Headers(Object.entries(req.headers).flatMap(([name, value]) => [value].flat().map(item => [name, item])))
      headers.set("x-forwarded-for", req.socket.remoteAddress)
      headers.set("x-real-ip", req.socket.remoteAddress)
      const request = new Request(url, { method: req.method, headers, body, duplex: "half" })
      const response = await handler.fetch(request, {})
      res.writeHead(response.status, [...response.headers].flat())
      if (response.body) await pipeline(Readable.fromWeb(response.body), res)
      else res.end()
    }
    catch (error) {
      output.push(Buffer.from(`${error?.stack ?? error}\n`))
      res.writeHead(500).end(String(error?.stack ?? error))
    }
  })
  await new Promise(done => server.listen(port, "127.0.0.1", done))
  children.push({ kill: () => server.close() })
}

async function upgradeFromRelease(server) {
  const release = "ghcr.io/vite-hub/console:latest"
  if (spawnSync("docker", ["pull", "--quiet", release], { stdio: "ignore" }).status !== 0) {
    print(`Skipped: cannot pull ${release}`)
    return []
  }
  const volume = server.upgradeDataVolume
  const id = `smoke-upgrade-${randomBytes(4).toString("hex")}`
  const now = Date.now()
  let stopServer = await server.start({}, { from: release, volume })
  await server.sql(`INSERT INTO "user" ("created_at", "email", "email_verified", "id", "name", "updated_at") VALUES (${now}, '${id}@smoke.invalid', 1, '${id}', 'Smoke upgrade', ${now});`)
  await stopServer()
  const upgradeOutputStart = output.length
  try {
    stopServer = await server.start({}, { volume })
  }
  catch (error) {
    const logs = Buffer.concat(output.slice(upgradeOutputStart).map(chunk => Buffer.from(chunk))).toString()
    const hint = logs.includes("DATABASE_MIGRATION_DATA_LOSS") ? " The log shows DATABASE_MIGRATION_DATA_LOSS: a migration drops data and `migrateOnStart.allowDataLoss` does not approve it." : ""
    const message = `The image under test does not start on the data of ${release}: ${error.message}.${hint}`
    printError(message)
    return [message]
  }
  const failures = await runChecks([
    ["answers the health route on the data of the latest release", async (base) => {
      const { response } = await request(base, "/api/health")
      check(response.status === 200, `GET /api/health answered ${response.status}`)
    }],
    ["keeps the rows of the latest release", async () => {
      check((await server.sql(`SELECT id FROM "user" WHERE id = '${id}'`)).length === 1, `the user ${id} is gone after the upgrade`)
    }],
  ], [base], print)
  await stopServer()
  return failures
}

function stop() {
  for (const cleanup of cleanups) cleanup()
  for (const child of children) {
    try {
      if (child.pid) process.kill(-child.pid, "SIGTERM")
      else child.kill()
    }
    catch {
      // Child process may have already exited before smoke cleanup.
    }
  }
  rmSync(temp, { force: true, recursive: true })
}

if (!Object.hasOwn(hosts, host)) {
  printError(`Usage: node scripts/host-smoke.mjs <${Object.keys(hosts).join("|")}> [image, for docker]`)
  process.exit(2)
}

const failures = []
try {
  print(`Console on ${host} at ${base}`)
  const server = await hosts[host]()
  if (server.upgradeDataVolume) {
    print("\nStart on the data of the latest release")
    failures.push(...await upgradeFromRelease(server))
  }
  let stopServer = await server.start({})
  failures.push(...await smoke(base, print))
  failures.push(...await runChecks(assetChecks(host), [base], print))
  failures.push(...await runChecks([githubSignIn(false)], [base], print))
  failures.push(...await runChecks(server.extra, [], print))
  const ctx = await seedOwner(server.sql)
  print("\nEnv values off")
  failures.push(...await runChecks(envOffChecks, [base, ctx], print))
  await stopServer()
  if (server.upgradeVolume) {
    print("\nUpgrade a populated, root-owned SQLite volume")
    await server.upgradeVolume()
  }
  print("\nEnv values on, with canonical GitHub credentials")
  stopServer = await server.start({ VITEHUB_CONSOLE_ENV_KEY: envKey(), VITEHUB_CONSOLE_ENV_VALUES: "1", VITEHUB_AUTH_GITHUB_CLIENT_ID: "smoke-client", VITEHUB_AUTH_GITHUB_CLIENT_SECRET: "smoke-secret" })
  failures.push(...await runChecks([githubSignIn(true), ...envOnChecks], [base, ctx, server.sql], print))
  await stopServer()
  print("\nEnv values on, with another key and conventional GitHub credentials")
  stopServer = await server.start({ VITEHUB_CONSOLE_ENV_KEY: envKey(), VITEHUB_CONSOLE_ENV_VALUES: "1", GITHUB_CLIENT_ID: "smoke-client", GITHUB_CLIENT_SECRET: "smoke-secret" })
  failures.push(...await runChecks([githubSignIn(true), ...envOtherKeyChecks], [base, ctx], print))
  await stopServer()
  if (server.selfLink) {
    print("\nA signed link from the Console to itself")
    const link = {}
    const checks = selfLinkChecks(link)
    stopServer = await server.start({ VITEHUB_CONSOLE_ALLOW_PRIVATE: "true" })
    failures.push(...await runChecks(checks.create, [base, ctx], print))
    await stopServer()
    if (link.variable) {
      stopServer = await server.start({ VITEHUB_CONSOLE_ALLOW_PRIVATE: "true", [link.variable]: link.publicKey })
      failures.push(...await runChecks(checks.check, [base, ctx], print))
      await stopServer()
    }
  }
}
catch (error) {
  failures.push(String(error.message ?? error))
  printError(error.message ?? error)
}
finally {
  stop()
}
if (failures.length) {
  printError(`\n${failures.length} check(s) failed on ${host}. Server output:\n${Buffer.concat(output.map(chunk => Buffer.from(chunk))).toString().slice(-6000)}`)
  process.exitCode = 1
}
else print(`\nAll checks passed on ${host}.`)
process.exit()
