import assert from "node:assert/strict"
import { createHash } from "node:crypto"
import { mkdirSync } from "node:fs"
import { join } from "node:path"
import { after, test } from "node:test"
import { fileURLToPath } from "node:url"
import { chromium, firefox } from "playwright-core"
import { createServer } from "vite"

const packages = fileURLToPath(new URL("../../", import.meta.url))
const root = fileURLToPath(new URL("./page-content-switch/", import.meta.url))
const screenshots = process.env.CONTENT_SWITCH_SCREENSHOTS
if (screenshots) mkdirSync(screenshots, { recursive: true })

const draftKey = "vitehub-content-draft"
const draftTag = "W/\"draft-1\""
const draftPage = "/?vitehub=content&vitehub-content-preview="
const formScript = `const form=document.forms[0];try{form.dataset.draft?sessionStorage.setItem(${JSON.stringify(draftKey)},form.dataset.draft):sessionStorage.removeItem(${JSON.stringify(draftKey)})}catch{}form.submit()`
const attribute = value => value.replaceAll("&", "&amp;").replaceAll("\"", "&quot;")
const formPage = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="referrer" content="no-referrer"><link rel="icon" href="data:,"><title>Opening the preview</title></head><body><form method="post" action="${attribute(draftPage)}" data-draft="${attribute(JSON.stringify({ token: "frame-token", etag: draftTag, collection: "posts", id: "hello" }))}"><input type="hidden" name="vitehub-content-preview" value="${attribute(JSON.stringify({ token: "frame-token" }))}"></form><script>${formScript}</script></body></html>`
const formPolicy = `default-src 'none'; img-src data:; script-src 'sha256-${createHash("sha256").update(formScript).digest("base64")}'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'`

const site = {
  name: "site-with-draft-view",
  configureServer(server) {
    server.middlewares.use((request, response, next) => {
      const url = new URL(request.url ?? "/", "http://site.test")
      if (url.pathname === "/open") {
        response.writeHead(200, { "content-type": "text/html; charset=utf-8", "cache-control": "no-store", "content-security-policy": formPolicy })
        response.end(formPage)
        return
      }
      if (request.method !== "POST") return next()
      if (request.headers["if-none-match"]) {
        response.writeHead(304, { etag: draftTag })
        response.end()
        return
      }
      request.resume()
      request.method = "GET"
      next()
    })
  },
}

const server = await createServer({
  configFile: false,
  logLevel: "warn",
  root,
  plugins: [site],
  resolve: {
    alias: [
      { find: "@vite-hub/ui/motion/core", replacement: join(packages, "ui/src/motion-core.ts") },
      { find: "@vite-hub/content/client", replacement: join(root, "content-client.ts") },
      { find: /^@vite-hub\/runtime$/, replacement: join(packages, "runtime/src/hosted-console.ts") },
      { find: /^@vite-hub\/internal\/(.+)$/, replacement: `${join(packages, "internal/src")}/$1.ts` },
    ],
  },
  server: { host: "127.0.0.1", port: Number(process.env.CONTENT_SWITCH_PORT ?? 0), fs: { allow: [packages] } },
})
await server.listen()
const base = server.resolvedUrls.local[0]
const browsers = { chromium: await chromium.launch(), firefox: await firefox.launch() }
after(async () => {
  await Promise.all(Object.values(browsers).map(browser => browser.close()))
  await server.close()
})

const views = { draft: "?vitehub-content-preview=", published: "?vitehub-content-published=" }
const orange = "oklch(0.769 0.188 70.08)"
const draftAction = "content.draft"

async function open(name, view, { scheme = "light", motion = "reduce" } = {}) {
  const context = await browsers[name].newContext({ viewport: { width: 720, height: 420 }, colorScheme: scheme, reducedMotion: motion })
  const tab = await context.newPage()
  const printed = []
  tab.on("console", (message) => { if (!message.text().startsWith("[vite]")) printed.push(`${message.type()}: ${message.text()}`) })
  tab.on("pageerror", error => printed.push(`error: ${error.message}`))
  await tab.goto(`${base}${views[view]}`)
  await shown(tab)
  return { context, tab, printed }
}

async function shown(tab) {
  await tab.waitForSelector("html[data-ready]")
  await tab.locator(`vitehub-account [data-item="${draftAction}"]`).waitFor({ state: "attached" })
}

function read(tab) {
  return tab.evaluate((id) => {
    const pill = document.querySelector("vitehub-pill")
    const mark = pill.shadowRoot.querySelector(".mark")
    const notice = pill.shadowRoot.querySelector(".notice")
    const button = pill.querySelector("vitehub-actions").shadowRoot.querySelector(`button[data-action="${id}"]`)
    const item = pill.querySelector("vitehub-account").shadowRoot.querySelector(`[data-item="${id}"]`)
    const box = (element) => {
      const { x, y, width, height } = element.getBoundingClientRect()
      return [x, y, width, height].map(value => Math.round(value * 100) / 100)
    }
    return {
      button: button ? { text: button.textContent, pressed: button.getAttribute("aria-pressed") } : null,
      item: { text: item.textContent, checked: item.getAttribute("aria-checked") },
      tool: pill.querySelector("vitehub-tool[slot=content]")?.shadowRoot ?? null,
      tabs: pill.querySelectorAll("vitehub-tab").length,
      mark: { label: mark.getAttribute("aria-label"), box: box(mark) },
      notice: { opacity: getComputedStyle(notice).opacity, color: getComputedStyle(notice).backgroundColor, box: box(notice) },
      bar: box(pill.shadowRoot.querySelector("[role=toolbar]")),
      page: [document.documentElement.scrollWidth, document.documentElement.scrollHeight],
    }
  }, draftAction)
}

async function fold(tab, collapsed) {
  await tab.locator("vitehub-pill .mark").click()
  await tab.waitForSelector(`vitehub-pill${collapsed ? "[collapsed]" : ":not([collapsed])"}:not([folding])`)
}

for (const name of Object.keys(browsers)) {
  for (const scheme of ["light", "dark"]) {
    test(`the draft view shows Draft pressed in the bar and an orange dot on the collapsed mark in ${name}, ${scheme}`, async () => {
      const { context, tab } = await open(name, "draft", { scheme })
      try {
        const opened = await read(tab)
        assert.deepEqual(opened.button, { text: "Draft", pressed: "true" })
        assert.equal(opened.item.checked, "true")
        assert.equal(opened.tool, null)
        assert.equal(opened.tabs, 0)
        assert.equal(opened.mark.label, "Hide ViteHub tools. This page shows a draft")
        assert.equal(opened.notice.opacity, "0")
        if (screenshots) await tab.screenshot({ path: join(screenshots, `${name}-${scheme}-draft-open.png`) })

        await fold(tab, true)
        const folded = await read(tab)
        assert.equal(folded.mark.label, "Show ViteHub tools. This page shows a draft")
        assert.equal(folded.notice.opacity, "1")
        assert.equal(folded.notice.color, orange)
        const [x, y, width, height] = folded.notice.box
        assert.deepEqual([width, height], [8, 8])
        assert.ok(x >= folded.mark.box[0] && x + width <= folded.mark.box[0] + folded.mark.box[2] && y + height >= folded.mark.box[1] && y <= folded.mark.box[1] + folded.mark.box[3], `the dot is away from the mark: ${JSON.stringify(folded)}`)
        if (screenshots) await tab.screenshot({ path: join(screenshots, `${name}-${scheme}-draft-collapsed.png`) })

        await fold(tab, false)
        const again = await read(tab)
        assert.deepEqual(again.bar, opened.bar)
        assert.deepEqual(again.page, opened.page)
      }
      finally {
        await context.close()
      }
    })

    test(`the published view keeps Draft in the menu and has no orange in ${name}, ${scheme}`, async () => {
      const { context, tab } = await open(name, "published", { scheme })
      try {
        const opened = await read(tab)
        assert.equal(opened.button, null)
        assert.equal(opened.item.checked, "false")
        assert.equal(opened.mark.label, "Hide ViteHub tools")
        if (screenshots) await tab.screenshot({ path: join(screenshots, `${name}-${scheme}-published-open.png`) })
        await fold(tab, true)
        const folded = await read(tab)
        assert.equal(folded.mark.label, "Show ViteHub tools")
        assert.equal(folded.notice.opacity, "0")
        if (screenshots) await tab.screenshot({ path: join(screenshots, `${name}-${scheme}-published-collapsed.png`) })
      }
      finally {
        await context.close()
      }
    })
  }

  test(`Draft in the menu opens the draft, Draft in the bar opens the published page, and nothing prints in ${name}`, async () => {
    const { context, tab, printed } = await open(name, "published", { motion: "no-preference" })
    try {
      await tab.locator("vitehub-account button.who").click()
      await tab.locator(`vitehub-account [data-item="${draftAction}"]`).click()
      await tab.waitForURL(url => url.searchParams.has("vitehub-content-preview"))
      await shown(tab)
      assert.equal((await read(tab)).button?.pressed, "true")
      assert.equal(await tab.evaluate(key => sessionStorage.getItem(key) !== null, draftKey), true)

      await tab.locator(`vitehub-actions button[data-action="${draftAction}"]`).click()
      await tab.waitForURL(url => url.searchParams.has("vitehub-content-published"))
      await shown(tab)
      assert.equal((await read(tab)).button, null)
      assert.deepEqual(printed, [])
    }
    finally {
      await context.close()
    }
  })

  test(`the keyboard reaches Draft in the bar of the draft view in ${name}`, async () => {
    const { context, tab } = await open(name, "draft")
    try {
      let reached
      for (let presses = 0; presses < 12 && !reached; presses += 1) {
        await tab.keyboard.press("Tab")
        reached = await tab.evaluate((id) => {
          const element = document.activeElement?.shadowRoot?.activeElement
          return element?.dataset.action === id ? `${element.textContent}:${element.matches(":focus-visible")}` : undefined
        }, draftAction)
      }
      assert.equal(reached, "Draft:true")
    }
    finally {
      await context.close()
    }
  })
}
