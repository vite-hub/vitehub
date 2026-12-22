// One check for every framework and mode. Usage: node s3a-check.mjs <base url> <app dir> <dev|node|worker> [tls proxy url]
// It prints one line per case and no cookie or token value. Exit code 1 when a case fails.
import { readFileSync, writeFileSync } from "node:fs"
import { createRequire } from "node:module"
import { join } from "node:path"

const [base, appDir, mode, proxy] = process.argv.slice(2)
const app = JSON.parse(readFileSync(join(appDir, "check.json"), "utf8"))
const run = `${Date.now().toString(36)}${Math.floor(Math.random() * 1e4)}`
const out = []
const note = (name, ok, detail = "") => out.push([name, ok, detail])
const clean = text => text.replace(/<!--[^>]*-->/g, "").replaceAll("&quot;", '"')

async function ask(path, { method = "GET", headers = {}, body, origin = base } = {}) {
  const response = await fetch(origin + path, { method, redirect: "manual", headers: { accept: "text/html", ...headers }, body })
  const cookies = response.headers.getSetCookie()
  return {
    status: response.status,
    location: response.headers.get("location"),
    headers: response.headers,
    text: clean(await response.text()),
    cookieNames: cookies.map(value => value.split("=")[0]).sort(),
    cookiePairs: cookies.map(value => value.split(";")[0]).filter(pair => !pair.endsWith("=")),
  }
}
const brief = r => `HTTP ${r.status}${r.location ? ` -> ${r.location}` : ""} cookies=[${r.cookieNames.map(n => n.replace(/^.*session_token$/, "session_token"))}]`
const refused = r => (r.status === 401 || ([302, 303, 307].includes(r.status) && /login|sign-in/.test(r.location ?? ""))) && !/user:\S+@/.test(r.text)
const attempt = async (name, fn) => { try { await fn() } catch (error) { note(name, false, `threw ${String(error?.cause ?? error).slice(0, 160)}`) } }

// 1. KV, Queue and a framework cookie next to a Nitro middleware cookie
await attempt("kv + queue in page code", async () => {
  const first = await ask("/")
  const second = await ask("/")
  const visits = r => Number(/Visits: (\d+)/.exec(r.text)?.[1])
  note("kv: the page counts visits", second.status === 200 && visits(second) === visits(first) + 1, `HTTP ${second.status} ${visits(first)} -> ${visits(second)}`)
  note("queue: the page sends a job", /"(id|messageId)":/.test(second.text), /\{[^{}]*(id|messageId)[^{}]*\}/.exec(second.text)?.[0].slice(0, 80) ?? "no job in the page")
  note("page response: framework cookie and Nitro middleware cookie and header", second.cookieNames.includes("page_cookie") && second.cookieNames.includes("nitro_mw") && second.headers.get("x-nitro-middleware") === "1", brief(second))
  const api = await ask("/api/visits", { headers: { accept: "application/json" } })
  note("server/api route reads the same KV", api.status === 200 && JSON.parse(api.text).visits === visits(second), `${api.text.slice(0, 60)}`)
})

// 2. Phase two keeps the user's Vite config
await attempt("user vite config in server/api", async () => {
  const config = await ask("/api/config", { headers: { accept: "application/json" } })
  const value = config.status === 200 ? JSON.parse(config.text) : {}
  note("server/api: alias", value.alias === "from-the-alias", String(value.alias))
  note("server/api: define", value.define === "from-the-define", String(value.define))
  note("server/api: --mode staging and its .env file", value.mode === "staging" && value.envFile === "staging-file", `${value.mode} ${value.envFile}`)
  const plugin = await ask("/api/plugin", { headers: { accept: "application/json" } })
  note("server/api: the app's own Vite plugin transforms the route", plugin.status === 200 && JSON.parse(plugin.text).plugin === "from-the-user-plugin", `HTTP ${plugin.status} ${plugin.text.slice(0, 60)}`)
  note("server/api: route rule from the user's nitro key", config.headers.get("x-user-nitro") === "from-the-nitro-key", String(config.headers.get("x-user-nitro")))
})

// 3. Auth
let cookie = ""
await attempt("auth", async () => {
  const out1 = await ask("/account")
  note("signed out: /account refused", refused(out1) && !out1.text.includes("guarded-loader-data"), brief(out1))
  const nobody = await ask("/who")
  note("signed out: /who reads no session", nobody.status === 200 && nobody.text.includes("user:nobody"), `HTTP ${nobody.status}`)
  const email = `ada-${run}@example.com`
  const signUp = await ask("/api/auth/sign-up/email", { method: "POST", headers: { "content-type": "application/json", origin: base }, body: JSON.stringify({ email, name: "Ada", password: `pw-${run}-long-enough` }) })
  cookie = signUp.cookiePairs.join("; ")
  note("sign up over HTTP", signUp.status === 200 && cookie.includes("session_token="), brief(signUp))
  for (const path of ["/account", "/who"]) {
    const page = await ask(path, { headers: { cookie } })
    note(`signed in: ${path} shows the session in page code`, page.status === 200 && page.text.includes(`user:${email}`), `HTTP ${page.status} ${/user:[^<\s]*/.exec(page.text)?.[0].replace(run, "<run>") ?? ""}`)
  }
})

// 4. Form POST and the Origin check
const form = (origin, headers = {}) => ask(app.form.path, { method: "POST", origin, headers: { "content-type": "application/x-www-form-urlencoded", ...headers }, body: "name=Ada" })
await attempt("form", async () => {
  const good = await form(base, { origin: base })
  note("form POST, same origin: the action answers", good.status === 200 && good.text.includes("greeting:hello Ada"), brief(good))
  note("form POST: framework cookie and Nitro middleware cookie", good.cookieNames.includes("form_seen") && good.cookieNames.includes("nitro_mw") && good.headers.get("x-nitro-middleware") === "1", brief(good))
  const bad = await form(base, { origin: "https://evil.example" })
  // SvelteKit compiles its origin check out of dev (`__SVELTEKIT_DEV__`), so check.json says which modes check.
  const checks = mode !== "dev" || app.form.devChecksOrigin
  note(checks ? "form POST, other origin: refused" : "form POST, other origin: the framework does not check in dev", checks ? bad.status === 403 && !bad.text.includes("greeting:hello") : bad.status === 200, brief(bad))
})
if (proxy) await attempt("form behind tls proxy", async () => {
  const good = await form(proxy, { origin: proxy })
  note("form POST through the TLS proxy, origin of the proxy: the action answers", good.status === 200 && good.text.includes("greeting:hello Ada"), brief(good))
  const bad = await form(proxy, { origin: "https://evil.example" })
  if (mode !== "dev" || app.form.devChecksOrigin) note("form POST through the TLS proxy, other origin: refused", bad.status === 403, brief(bad))
})

// 5. Prerendered pages
await attempt("prerender", async () => {
  const about = await ask("/about")
  note("prerendered page /about", about.status === 200 && about.text.includes("About, prerendered"), `HTTP ${about.status} x-nitro-middleware=${about.headers.get("x-nitro-middleware")}`)
  const stamp = r => /rendered:(\d+)/.exec(r.text)?.[1]
  const first = await ask("/stats")
  await new Promise(resolve => setTimeout(resolve, 20))
  const second = await ask("/stats")
  const fixed = stamp(first) !== undefined && stamp(first) === stamp(second)
  const onRequest = mode !== "node"
  note(onRequest ? `page that reads KV, rendered on request in ${mode}` : "page that reads KV was prerendered at build", first.status === 200 && /stats-visits:\d+/.test(first.text) && fixed !== onRequest, `HTTP ${first.status} ${/stats-visits:\d*/.exec(first.text)?.[0]} same render stamp twice=${fixed}`)
})

// 6. Dev only: a real browser, hydration and one edit through HMR
if (mode === "dev") await attempt("browser", async () => {
  const { chromium } = createRequire(join(appDir, "package.json"))("playwright-core")
  const browser = await chromium.launch(process.env.S3A_CHROME ? { executablePath: process.env.S3A_CHROME } : {})
  const file = join(appDir, app.hmrFile)
  const source = readFileSync(file, "utf8")
  try {
    const page = await browser.newPage()
    const errors = []
    page.on("pageerror", error => errors.push(String(error).slice(0, 120)))
    await page.goto(`${base}/hydrate`, { waitUntil: "networkidle" })
    let clicks = ""
    for (let i = 0; i < 20 && clicks !== "clicks:1"; i++) {
      await page.click("#count")
      clicks = (await page.textContent("#count")).trim()
      if (clicks !== "clicks:1") await page.waitForTimeout(250)
    }
    note("browser: the page hydrates and a click updates it", /^clicks:[1-9]/.test(clicks) && errors.length === 0, `${clicks} errors=${errors.length} ${errors[0] ?? ""}`)
    await page.evaluate(() => { window.__sameDocument = true })
    writeFileSync(file, source.replace("hmr-text-0", "hmr-text-1"))
    const arrived = await page.waitForFunction(() => document.querySelector("#hmr")?.textContent?.includes("hmr-text-1"), null, { timeout: 15000 }).then(() => true, () => false)
    const sameDocument = await page.evaluate(() => window.__sameDocument === true)
    // Astro reloads the page for an edit to a `.astro` file, so check.json says which kind of update to expect.
    note(app.editReloads ? "browser: an edit arrives through the dev server, with a reload" : "browser: an edit arrives through HMR without a reload", arrived && sameDocument !== Boolean(app.editReloads), `text changed=${arrived} same document=${sameDocument}`)
  } finally {
    writeFileSync(file, source)
    await browser.close()
  }
})

let failed = 0
for (const [name, ok, detail] of out) { if (!ok) failed++; console.log(`${ok ? "PASS" : "FAIL"}  ${name}  (${detail})`) }
console.log(`${app.name} ${mode}: ${out.length - failed} of ${out.length} pass`)
process.exit(failed ? 1 : 0)
