import assert from "node:assert/strict"
import { mkdir } from "node:fs/promises"
import { test } from "node:test"
import { fileURLToPath } from "node:url"
import { chromium } from "playwright-core"
import { createServer } from "vite"

import { overlayAliases, standaloneUI } from "../../overlay.aliases.ts"

const port = Number(process.env.COMMENTS_CONTROLS_BROWSER_PORT ?? 4792)
const evidence = process.env.COMMENTS_BROWSER_EVIDENCE
const harness = fileURLToPath(new URL("../harness.ts", import.meta.url))
const handlerFile = fileURLToPath(new URL("../../src/runtime/handler.ts", import.meta.url))
const maxi = { id: "u1", name: "Maxi" }

function commentsApi() {
  let comments
  const ready = async (server) => {
    if (comments) return comments
    const { createComments } = await server.ssrLoadModule(harness)
    comments = await createComments({ storeAttachment: file => `files/${file.name}`, readAttachment: () => null })
    for (const body of ["The rental desk part is too long", "Say when to order the cozido"]) await comments.create({ page: "/", body, author: maxi })
    const [, done] = await comments.create({ page: "/", body: "Fix the bus count", author: maxi })
    await comments.resolve(done.id, { by: maxi })
    return comments
  }
  return {
    name: "comments-api",
    configureServer(server) {
      server.middlewares.use(async (req, res, next) => {
        if (!req.url.startsWith("/_vitehub/comments/")) return next()
        const [store, { createCommentsHandler }, { H3 }] = await Promise.all([ready(server), server.ssrLoadModule(handlerFile), import("h3")])
        const app = new H3().all("/_vitehub/comments/**", createCommentsHandler({ comments: store, realtime: false, session: async () => maxi }))
        const chunks = []
        for await (const chunk of req) chunks.push(chunk)
        const response = await app.fetch(new Request(`http://127.0.0.1:${port}${req.url}`, { method: req.method, headers: req.headers, body: chunks.length ? Buffer.concat(chunks) : undefined }))
        res.writeHead(response.status, Object.fromEntries(response.headers))
        res.end(Buffer.from(await response.arrayBuffer()))
      })
    },
  }
}

const controls = page => page.evaluate(() => [...document.querySelector("vitehub-tool").shadowRoot.querySelector(".toolbar").querySelectorAll(":scope > button, :scope > [data-slot]")]
  .map(item => item.dataset.action ?? item.dataset.slot ?? item.getAttribute("aria-label") ?? item.textContent.trim()))

async function menuItem(page, name) {
  const more = page.locator("vitehub-account button.who")
  if (await more.getAttribute("aria-expanded") !== "true") await more.click()
  return page.locator("vitehub-account").getByRole("menuitem", { name })
}

const menuLabels = async (page) => {
  await menuItem(page, "")
  const labels = await page.locator("vitehub-account [role=menuitem] > span").allTextContents()
  await page.keyboard.press("Escape")
  return labels
}

const luminance = color => {
  const [red, green, blue] = color.match(/[\d.]+/g).map(Number)
  return (red + green + blue) / 3
}

test("the pill controls, Shift+C, Copy prompt, and the All comments panel", { timeout: 180_000 }, async (t) => {
  const server = await createServer({
    configFile: false,
    logLevel: "warn",
    optimizeDeps: { noDiscovery: true },
    plugins: [standaloneUI(), commentsApi()],
    resolve: { alias: overlayAliases, dedupe: ["vue"] },
    root: fileURLToPath(new URL("./controls-page", import.meta.url)),
    server: { host: "127.0.0.1", port, strictPort: true },
  })
  await server.listen()
  t.after(() => server.close())
  const browser = await chromium.launch()
  t.after(() => browser.close())
  const context = await browser.newContext({ viewport: { width: 1024, height: 720 }, deviceScaleFactor: 2 })
  await context.grantPermissions(["clipboard-read", "clipboard-write"], { origin: `http://127.0.0.1:${port}` })
  if (evidence) await mkdir(evidence, { recursive: true })
  const page = await context.newPage()
  const errors = []
  page.on("pageerror", error => errors.push(error.message))
  await page.goto(`http://127.0.0.1:${port}/`)
  const tool = page.locator("vitehub-tool")
  const copyButton = tool.locator("[data-action='copy-page-prompt']")
  await copyButton.waitFor({ timeout: 60_000 })
  const clipboard = () => page.evaluate(() => navigator.clipboard.readText())
  const commentMode = () => page.evaluate(() => document.documentElement.classList.contains("vitehub-comment-mode"))
  const shot = async (name) => {
    if (!evidence) return
    await page.waitForTimeout(300)
    await page.locator("vitehub-pill").screenshot({ path: `${evidence}/${name}.png` })
  }
  let prompt

  await t.test("view mode shows Comments and Copy prompt in the bar, and the rest in the menu", async () => {
    assert.deepEqual(await controls(page), ["Comments, 2 open", "copy-page-prompt"])
    assert.deepEqual(await menuLabels(page), ["Highlight", "Hide comments", "All comments"])
    assert.match(await copyButton.textContent(), /Copy prompt/)
    await copyButton.click()
    prompt = await clipboard()
    assert.match(prompt, /The rental desk part is too long|\/_vitehub|Console/)
    await shot("pill-view")
  })

  await t.test("comment mode keeps the same bar, with no Click anywhere label", async () => {
    await page.keyboard.press("c")
    await page.waitForFunction(() => document.documentElement.classList.contains("vitehub-comment-mode"))
    assert.deepEqual(await controls(page), ["Comments: click anywhere on the page", "copy-page-prompt"])
    assert.equal((await tool.locator("button").first().textContent()).trim().startsWith("Comments"), true)
    await page.evaluate(() => navigator.clipboard.writeText(""))
    await copyButton.click()
    assert.equal(await clipboard(), prompt)
    await shot("pill-comment")
  })

  await t.test("Shift+C hides and shows comments with a toast, and plain c still toggles comment mode", async () => {
    const eye = tool.locator("button.eye")
    assert.equal(await eye.count(), 0)
    await page.keyboard.down("Shift")
    await page.keyboard.down("C")
    await page.keyboard.down("C")
    await page.keyboard.up("C")
    await page.keyboard.up("Shift")
    assert.equal(await commentMode(), true)
    assert.deepEqual([await eye.getAttribute("aria-label"), await eye.getAttribute("title")], ["Show comments", "Comments are hidden. Show comments (Shift+C)"])
    assert.equal(await eye.getAttribute("aria-keyshortcuts"), "Shift+C")
    const toast = page.locator("vitehub-comments .toast")
    await toast.waitFor({ timeout: 5000 })
    assert.equal((await toast.textContent()).trim(), "Comments hidden. Press Shift+C to show them.")
    await eye.evaluate(button => Promise.all(button.getAnimations().map(animation => animation.finished)))
    const fill = await eye.evaluate(button => getComputedStyle(button).backgroundColor)
    assert.ok(luminance(fill) > 200, `the hidden eye is filled: ${fill}`)
    await shot("pill-hidden")
    await page.keyboard.press("Shift+C")
    await eye.waitFor({ state: "detached", timeout: 5000 })
    await toast.waitFor({ state: "detached", timeout: 5000 })
    await page.keyboard.press("c")
    await page.waitForFunction(() => !document.documentElement.classList.contains("vitehub-comment-mode"))
    assert.equal(await eye.count(), 0)
  })

  await t.test("a folded pill leaves c and b to the page in any mode, an open pill takes them first, and Shift+C works in both", async () => {
    await page.evaluate(() => {
      window.pageKeys = 0
      addEventListener("keydown", (event) => { if (["c", "b"].includes(event.key.toLowerCase())) window.pageKeys++ })
    })
    const pill = page.locator("vitehub-pill")
    const fold = async (name) => {
      await pill.getByRole("button", { name: `${name} ViteHub tools` }).click()
      await page.waitForFunction(folded => document.querySelector("vitehub-pill").hasAttribute("collapsed") === folded, name === "Hide")
    }
    const highlighting = () => page.evaluate(() => Boolean(document.querySelector("vitehub-marker")))
    const pageKeys = () => page.evaluate(() => window.pageKeys)
    const eye = tool.locator("button.eye")
    await fold("Hide")
    await page.keyboard.press("c")
    assert.equal(await pageKeys(), 1)
    assert.equal(await commentMode(), false)
    await page.keyboard.press("Shift+C")
    assert.equal(await eye.getAttribute("aria-label"), "Show comments")
    assert.equal(await pageKeys(), 1)
    await fold("Show")
    await page.keyboard.press("Shift+C")
    await eye.waitFor({ state: "detached", timeout: 5000 })
    await page.keyboard.press("c")
    await page.waitForFunction(() => document.documentElement.classList.contains("vitehub-comment-mode"))
    assert.equal(await pageKeys(), 1)

    await fold("Hide")
    await page.keyboard.press("c")
    assert.equal(await pageKeys(), 2)
    assert.equal(await commentMode(), true)
    await page.keyboard.press("Escape")
    await page.waitForFunction(() => !document.documentElement.classList.contains("vitehub-comment-mode"))
    await fold("Show")

    await page.keyboard.press("b")
    await page.waitForFunction(() => Boolean(document.querySelector("vitehub-marker")))
    assert.equal(await pageKeys(), 2)
    await fold("Hide")
    await page.keyboard.press("b")
    assert.equal(await pageKeys(), 3)
    assert.equal(await highlighting(), true)
    await page.keyboard.press("Escape")
    await page.waitForFunction(() => !document.querySelector("vitehub-marker"))
    await fold("Show")
  })

  const panel = page.locator("[data-slot='comment-panel']")
  const windowHost = page.locator("vitehub-window")
  const layout = () => panel.evaluate((element) => {
    const header = element.querySelector("[data-slot='comment-panel-header']")
    const boxes = [...header.querySelectorAll("button, a")].map(item => item.getBoundingClientRect())
    const middle = boxes[0].top + boxes[0].height / 2
    const t3 = header.querySelector("[data-action='open-in-t3-code']")
    const label = t3?.querySelector("span")
    return {
      oneRow: boxes.every(box => box.top < middle && box.bottom > middle),
      apart: header.querySelector("[data-slot='comment-panel-filters']").getBoundingClientRect().right <= header.querySelector("[data-slot='comment-panel-actions']").getBoundingClientRect().left,
      fits: header.scrollWidth <= header.clientWidth,
      actions: [...header.querySelectorAll("[data-slot='comment-panel-actions'] [data-action]")].map(item => item.dataset.action),
      t3Label: label ? getComputedStyle(label).display !== "none" : false,
      heading: Boolean(element.querySelector("h2")),
      composer: Boolean(element.querySelector("[data-slot='comment-panel-composer']")),
      list: element.querySelector("[data-slot='comment-panel-items']")?.getAttribute("aria-label"),
      filters: [...header.querySelectorAll("[role=radio]")].map(item => item.textContent.trim()),
      color: getComputedStyle(element).color,
    }
  })
  const resize = width => windowHost.evaluate((host, width) => { host.shadowRoot.querySelector(".window").style.cssText += `;width:${width}px;min-width:0` }, width)

  await t.test("All comments opens one row of filters and actions, with no path, no Expand and no composer", async () => {
    await (await menuItem(page, "All comments")).click()
    await panel.waitFor({ timeout: 5000 })
    const header = await windowHost.evaluate(host => [...host.shadowRoot.querySelector("header").children].map(child => child.getAttribute("aria-label") ?? child.textContent.trim()))
    assert.deepEqual(header, ["Comments", "Minimize window"])
    assert.equal(await windowHost.evaluate(host => host.shadowRoot.querySelector(".expand")), null)
    await resize(600)
    await page.waitForTimeout(200)
    const wide = await layout()
    assert.deepEqual({ ...wide, color: undefined }, { oneRow: true, apart: true, fits: true, actions: ["copy-page-prompt", "open-in-t3-code"], t3Label: true, heading: false, composer: false, list: "/", filters: ["Open 2", "Resolved 1"], color: undefined })
    assert.ok(luminance(wide.color) < 100, `light page, dark text: ${wide.color}`)
    assert.equal(await windowHost.evaluate(host => host.style.colorScheme), "light")
    await page.evaluate(() => navigator.clipboard.writeText(""))
    await panel.locator("[data-action='copy-page-prompt']").click()
    assert.equal(await clipboard(), prompt)
    assert.match(await panel.locator("[data-action='copy-page-prompt']").textContent(), /Copied/)
    if (evidence) await windowHost.screenshot({ path: `${evidence}/panel-light-600.png` })
    await resize(320)
    await page.waitForTimeout(200)
    const narrow = await layout()
    assert.deepEqual([narrow.oneRow, narrow.apart, narrow.fits, narrow.t3Label], [true, true, true, false])
    if (evidence) await windowHost.screenshot({ path: `${evidence}/panel-light-320.png` })
    await resize(190)
    await page.waitForTimeout(200)
    const tight = await layout()
    assert.deepEqual([tight.oneRow, tight.apart, tight.fits], [true, true, true])
    await panel.getByRole("button", { name: "Copy prompt" }).click({ trial: true })
    await panel.getByRole("radio", { name: /Open/ }).click({ trial: true })
    await panel.getByRole("radio", { name: /Resolved/ }).click({ trial: true })
    await resize(320)
  })

  await t.test("the panel follows the page into dark and back", async () => {
    await page.evaluate(() => document.documentElement.classList.add("dark"))
    await page.waitForFunction(() => document.querySelector("vitehub-window").style.colorScheme === "dark")
    await page.waitForTimeout(200)
    const dark = await layout()
    assert.ok(luminance(dark.color) > 180, `dark page, light text: ${dark.color}`)
    assert.deepEqual([dark.oneRow, dark.apart, dark.fits], [true, true, true])
    if (evidence) await windowHost.screenshot({ path: `${evidence}/panel-dark-320.png` })
    await resize(600)
    await page.waitForTimeout(200)
    if (evidence) await windowHost.screenshot({ path: `${evidence}/panel-dark-600.png` })
    await page.evaluate(() => document.documentElement.classList.remove("dark"))
    await page.waitForFunction(() => document.querySelector("vitehub-window").style.colorScheme === "light")
    assert.ok(luminance((await layout()).color) < 100)
  })

  await t.test("the bottom-docked panel is clickable at 320px, and the island opens the composer once the sheet is minimized", async () => {
    await page.setViewportSize({ width: 320, height: 720 })
    await panel.getByRole("radio", { name: /Open/ }).click({ trial: true, timeout: 5000 })
    await panel.getByRole("radio", { name: /Resolved/ }).click({ trial: true, timeout: 5000 })
    await panel.getByRole("button", { name: /Copy prompt|Copied/ }).click({ trial: true, timeout: 5000 })
    await panel.getByRole("link", { name: "Open in T3 Code" }).click({ trial: true, timeout: 5000 })
    await windowHost.getByRole("button", { name: "Minimize window" }).click({ timeout: 5000 })
    await page.locator("vitehub-comments [data-slot='comment-page-island-trigger']").click({ timeout: 5000 })
    await page.locator("vitehub-comments textarea[aria-label='Comment']").click({ timeout: 5000 })
    assert.equal(await windowHost.isHidden(), true)
  })

  await t.test("a cached loader without menu or theme sync still exposes Comments actions", async () => {
    await page.goto(`http://127.0.0.1:${port}/?legacy-loader`)
    await tool.getByTitle("Comment on the page (C)").waitFor({ timeout: 5000 })
    const more = tool.getByRole("button", { name: "More" })
    await more.click({ timeout: 5000 })
    const surface = await tool.getByRole("menu").evaluate((menu) => {
      const { backgroundColor, borderRadius, boxShadow } = getComputedStyle(menu)
      return { backgroundColor, borderRadius, boxShadow }
    })
    assert.deepEqual(surface, { backgroundColor: "rgb(23, 23, 23)", borderRadius: "12px", boxShadow: "rgba(0, 0, 0, 0.3) 0px 16px 40px 0px" })
    await tool.getByRole("menuitem", { name: "Hide comments" }).click({ timeout: 5000 })
    await tool.getByRole("button", { name: "Show comments" }).click({ timeout: 5000 })
    await more.click({ timeout: 5000 })
    await tool.getByRole("menuitem", { name: "All comments" }).click({ timeout: 5000 })
    await panel.getByRole("radio", { name: /Resolved/ }).click({ timeout: 5000 })
    await panel.getByText("Fix the bus count").waitFor({ timeout: 5000 })
  })

  await t.test("sign-out is reachable on a short touch screen at every dock", async () => {
    const touch = await browser.newContext({ viewport: { width: 820, height: 360 }, hasTouch: true })
    try {
      await touch.addInitScript(() => {
        const edge = new URLSearchParams(location.search).get("dock")
        if (edge) localStorage.setItem("controls-test-dock", JSON.stringify({ edge, at: 50 }))
      })
      const touchPage = await touch.newPage()
      await touchPage.route("**/sign-out", route => route.fulfill({ status: 204 }))
      for (const edge of ["top", "bottom", "left", "right"]) {
        await touchPage.goto(`http://127.0.0.1:${port}/?signed-in&dock=${edge}`)
        await touchPage.locator("vitehub-tool").getByRole("button", { name: /^Comments/ }).waitFor({ timeout: 5000 })
        assert.equal(await touchPage.locator("vitehub-pill").getAttribute("edge"), edge)
        const account = touchPage.locator("vitehub-account")
        await account.getByRole("button", { name: /^More/ }).tap({ timeout: 5000 })
        const menu = account.getByRole("menu")
        const bounds = await menu.boundingBox()
        assert.ok(bounds.y >= 0 && bounds.y + bounds.height <= 360, `${edge}: ${JSON.stringify(bounds)}`)
        if (edge === "top") assert.ok(await menu.evaluate(element => element.scrollHeight > element.clientHeight))
        await Promise.all([
          touchPage.waitForRequest(request => request.url().endsWith("/sign-out") && request.method() === "POST", { timeout: 5000 }),
          touchPage.waitForEvent("domcontentloaded", { timeout: 5000 }),
          menu.getByRole("menuitem", { name: /^Sign out/ }).tap({ timeout: 5000 }),
        ])
      }
    }
    finally {
      await touch.close()
    }
  })

  await t.test("the pill receives pointer input above native modals and fullscreen", async () => {
    await page.route(`http://127.0.0.1:${port}/?top-layer`, async (route) => {
      const response = await route.fetch()
      const body = (await response.text()).replace("<body>", `<body>
        <dialog id="first-modal"><button>First</button></dialog>
        <dialog id="second-modal"><button>Second</button></dialog>
        <div id="component"></div>
        <script>
          document.querySelector('#second-modal').showModal()
          document.querySelector('#first-modal').showModal()
        </script>`)
      await route.fulfill({ response, body })
    })
    await page.goto(`http://127.0.0.1:${port}/?top-layer`)
    const hitPill = async (target) => {
      const pill = page.locator(`${target} > vitehub-pill`)
      await pill.locator("button.mark").click({ trial: true, timeout: 5000 })
    }
    await hitPill("#first-modal")
    await page.evaluate(() => {
      const second = document.querySelector("#second-modal")
      second.close()
      second.showModal()
      const shadow = document.querySelector("#component").attachShadow({ mode: "open" })
      shadow.innerHTML = '<canvas></canvas><dialog id="shadow-modal"><button>Shadow</button></dialog>'
    })
    await hitPill("#second-modal")

    await page.locator("canvas").evaluate(canvas => canvas.requestFullscreen())
    await hitPill("#second-modal")
    await page.evaluate(() => {
      document.querySelector("#first-modal").close()
      document.querySelector("#second-modal").close()
    })
    await hitPill("canvas")
    await page.evaluate(() => document.exitFullscreen())
    await page.locator("#shadow-modal").evaluate(dialog => dialog.showModal())
    await hitPill("#shadow-modal")
    await page.locator("#shadow-modal").evaluate(dialog => dialog.remove())
    await hitPill("html")
  })

  assert.deepEqual(errors, [])
})
