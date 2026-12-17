import assert from "node:assert/strict"
import { readFile } from "node:fs/promises"
import { createServer } from "node:http"
import { createRequire } from "node:module"
import { dirname, join } from "node:path"
import { test } from "node:test"
import { fileURLToPath } from "node:url"
import { gzipSync } from "node:zlib"
import { packTar } from "modern-tar"
import * as playwright from "playwright-core"
import { build } from "vite"

import { prepareVivariAssets } from "../../dist/vivari-assets.js"

const engines = (process.env.VIVARI_ENGINES ?? "chromium,firefox,webkit").split(",")
const disabled = process.env.VIVARI_DISABLE ?? ""
const viewerPort = Number(process.env.VIVARI_TEST_PORT ?? 48791)
const runnerPort = viewerPort + 1
const runnerOrigin = `http://localhost:${runnerPort}`

const app = {
  "package.json": JSON.stringify({ name: "vivari-app", private: true, type: "module" }),
  "server.mjs": [
    "import { createServer } from \"node:http\"",
    "import dep from \"dep\"",
    "import { checks } from \"./lib/main.mjs\"",
    "const router = \"<script>history.replaceState(null, '', location.pathname.replace(/^\\\\/preview\\\\/\\\\d+/, '') + location.search)</script>\"",
    "const page = (name, body) => `<!doctype html><html><head><meta charset=\"utf-8\"><title>${name}</title>${router}</head><body data-app=\"${name}\">${body}</body></html>`",
    "createServer(async (request, response) => {",
    "  const url = new URL(request.url, \"http://localhost\")",
    "  response.setHeader(\"content-type\", \"text/plain\")",
    "  if (request.method === \"POST\" && url.pathname === \"/echo\") {",
    "    let body = \"\"",
    "    for await (const chunk of request) body += chunk",
    "    return response.end(`${request.method} ${body}`)",
    "  }",
    "  if (url.pathname === \"/set-cookie\") {",
    "    response.setHeader(\"set-cookie\", \"server=1; Path=/\")",
    "    return response.end(\"set\")",
    "  }",
    "  if (url.pathname.endsWith(\"/cookies\")) return response.end(request.headers.cookie ?? \"\")",
    "  response.setHeader(\"content-type\", \"text/html\")",
    "  if (url.pathname === \"/about\") return response.end(page(\"about\", \"About page\"))",
    "  if (url.pathname === \"/\") return response.end(page(\"home\", `<p id=\"checks\">${checks} ${dep} ${Object.prototype.toString.call(process)}</p><a id=\"about\" href=\"/about\">About</a>`))",
    "  if (url.pathname === \"/no-head\") return response.end(\"<!doctype html><title>no head</title><p>No head</p>\")",
    "  response.statusCode = 404",
    "  response.end(\"not found\")",
    "}).listen(process.env.PORT, () => console.log(\"listening on \" + process.env.PORT))",
  ].join("\n"),
  "crash.mjs": "import \"node:http\"\nthrow new Error(\"crashed on purpose\")\n",
  "lib/main.mjs": [
    "import { readX } from \"./a.mjs\"",
    "import { isSymbol, init } from \"./b.mjs\"",
    "export const x = 7",
    "init()",
    "export const checks = `cycle ${readX()} late ${[Symbol.iterator, 1].filter(isSymbol).length}`",
  ].join("\n"),
  "lib/a.mjs": "import { x } from \"./main.mjs\"\nexport const readX = () => x\n",
  "lib/b.mjs": "var isSymbol, init = () => { isSymbol = value => typeof value === \"symbol\" }\nexport { isSymbol, init }\n",
  "vendor/dep/package.json": JSON.stringify({ name: "dep", type: "module", exports: "./index.mjs" }),
  "vendor/dep/index.mjs": "export default \"dep linked\"\n",
}

async function appArchive() {
  const encoder = new TextEncoder()
  const entries = Object.entries(app).map(([name, text]) => {
    const body = encoder.encode(text)
    return { header: { name, size: body.length, type: "file" }, body }
  })
  entries.push({ header: { name: "node_modules/dep", size: 0, type: "symlink", linkname: "../vendor/dep" } })
  return gzipSync(await packTar(entries))
}

async function runnerBundle() {
  const output = await build({
    configFile: false,
    logLevel: "warn",
    build: {
      write: false,
      minify: false,
      target: "esnext",
      lib: { entry: fileURLToPath(new URL("./vivari/runner.js", import.meta.url)), formats: ["es"], fileName: "runner" },
    },
  })
  const chunks = (Array.isArray(output) ? output : [output]).flatMap(result => result.output)
  return new Map(chunks.map(chunk => [`/runner/${chunk.fileName}`, chunk.type === "chunk" ? chunk.code : chunk.source]))
}

async function originalVivariFile(name) {
  const dist = join(dirname(createRequire(import.meta.url).resolve("@vivari/core/package.json")), "dist")
  return (await readFile(join(dist, name), "utf8")).replaceAll("\"/assets/", "\"./")
}

async function assetFiles() {
  const { files } = await prepareVivariAssets({ networkPaths: ["/_gateway/"] })
  for (const file of files) {
    const name = file.path.split("/").pop()
    if (disabled === "live-bindings" && name.startsWith("process-worker-")) file.contents = await originalVivariFile(`assets/${name}`)
    if (disabled === "reload" && file.path.endsWith("/sw.js") && !file.path.includes("/assets/")) {
      file.contents = new TextDecoder().decode(file.contents).replace("function previewRedirect(event, url) {", "function previewRedirect(event, url) {\n  return null")
    }
  }
  return new Map(files.map(file => [file.path, file]))
}

const layouts = {
  top: {
    runner: { "cross-origin-opener-policy": "same-origin", "cross-origin-embedder-policy": "require-corp" },
  },
  framed: {
    viewer: { "cross-origin-opener-policy": "same-origin", "cross-origin-embedder-policy": "require-corp" },
    runner: { "cross-origin-embedder-policy": "require-corp", "cross-origin-resource-policy": "cross-origin" },
    query: "",
  },
  dip: {
    viewer: {},
    runner: { "document-isolation-policy": "isolate-and-require-corp", "cross-origin-resource-policy": "cross-origin" },
    query: "dip",
  },
}

async function listen(port, handler) {
  const server = createServer((request, response) => {
    Promise.resolve().then(() => handler(request, response)).catch((error) => {
      response.writeHead(500).end(String(error))
    })
  })
  await new Promise(resolve => server.listen(port, "localhost", resolve))
  return server
}

async function startServers(t) {
  const [bundle, assets, archive] = await Promise.all([runnerBundle(), assetFiles(), appArchive()])
  const layout = request => layouts[new URL(request.url, runnerOrigin).searchParams.get("layout")] ?? layouts.framed
  const viewer = await listen(viewerPort, (request, response) => {
    const url = new URL(request.url, `http://localhost:${viewerPort}`)
    const name = url.searchParams.get("layout")
    if (url.pathname !== "/viewer.html" || !layouts[name]) return response.writeHead(404).end()
    const frame = `${runnerOrigin}/runner.html?layout=${name}&${layouts[name].query}&${url.searchParams.get("flags") ?? ""}`
    response.writeHead(200, { "content-type": "text/html", ...layouts[name].viewer })
    response.end(`<!doctype html><title>viewer</title><iframe allow="cross-origin-isolated" style="width:900px;height:500px" src="${frame}"></iframe>`)
  })
  const runner = await listen(runnerPort, (request, response) => {
    const path = new URL(request.url, runnerOrigin).pathname
    const asset = assets.get(path)
    if (asset) return response.writeHead(200, asset.headers).end(asset.contents)
    if (bundle.has(path)) return response.writeHead(200, { "content-type": "text/javascript" }).end(bundle.get(path))
    if (path === "/_gateway/who") return response.writeHead(200, { "content-type": "text/plain" }).end("the host")
    if (path === "/app.tar.gz") return response.writeHead(200, { "content-type": "application/gzip" }).end(archive)
    if (path === "/runner.html") {
      response.writeHead(200, { "content-type": "text/html", "cache-control": "no-store", ...layout(request).runner })
      return response.end("<!doctype html><title>runner</title><iframe style=\"width:800px;height:400px\"></iframe><script type=\"module\" src=\"/runner/runner.js\"></script>")
    }
    response.writeHead(404, { "content-type": "text/plain", "cross-origin-resource-policy": "cross-origin" }).end("not the app")
  })
  t.after(() => {
    viewer.close()
    runner.close()
  })
}

function launch(engine) {
  const executablePath = process.env[`PLAYWRIGHT_${engine.toUpperCase()}_PATH`]
  return playwright[engine].launch(executablePath ? { executablePath } : {})
}

async function poll(read, message, ms = 90_000) {
  const started = Date.now()
  for (;;) {
    const value = await Promise.resolve().then(read).catch(() => undefined)
    if (value) return value
    if (Date.now() - started > ms) throw new Error(message)
    await new Promise(resolve => setTimeout(resolve, 200))
  }
}

async function appPage(page, name) {
  return await poll(async () => {
    const frame = page.frames().find(candidate => candidate.url().startsWith(runnerOrigin) && !candidate.url().includes("/runner.html"))
    return frame && await frame.evaluate(wanted => document.body?.dataset.app === wanted, name) ? frame : undefined
  }, `The ${name} page of the app did not load.`)
}

async function openRunner(t, engine, url) {
  const browser = await launch(engine)
  t.after(() => browser.close())
  const page = await browser.newPage()
  page.on("pageerror", error => console.log(`[${engine} page error]`, error.message))
  if (process.env.VIVARI_TRACE) page.on("framenavigated", frame => console.log(`[${engine} navigated]`, frame.url()))
  await page.goto(url)
  return { page, runner: await poll(() => page.frames().find(frame => frame.url().includes("/runner.html")), "The runner frame did not load.") }
}

async function start(runner) {
  return await poll(async () => {
    const state = await runner.evaluate(() => ({ ready: window.vivariReady, error: window.vivariError, log: window.vivariLog?.join("") }))
    return state.ready || state.error ? state : undefined
  }, "The server neither became ready nor failed.", 120_000)
}

async function runCase(t, engine, layoutName) {
  const flags = disabled === "cookies" ? "no-cookies" : ""
  const { page, runner } = await openRunner(t, engine, layoutName === "top"
    ? `${runnerOrigin}/runner.html?layout=top&${flags}`
    : `http://localhost:${viewerPort}/viewer.html?layout=${layoutName}&flags=${flags}`)
  assert.equal(await runner.evaluate(() => crossOriginIsolated), true, "the runner frame is cross-origin isolated")
  const started = await start(runner)
  assert.equal(started.error, undefined, `${started.error}\n${started.log}`)

  const home = await appPage(page, "home")
  const result = {}
  result.previewScript = await home.evaluate(() => window.previewScriptRuns)
  result.checks = await home.evaluate(() => document.querySelector("#checks")?.textContent)
  result.post = await home.evaluate(async () => await (await fetch("/echo", { method: "POST", body: "hello" })).text())
  result.gateway = await home.evaluate(async () => await (await fetch("/_gateway/who")).text())
  result.cookies = await home.evaluate(async () => {
    const read = async path => await (await fetch(path)).text()
    await read("/set-cookie")
    document.cookie = "client=2; path=/"
    document.cookie = "scoped=3; path=/about"
    const both = await read("/cookies")
    const scoped = await read("/about/cookies")
    document.cookie = "client=; max-age=0; path=/"
    return { both, scoped, deleted: await read("/cookies") }
  })
  await home.evaluate(() => document.querySelector("#about").click())
  const about = await appPage(page, "about")
  result.link = await about.evaluate(() => location.pathname)
  await about.evaluate(() => {
    window.beforeReload = true
    location.reload()
  })
  const reloaded = await poll(async () => {
    const frame = await appPage(page, "about")
    return await frame.evaluate(() => window.beforeReload === undefined) ? frame : undefined
  }, "The app did not come back after a reload.")
  result.reload = await reloaded.evaluate(() => ({ app: document.body.dataset.app, previewScript: window.previewScriptRuns }))
  await reloaded.evaluate(() => { location.href = "/no-head" })
  result.noHead = await poll(async () => {
    const frame = page.frames().find(candidate => candidate.url().endsWith("/no-head"))
    return frame && await frame.evaluate(() => document.title === "no head" && document.readyState === "complete"
      && { mode: document.compatMode, previewScript: window.previewScriptRuns, text: document.body.innerText.trim() })
  }, "The page without a head did not load.")
  console.log(`${engine} ${layoutName}`, JSON.stringify(result))

  assert.equal(result.previewScript, 1)
  assert.equal(result.checks, "cycle 7 late 1 dep linked [object process]")
  assert.equal(result.post, "POST hello")
  assert.equal(result.gateway, "the host")
  assert.deepEqual(result.cookies, { both: "server=1; client=2", scoped: "scoped=3; server=1; client=2", deleted: "server=1" })
  assert.equal(result.link, "/about")
  assert.deepEqual(result.reload, { app: "about", previewScript: 1 })
  assert.deepEqual(result.noHead, { mode: "CSS1Compat", previewScript: 1, text: "No head" })
}

const cases = engines.flatMap(engine => [[engine, "framed"], [engine, "top"], ...engine === "chromium" ? [[engine, "dip"]] : []])

test("runs a built Node server in Vivari in each browser and layout", { timeout: 15 * 60_000 }, async (t) => {
  await startServers(t)
  for (const [engine, layout] of cases) await t.test(`${engine} ${layout}`, async t => await runCase(t, engine, layout))
  for (const engine of engines) {
    await t.test(`${engine} crash`, async (t) => {
      const { runner } = await openRunner(t, engine, `${runnerOrigin}/runner.html?layout=top&crash`)
      const { error, log } = await start(runner)
      assert.match(error, /The server exited with code 1 before it was ready/)
      if (engine !== "webkit") assert.match(log, /crashed on purpose/)
    })
  }
})
