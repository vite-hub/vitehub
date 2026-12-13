import { execFileSync } from "node:child_process"
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { resolve } from "node:path"
import { fileURLToPath } from "node:url"
import { stripVTControlCharacters } from "node:util"
import { workspacePageSlug } from "@vite-hub/internal/playground"
import { chromium } from "playwright-core"
import { createServer } from "vite"
import { parse } from "yaml"
import { webContainerVitePlugin } from "@vite-hub/web-container/vite"

const root = fileURLToPath(new URL("../../../", import.meta.url))
const pages = (process.env.TEMPLATE_BOOT_PAGES ?? "/templates/agent").split(",").map(page => page.trim()).filter(Boolean)
const out = resolve(process.env.TEMPLATE_BOOT_OUT ?? resolve(root, "docs/node_modules/.cache/runnable-tutorials"))
const reports = resolve(process.env.TEMPLATE_BOOT_DIR ?? resolve(root, ".cache/template-boot"))
const port = Number(process.env.TEMPLATE_BOOT_PORT ?? 4794)
const devTimeout = Number(process.env.TEMPLATE_BOOT_TIMEOUT ?? 600_000)
const claimCode = process.env.TEMPLATE_BOOT_CLAIM_CODE ?? "DEMO-OWNER"

const readJson = async path => JSON.parse(await readFile(path, "utf8"))

async function frontmatterEnv(page) {
  const source = await readFile(resolve(root, "docs/content", `${page.replace(/^\//, "")}.md`), "utf8")
  return parse(/^---\n([\s\S]*?)\n---/.exec(source)?.[1] ?? "")?.env ?? {}
}

async function builtExample(page) {
  const slug = workspacePageSlug(page)
  const index = await readJson(resolve(out, "projects", `${slug}.json`))
  const example = index.examples.find(item => item.id === index.defaultExample)
  const manifest = await readJson(resolve(out, "projects", example.manifest.split("/").at(-1)))
  const { tutorials } = await readJson(resolve(out, "snapshots.json"))
  const key = `playground-${slug}--${example.id}`
  const snapshot = tutorials[key]
  if (!snapshot) throw new Error(`${out}/snapshots.json has no snapshot ${key}. Build the docs with TUTORIAL_SNAPSHOTS=1 first.`)
  const files = { ...manifest.files }
  const env = await frontmatterEnv(page)
  if (env.VITEHUB_ADMIN_CLAIM) files[".oracle/flow.mjs"] = await readFile(new URL("template-flow.oracle.mjs", import.meta.url), "utf8")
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
  const sizes = await Promise.all(snapshot.parts.map(part => readFile(resolve(out, "snapshots", part)).then(bytes => bytes.byteLength)))
  return { app: slug, files, env, parts: snapshot.parts, sha256: snapshot.sha256, gzipBytes: sizes.reduce((total, size) => total + size, 0) }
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

async function boot({ app, files, env, ...meta }) {
  const server = await createServer({
    configFile: false,
    logLevel: "warn",
    plugins: [webContainerVitePlugin({ routes: ["/**"] })],
    publicDir: resolve(out, "snapshots"),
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
    const report = await page.evaluate(async ({ files, env, meta, app, devTimeout, claimCode }) => {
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
        const dev = await container.run("dev", Object.keys(env).length ? { env } : undefined)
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
          if (files[".oracle/flow.mjs"]) {
            const flowRun = await container.run(["node", ".oracle/flow.mjs", String(devTimeout), claimCode])
            result.flowExit = await Promise.race([flowRun.exit, new Promise(done => setTimeout(done, devTimeout + 30_000, "timeout"))])
            const flowText = (await flowRun.text()).trim()
            try { result.flow = JSON.parse(flowText.split("\n").at(-1)) }
            catch { result.flow = flowText.slice(-4000) }
          }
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
    }, { files, env, meta: { parts: meta.parts, sha256: meta.sha256 }, app, devTimeout, claimCode })
    return { ...report, devLog: stripVTControlCharacters(report.devLog ?? "").slice(-4000), snapshotGzipBytes: meta.gzipBytes, parts: meta.parts.length, peakChromiumRssBytes: peakRss, pageErrors: errors.slice(-20) }
  }
  finally {
    clearInterval(sampler)
    await context.close()
    await server.close()
    await rm(profile, { recursive: true, force: true })
  }
}

await mkdir(reports, { recursive: true })
for (const page of pages) {
  const example = await builtExample(page)
  const report = await boot(example)
  await writeFile(resolve(reports, `${example.app}.json`), `${JSON.stringify(report, null, 2)}\n`)
  const { devLog, ...summary } = report
  console.log(JSON.stringify(summary, null, 2))
  console.log(`--- ${page} dev log tail ---\n${devLog?.slice(-2500) ?? ""}`)
}
