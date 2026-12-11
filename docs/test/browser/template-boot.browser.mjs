import { execFileSync } from "node:child_process"
import { createHash } from "node:crypto"
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { resolve } from "node:path"
import { fileURLToPath } from "node:url"
import { stripVTControlCharacters } from "node:util"
import { chromium } from "playwright-core"
import { createServer } from "vite"
import { createNodeModulesSnapshot, packSnapshot } from "@vite-hub/web-container/snapshot"
import { webContainerVitePlugin } from "@vite-hub/web-container/vite"

const root = fileURLToPath(new URL("../../../", import.meta.url))
const apps = (process.env.TEMPLATE_BOOT_APPS ?? "agent,dashboard").split(",").map(app => app.trim()).filter(Boolean)
const phase = process.env.TEMPLATE_BOOT_PHASE ?? "all"
const work = resolve(process.env.TEMPLATE_BOOT_DIR ?? resolve(root, ".cache/template-boot"))
const port = Number(process.env.TEMPLATE_BOOT_PORT ?? 4794)
const devTimeout = Number(process.env.TEMPLATE_BOOT_TIMEOUT ?? 600_000)
const devIncludes = ["@emulators/ai", "@emulators/core"]
const skipFiles = /\.(png|jpe?g|webp|gif|ico)$/

const readJson = async path => JSON.parse(await readFile(path, "utf8"))

async function workspacePackages() {
  const listed = JSON.parse(execFileSync("pnpm", ["ls", "-r", "--depth", "-1", "--json"], { cwd: root, encoding: "utf8", maxBuffer: 64 * 2 ** 20 }))
  const packages = new Map()
  for (const { name, path } of listed) {
    if (!name) continue
    packages.set(name, { dir: path, manifest: await readJson(resolve(path, "package.json")) })
  }
  return packages
}

function closure(workspace, names) {
  const seen = new Set()
  const visit = (name) => {
    const found = workspace.get(name)
    if (!found || found.manifest.private || seen.has(name)) return
    seen.add(name)
    for (const dependency of Object.keys(found.manifest.dependencies ?? {})) visit(dependency)
  }
  names.forEach(visit)
  return [...seen].sort()
}

async function packAll(workspace, names, tarballDir) {
  await mkdir(tarballDir, { recursive: true })
  const files = {}
  for (const name of names) {
    const before = new Set(await readdir(tarballDir))
    execFileSync("pnpm", ["pack", "--pack-destination", tarballDir], { cwd: workspace.get(name).dir, stdio: ["ignore", "ignore", "inherit"] })
    const file = (await readdir(tarballDir)).find(candidate => !before.has(candidate))
    if (!file) throw new Error(`pnpm pack wrote nothing for ${name}`)
    files[name] = file
  }
  return files
}

async function buildSnapshot(app, workspace) {
  const source = await readJson(resolve(root, "templates/nuxt", app, "package.json"))
  const appDir = resolve(work, app)
  const installDir = resolve(appDir, "install")
  const out = resolve(appDir, "parts")
  await rm(installDir, { recursive: true, force: true })
  await rm(out, { recursive: true, force: true })
  await mkdir(out, { recursive: true })

  const dependencies = { ...source.dependencies }
  for (const name of devIncludes) if (source.devDependencies?.[name]) dependencies[name] = source.devDependencies[name]
  const local = Object.keys(dependencies).filter(name => workspace.has(name))
  const packed = closure(workspace, local)
  const started = performance.now()
  execFileSync(resolve(root, "node_modules/.bin/vp"), ["run", "--cache", ...packed.flatMap(name => ["--filter", name]), "build"], { cwd: root, stdio: ["ignore", "ignore", "inherit"] })
  const tarballs = await packAll(workspace, packed, resolve(installDir, "tarballs"))
  const overrides = Object.fromEntries(packed.map(name => [name, `file:./tarballs/${tarballs[name]}`]))
  for (const name of packed) {
    const manifest = JSON.parse(execFileSync("tar", ["-xOzf", resolve(installDir, "tarballs", tarballs[name]), "package/package.json"], { encoding: "utf8" }))
    for (const [peer, specifier] of Object.entries(manifest.peerDependencies ?? {})) {
      const optional = manifest.peerDependenciesMeta?.[peer]?.optional === true
      if (!optional && !overrides[peer] && !peer.startsWith("@types/") && !dependencies[peer]) dependencies[peer] = specifier
    }
  }
  for (const name of local) dependencies[name] = overrides[name]
  await writeFile(resolve(installDir, "package.json"), `${JSON.stringify({ name: source.name, private: true, type: "module", dependencies, overrides }, null, 2)}\n`)
  await writeFile(resolve(installDir, ".npmrc"), "legacy-peer-deps=true\n")

  const lockPath = resolve(appDir, "package-lock.json")
  const lockfile = await readFile(lockPath, "utf8").catch(() => undefined)
  let result
  try {
    result = await createNodeModulesSnapshot({ dir: installDir, lockfile })
  }
  catch (error) {
    if (lockfile === undefined || error?.code !== "WEB_CONTAINER_SNAPSHOT_LOCKFILE_MISMATCH") throw error
    result = await createNodeModulesSnapshot({ dir: installDir, lockfile, frozenLockfile: false })
  }
  await writeFile(lockPath, result.lockfile)
  const buildMs = Math.round(performance.now() - started)
  const parts = packSnapshot(result.snapshot)
  const hash = createHash("sha256")
  for (const part of parts) hash.update(part)
  const sha256 = hash.digest("hex")
  const names = []
  for (const [index, part] of parts.entries()) {
    const file = `${app}.${sha256.slice(0, 12)}.${index}.bin`
    await writeFile(resolve(out, file), part)
    names.push(file)
  }
  const meta = {
    app,
    packed,
    parts: names,
    sha256,
    bytes: result.snapshot.byteLength,
    gzipBytes: parts.reduce((total, part) => total + part.byteLength, 0),
    buildMs,
    nativeFiles: execFileSync("find", [resolve(installDir, "node_modules"), "-name", "*.node", "-type", "f"], { encoding: "utf8" }).split("\n").filter(Boolean).map(path => path.slice(installDir.length + 1)),
    wasiBindings: execFileSync("find", [resolve(installDir, "node_modules"), "-path", "*wasm32-wasi*", "-name", "package.json", "-not", "-path", "*/node_modules/*/node_modules/*/node_modules/*"], { encoding: "utf8" }).split("\n").filter(Boolean).map(path => path.slice(installDir.length + 1)),
  }
  await writeFile(resolve(appDir, "meta.json"), `${JSON.stringify(meta, null, 2)}\n`)
  await rm(installDir, { recursive: true, force: true })
  console.log(`[snapshot] ${app}: ${(meta.bytes / 2 ** 20).toFixed(1)} MiB, ${(meta.gzipBytes / 2 ** 20).toFixed(1)} MiB gzip, ${names.length} parts, ${(buildMs / 1000).toFixed(0)} s`)
  return meta
}

async function templateFiles(app) {
  const dir = `templates/nuxt/${app}`
  const tracked = execFileSync("git", ["ls-files", dir], { cwd: root, encoding: "utf8" }).split("\n").filter(Boolean)
  const files = {}
  for (const path of tracked) {
    if (skipFiles.test(path)) continue
    files[path.slice(dir.length + 1)] = await readFile(resolve(root, path), "utf8")
  }
  files[".oracle/fetch.mjs"] = [
    "const started = Date.now()",
    "const statuses = []",
    "let response, body = \"\"",
    "while (Date.now() - started < Number(process.argv[2])) {",
    "  try {",
    "    response = await fetch(`http://localhost:${process.env.PORT}/`)",
    "    body = await response.text()",
    "    statuses.push(response.status)",
    "    if (response.status !== 503) break",
    "  } catch (error) { statuses.push(String(error.cause?.code ?? error.message)) }",
    "  await new Promise(done => setTimeout(done, 1000))",
    "}",
    "console.log(JSON.stringify({ status: response?.status, ms: Date.now() - started, polls: statuses.length, firstStatuses: [...new Set(statuses)], bytes: body.length, title: body.match(/<title[^>]*>([^<]*)<\\/title>/)?.[1], body: response?.status === 200 ? body.slice(-300) : body.slice(0, 3000) }))",
  ].join("\n")
  return files
}

function chromiumRss(profile) {
  const rows = execFileSync("ps", ["-eo", "pid=,ppid=,rss=,args="], { encoding: "utf8", maxBuffer: 64 * 2 ** 20 }).split("\n").filter(Boolean).map((line) => {
    const [pid, ppid, rss, ...args] = line.trim().split(/\s+/)
    return { pid, ppid, rss: Number(rss) * 1024, args: args.join(" ") }
  })
  const tree = new Set(rows.filter(row => row.args.includes(profile)).map(row => row.pid))
  for (let size = 0; size !== tree.size;) {
    size = tree.size
    for (const row of rows) if (tree.has(row.ppid)) tree.add(row.pid)
  }
  return rows.filter(row => tree.has(row.pid)).reduce((total, row) => total + row.rss, 0)
}

async function boot(app, meta) {
  const files = await templateFiles(app)
  const server = await createServer({
    configFile: false,
    logLevel: "warn",
    plugins: [webContainerVitePlugin({ routes: ["/**"] })],
    publicDir: resolve(work, app, "parts"),
    root: resolve(root, "packages/web-container/test/browser/page"),
    server: { host: "127.0.0.1", port, strictPort: true, fs: { allow: [root] }, watch: null, hmr: false },
  })
  await server.listen()
  const profile = await mkdtemp(resolve(tmpdir(), `template-boot-${app}-`))
  const context = await chromium.launchPersistentContext(profile, { args: ["--headless=new"] })
  let peakRss = 0
  const sampler = setInterval(() => { peakRss = Math.max(peakRss, chromiumRss(profile)) }, 1000)
  const errors = []
  try {
    const page = context.pages()[0] ?? await context.newPage()
    page.on("pageerror", error => errors.push(error.message))
    page.on("console", message => { if (message.type() === "error") errors.push(message.text().slice(0, 500)) })
    await page.goto(`http://127.0.0.1:${port}/`)
    await page.waitForFunction(() => window.webContainer)
    const report = await page.evaluate(async ({ files, meta, app, devTimeout }) => {
      const { bootWebContainer, fetchSnapshot } = window.webContainer
      const result = { app }
      const started = performance.now()
      const snapshot = fetchSnapshot(meta.parts.map(part => `/${part}`), { sha256: meta.sha256 }).then((data) => {
        result.fetchMs = Math.round(performance.now() - started)
        return data
      })
      try {
        const container = await bootWebContainer({ snapshot, files, workdirName: app })
        result.steps = container.status.steps.map(step => ({ stage: step.stage, ms: Math.round(step.ms ?? -1) }))
        const version = await container.run(["node", "-v"])
        await version.exit
        result.node = (await version.text()).trim()
        const devStarted = performance.now()
        const dev = await container.run("dev")
        const log = []
        dev.output.pipeTo(new WritableStream({ write: chunk => { log.push(chunk) } }))
        const timeout = new Promise((_, reject) => setTimeout(() => reject(new Error(`no server after ${devTimeout} ms`)), devTimeout))
        try {
          result.preview = await Promise.race([container.preview.ready, timeout])
          result.devReadyMs = Math.round(performance.now() - devStarted)
          const fetchRun = await container.run(["node", ".oracle/fetch.mjs", String(devTimeout)])
          const fetchExit = await Promise.race([fetchRun.exit, new Promise(done => setTimeout(done, devTimeout + 30_000, "timeout"))])
          result.fetchExit = fetchExit
          result.root = (await fetchRun.text()).trim().split("\n").at(-1)
          result.firstResponseMs = Math.round(performance.now() - devStarted)
        }
        catch (error) {
          result.error = error instanceof Error ? error.message : String(error)
        }
        result.devLog = log.join("").slice(-8000)
        dev.kill()
        container.teardown()
      }
      catch (error) {
        result.error = error instanceof Error ? `${error.name}: ${error.message}` : String(error)
      }
      result.pageHeapBytes = performance.memory?.usedJSHeapSize
      return result
    }, { files, meta: { parts: meta.parts, sha256: meta.sha256 }, app, devTimeout })
    return { ...report, devLog: stripVTControlCharacters(report.devLog ?? "").slice(-4000), snapshotBytes: meta.bytes, snapshotGzipBytes: meta.gzipBytes, parts: meta.parts.length, peakChromiumRssBytes: peakRss, pageErrors: errors.slice(-20) }
  }
  finally {
    clearInterval(sampler)
    await context.close()
    await server.close()
    await rm(profile, { recursive: true, force: true })
  }
}

await mkdir(work, { recursive: true })
const workspace = phase === "boot" ? undefined : await workspacePackages()
for (const app of apps) {
  const meta = phase === "boot" ? await readJson(resolve(work, app, "meta.json")) : await buildSnapshot(app, workspace)
  if (phase === "snapshot") {
    console.log(JSON.stringify({ app, bytes: meta.bytes, gzipBytes: meta.gzipBytes, parts: meta.parts.length, buildMs: meta.buildMs, nativeFiles: meta.nativeFiles, wasiBindings: meta.wasiBindings }))
    continue
  }
  const report = await boot(app, meta)
  await writeFile(resolve(work, app, "report.json"), `${JSON.stringify(report, null, 2)}\n`)
  const { devLog, ...summary } = report
  console.log(JSON.stringify(summary, null, 2))
  console.log(`--- ${app} dev log tail ---\n${devLog?.slice(-2500) ?? ""}`)
}
