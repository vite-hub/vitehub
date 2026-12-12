import assert from "node:assert/strict"
import { mkdir, readFile, writeFile } from "node:fs/promises"
import { test } from "node:test"
import { fileURLToPath } from "node:url"
import { chromium } from "playwright-core"
import { createServer } from "vite"

import { overlayAliases, standaloneUI } from "../../overlay.aliases.ts"

const port = Number(process.env.COMMENTS_BROWSER_PORT ?? 4797)
const evidence = process.env.COMMENTS_BROWSER_EVIDENCE
const builtOverlay = new URL("../../dist/overlay/", import.meta.url)
const harness = fileURLToPath(new URL("../harness.ts", import.meta.url))
const handlerFile = fileURLToPath(new URL("../../src/runtime/handler.ts", import.meta.url))

function commentsApi() {
  let comments
  const files = new Map()
  return {
    name: "comments-api",
    configureServer(server) {
      server.middlewares.use(async (req, res, next) => {
        if (!req.url.startsWith("/_vitehub/comments/")) return next()
        const [{ createComments }, { createCommentsHandler }, { H3 }] = await Promise.all([server.ssrLoadModule(harness), server.ssrLoadModule(handlerFile), import("h3")])
        comments ??= await createComments({
          storeAttachment: (file) => {
            files.set(`files/${file.name}`, file)
            return `files/${file.name}`
          },
          readAttachment: key => files.has(key) ? new Blob([files.get(key).data], { type: files.get(key).type }) : null,
        })
        const app = new H3().all("/_vitehub/comments/**", createCommentsHandler({ comments, realtime: false, session: async () => ({ id: "u1", name: "Maxi" }) }))
        const chunks = []
        for await (const chunk of req) chunks.push(chunk)
        const response = await app.fetch(new Request(`http://127.0.0.1:${port}${req.url}`, { method: req.method, headers: req.headers, body: chunks.length ? Buffer.concat(chunks) : undefined }))
        res.writeHead(response.status, Object.fromEntries(response.headers))
        res.end(Buffer.from(await response.arrayBuffer()))
      })
    },
    threads: async () => (await comments.list())[1],
    async stored(ready) {
      for (let tries = 0; tries < 100; tries++) {
        const threads = (await comments.list())[1]
        if (ready(threads)) return threads
        await new Promise(resolve => setTimeout(resolve, 100))
      }
      return (await comments.list())[1]
    },
    files,
  }
}

async function sentPicture(api, body) {
  const thread = (await api.stored(threads => threads.some(item => item.messages[0].body === body))).find(item => item.messages[0].body === body)
  const [key] = thread.messages[0].attachments
  return [...api.files.get(key).data]
}

const highlights = page => page.evaluate(() => Object.fromEntries([...CSS.highlights].map(([name, highlight]) => [name, highlight.size])))

async function menuItem(page, name) {
  const more = page.locator("vitehub-account button.who")
  if (await more.getAttribute("aria-expanded") !== "true") await more.click()
  return page.locator("vitehub-account").getByRole("menuitem", { name })
}

async function drag(page, from, to) {
  await page.mouse.move(from.x, from.y)
  await page.mouse.down()
  await page.mouse.move(to.x, to.y, { steps: 10 })
  await page.mouse.up()
}

test("comments on a page, as in Drop", { timeout: 120_000 }, async (t) => {
  const api = commentsApi()
  const server = await createServer({
    configFile: false,
    logLevel: "warn",
    optimizeDeps: { noDiscovery: true },
    plugins: [standaloneUI(), api],
    resolve: { alias: overlayAliases, dedupe: ["vue"] },
    root: fileURLToPath(new URL("./page", import.meta.url)),
    server: { host: "127.0.0.1", port, strictPort: true },
  })
  await server.listen()
  t.after(() => server.close())
  const browser = await chromium.launch()
  t.after(() => browser.close())
  const page = await browser.newPage({ viewport: { width: 1024, height: 720 }, ...(evidence ? { recordVideo: { dir: evidence, size: { width: 1024, height: 720 } } } : {}) })
  const errors = []
  page.on("pageerror", error => errors.push(error.message))
  await page.goto(`http://127.0.0.1:${port}/`)
  await page.locator("vitehub-comments [data-slot='comment-layer']").waitFor({ state: "attached" })
  const composer = page.locator("vitehub-comments textarea[aria-label='Comment']")

  await t.test("document highlights follow CSS-only themes with a light system preference", async (t) => {
    t.after(() => page.evaluate(() => document.documentElement.removeAttribute("style")))
    await page.emulateMedia({ colorScheme: "light" })
    await page.evaluate(() => document.documentElement.style.cssText = "color-scheme: dark; background: #171717; color: white")
    const colors = () => page.evaluate(() => {
      const context = Object.assign(document.createElement("canvas"), { width: 1, height: 1 }).getContext("2d")
      return ["vh-comment", "vh-comment-resolved", "vh-comment-active", "vh-comment-draft"].map(name => {
        context.clearRect(0, 0, 1, 1)
        context.fillStyle = getComputedStyle(document.querySelector("#first"), `::highlight(${name})`).backgroundColor
        context.fillRect(0, 0, 1, 1)
        return [...context.getImageData(0, 0, 1, 1).data]
      })
    })
    await page.waitForFunction(() => document.querySelector("vitehub-comments").dataset.theme === "dark")
    for (const [red, , , alpha] of await colors()) assert.ok(red > 200 && alpha > 0, "dark-page highlights use light ink")
    await page.evaluate(() => document.documentElement.style.colorScheme = "light")
    await page.waitForFunction(() => document.querySelector("vitehub-comments").dataset.theme === "light")
    for (const [red, , , alpha] of await colors()) assert.ok(red < 100 && alpha > 0, "light-page highlights use dark ink")
    assert.equal(await page.evaluate(() => document.documentElement.dataset.theme), undefined)
    assert.equal(await page.evaluate(() => document.documentElement.classList.contains("dark")), false)
  })

  await t.test("a click on the site's own button reaches it", async () => {
    const target = await page.evaluate(() => {
      const box = document.querySelector(".menu-button").getBoundingClientRect()
      return document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2)?.className
    })
    assert.equal(target, "menu-button")
    await page.locator(".menu-button").click({ timeout: 5000 })
    assert.equal(await page.evaluate(() => document.querySelector("#menu").open), true)
    await page.evaluate(() => document.querySelector("#menu").close())
  })

  await t.test("selected text gets a Comment bar, and the comment keeps the quote highlighted", async () => {
    const box = await page.locator("#first").boundingBox()
    const strong = await page.locator("#first strong").boundingBox()
    await drag(page, { x: box.x + 2, y: box.y + 10 }, { x: strong.x + strong.width * 0.8, y: box.y + 10 })
    assert.match(await page.evaluate(() => getSelection().toString()), /^Most of you/)
    const bar = page.locator("vitehub-comments [data-slot='comment-selection-bar']")
    await bar.waitFor({ timeout: 5000 })
    const comment = bar.getByRole("button", { name: /Comment/ })
    assert.equal(await comment.getAttribute("title"), "Comment on the selected text (C)")
    await comment.click()
    await composer.waitFor({ timeout: 5000 })
    assert.equal((await highlights(page))["vh-comment-draft"], 1)
    await composer.fill("Say which airport")
    const bubble = await page.locator("vitehub-comments [data-slot='comment-card'][data-kind='composer']").evaluate((element) => {
      const send = [...element.querySelectorAll("button")].at(-1)
      const [red, green, blue] = getComputedStyle(send).backgroundColor.match(/\d+/g).map(Number)
      return { outline: getComputedStyle(element).outlineStyle, neutral: Math.max(red, green, blue) - Math.min(red, green, blue) < 8, font: getComputedStyle(element).fontFamily }
    })
    assert.deepEqual({ ...bubble, font: bubble.font.split(",")[0] }, { outline: "none", neutral: true, font: "\"Geist Variable\"" })
    await composer.selectText()
    await composer.evaluate((field) => {
      const clipboardData = new DataTransfer()
      clipboardData.setData("text/plain", "Say which airport?")
      field.dispatchEvent(new ClipboardEvent("paste", { bubbles: true, cancelable: true, clipboardData }))
    })
    await page.waitForFunction(() => CSS.highlights.get("vh-comment")?.size === 1, undefined, { timeout: 5000 })
    const [thread] = await api.stored(threads => threads.length === 1)
    assert.equal(thread.messages[0].body, "Say which airport?")
    assert.equal(thread.anchor.kind, "text")
    assert.match(thread.anchor.exact, /^Most of you/)
  })

  await t.test("the pin sits in the gutter beside the quote and opens its thread", async () => {
    const pin = page.locator("vitehub-comments [data-slot='comment-pin']").first()
    const [pinBox, text] = [await pin.boundingBox(), await page.locator("#first").boundingBox()]
    assert.ok(pinBox.x >= text.x + text.width, "the pin covers no text")
    await pin.click()
    await page.locator("vitehub-comments").getByText("Say which airport").waitFor({ timeout: 5000 })
    await page.keyboard.press("Escape")
  })

  await t.test("a scroll does not repaint the highlights, and a change to the page does", async () => {
    const frames = () => page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))))
    await page.mouse.move(5, 5)
    await page.evaluate(() => {
      document.body.style.paddingBottom = "2000px"
      window.highlightPaints = 0
      const set = CSS.highlights.set.bind(CSS.highlights)
      CSS.highlights.set = (...args) => { window.highlightPaints++; return set(...args) }
    })
    try {
      await frames()
      await page.evaluate(() => { window.highlightPaints = 0 })
      for (const y of [40, 80, 120, 0]) {
        await page.evaluate(top => scrollTo(0, top), y)
        await frames()
      }
      assert.equal(await page.evaluate(() => window.highlightPaints), 0)
      await page.evaluate(() => document.querySelector("#second").append(" More."))
      await page.waitForFunction(() => window.highlightPaints > 0, undefined, { timeout: 5000 })
    }
    finally {
      await page.evaluate(() => { document.body.style.paddingBottom = ""; scrollTo(0, 0) })
    }
  })

  await t.test("every item of the Comments segment centers on the pill's line, in comment mode too", async () => {
    await page.mouse.click(900, 650)
    await page.keyboard.press("Escape")
    if (!await page.evaluate(() => document.documentElement.classList.contains("vitehub-comment-mode"))) await page.keyboard.press("c")
    await page.locator("vitehub-tool").getByRole("button", { name: "Comments: click anywhere on the page" }).waitFor({ timeout: 5000 })
    try {
      const centers = await page.evaluate(() => [...document.querySelector("vitehub-tool").shadowRoot.querySelectorAll(".toolbar button, .toolbar .people")]
        .map(item => { const box = item.getBoundingClientRect(); return [item.className || item.textContent, box.top + box.height / 2] }))
      const line = centers[0][1]
      for (const [name, center] of centers) assert.ok(Math.abs(center - line) <= 0.5, `${name} centers at ${center}, the pill at ${line}`)
    }
    finally {
      await page.keyboard.press("Escape")
    }
  })

  await t.test("in comment mode a drag comments on an area", async () => {
    await page.mouse.click(900, 650)
    await page.keyboard.press("Escape")
    await page.keyboard.press("c")
    await page.locator("vitehub-comments [data-slot='comment-layer-overlay']").waitFor()
    const box = await page.locator("#second").boundingBox()
    await drag(page, { x: box.x + 10, y: box.y + 4 }, { x: box.x + 200, y: box.y + box.height - 4 })
    await composer.waitFor({ timeout: 5000 })
    await composer.fill("This paragraph is too long")
    await composer.press("Enter")
    await page.waitForFunction(() => document.querySelector("vitehub-comment-areas")?.shadowRoot.querySelector("[data-slot='comment-mark-area']"), undefined, { timeout: 5000 })
    const threads = await api.stored(threads => threads.length === 2)
    assert.equal(threads.length, 2)
    assert.ok(threads.some(thread => thread.anchor.kind === "area"))
  })

  await t.test("an area is a soft grey line, and its thread opens in Drop's small card behind a round face", async () => {
    await page.keyboard.press("Escape")
    await page.mouse.move(5, 5)
    await page.waitForFunction(() => {
      const area = document.querySelector("vitehub-comment-areas").shadowRoot.querySelector("[data-slot='comment-mark-area']")
      const style = getComputedStyle(area)
      return area.dataset.status === "open" && style.borderTopWidth === "1px" && style.backgroundColor === "rgba(0, 0, 0, 0)"
    }, undefined, { timeout: 5000 })
    const [red, green, blue, alpha] = await page.evaluate(() => {
      const color = getComputedStyle(document.querySelector("vitehub-comment-areas").shadowRoot.querySelector("[data-slot='comment-mark-area']")).borderTopColor
      const context = Object.assign(document.createElement("canvas"), { width: 1, height: 1 }).getContext("2d")
      context.fillStyle = color
      context.fillRect(0, 0, 1, 1)
      return [...context.getImageData(0, 0, 1, 1).data]
    })
    assert.ok(Math.max(red, green, blue) - Math.min(red, green, blue) <= 4 && alpha > 20 && alpha < 90, `the area line is rgba(${red}, ${green}, ${blue}, ${alpha})`)
    const pin = page.locator("vitehub-comments [data-slot='comment-layer-item'][data-kind='area'] [data-slot='comment-pin']")
    const corners = await pin.evaluate(element => [element, element.querySelector("[data-slot='avatar-stack-item']")].map(node => getComputedStyle(node).borderRadius))
    assert.deepEqual(corners, ["14px", "14px"])
    await pin.click()
    const thread = page.locator("vitehub-comments [data-slot='comment-card'] [data-slot='comment-thread']")
    await thread.waitFor({ timeout: 5000 })
    assert.equal(await thread.getAttribute("data-size"), "sm")
    const card = await thread.evaluate((element) => {
      const style = getComputedStyle(element.parentElement)
      return { corners: [style.borderTopLeftRadius, style.borderTopRightRadius, style.borderBottomRightRadius, style.borderBottomLeftRadius].sort(), width: element.parentElement.offsetWidth }
    })
    assert.deepEqual(card, { corners: ["16px", "16px", "16px", "6px"], width: 340 })
    await page.keyboard.press("Escape")
  })

  await t.test("a drag past the end of a short page draws no area that would be cut", async () => {
    await page.mouse.click(900, 650)
    await page.keyboard.press("Escape")
    if (!await page.evaluate(() => document.documentElement.classList.contains("vitehub-comment-mode"))) await page.keyboard.press("c")
    await page.locator("vitehub-comments [data-slot='comment-layer-overlay']").waitFor()
    const box = await page.locator("#second").boundingBox()
    const body = await page.locator("body").boundingBox()
    assert.ok(body.y + body.height < 680, "the test page ends above the drag")
    await drag(page, { x: box.x + 300, y: box.y + 4 }, { x: box.x + 500, y: 680 })
    await page.waitForTimeout(300)
    assert.equal(await composer.count(), 0)
    assert.equal((await api.threads()).length, 2)
  })

  await t.test("a growing area comment stays inside the viewport", async () => {
    if (!await page.evaluate(() => document.documentElement.classList.contains("vitehub-comment-mode"))) await page.keyboard.press("c")
    await page.locator("vitehub-comments [data-slot='comment-layer-overlay']").waitFor()
    const box = await page.locator("#second").boundingBox()
    await drag(page, { x: box.x + 300, y: box.y + 4 }, { x: box.x + 500, y: box.y + box.height - 4 })
    await composer.waitFor({ timeout: 5000 })
    const card = page.locator("vitehub-comments [data-slot='comment-card'][data-kind='composer']")
    assert.equal(await card.getAttribute("data-positioned"), "")
    const before = await card.boundingBox()
    await composer.fill(Array.from({ length: 9 }, (_, line) => `Line ${line + 1}`).join("\n"))
    await page.waitForTimeout(200)
    const after = await card.boundingBox()
    assert.ok(after.height > before.height)
    assert.ok(after.y >= 8 && after.y + after.height <= 720 - 8)
    await composer.press("Escape")
    await composer.press("Escape")
    await composer.waitFor({ state: "detached", timeout: 5000 })
  })

  await t.test("Enter comments on the focused element, and the focus goes back to it after the comment", async () => {
    await page.mouse.click(900, 650)
    await page.keyboard.press("Escape")
    if (!await page.evaluate(() => document.documentElement.classList.contains("vitehub-comment-mode"))) await page.keyboard.press("c")
    await page.locator(".menu-button").focus()
    await page.keyboard.press("Enter")
    await composer.waitFor({ timeout: 5000 })
    await composer.fill("Rename the menu")
    await composer.press("Escape")
    const status = page.locator("vitehub-comments [data-slot='comment-composer-status']")
    assert.equal(await status.textContent(), "Press Esc again to discard.")
    assert.ok((await status.boundingBox()).height > 0, "the hint shows")
    await composer.press("Escape")
    await composer.waitFor({ state: "detached", timeout: 5000 })
    assert.equal(await page.evaluate(() => document.activeElement?.className), "menu-button")
  })

  await t.test("on a narrow screen a new comment stays on screen", async (t) => {
    const content = page.locator("main")
    await content.evaluate(element => element.style.minHeight = "100vh")
    t.after(() => content.evaluate(element => element.style.removeProperty("min-height")))
    if (!await page.evaluate(() => document.documentElement.classList.contains("vitehub-comment-mode"))) await page.keyboard.press("c")
    await page.locator("vitehub-comments [data-slot='comment-layer-overlay']").waitFor()
    for (const rootSize of [16, 10]) {
      await page.evaluate(size => { document.documentElement.style.fontSize = `${size}px` }, rootSize)
      for (const width of [375, 390]) {
        await page.setViewportSize({ width, height: 720 })
        for (const [x, y] of [[100, 60], [180, 150], [200, 60], [width - 10, 30], [180, 600]]) {
          await page.mouse.click(x, y)
          await composer.waitFor({ timeout: 5000 })
          const bubble = page.locator("vitehub-comments [data-slot='comment-card'][data-kind='composer']")
          await bubble.evaluate(card => Promise.all(card.getAnimations().map(animation => animation.finished)))
          await composer.fill("A visible Send button")
          const card = await bubble.boundingBox()
          assert.ok(card.x >= 0 && card.x + card.width <= width, `at x ${x} in ${width}px (${rootSize}px root) the card is at ${card.x}..${card.x + card.width}`)
          const send = bubble.locator("button[aria-label='Comment']")
          assert.equal(await send.isEnabled(), true)
          const button = await send.boundingBox()
          assert.ok(button.x >= 0 && button.x + button.width <= width, `Send is at ${button.x}..${button.x + button.width}`)
          const pin = await page.locator("vitehub-comments [data-slot='comment-pin'][data-draft='true']").boundingBox()
          assert.ok(Math.abs(pin.x - x) < 1 && Math.abs(pin.y + pin.height - y) < 1, `the pin stays on its anchor at (${x}, ${y})`)
          assert.ok(Math.max(card.x - pin.x - pin.width, pin.x - card.x - card.width, card.y - pin.y - pin.height, pin.y - card.y - card.height) >= 7.5,
            `the card clears the pin at (${x}, ${y}) in ${width}px (${rootSize}px root)`)
          await composer.fill("")
          await page.keyboard.press("Escape")
          await composer.waitFor({ state: "detached", timeout: 5000 })
        }
      }
    }
    await page.evaluate(() => { document.documentElement.style.fontSize = "" })
    await page.setViewportSize({ width: 1024, height: 720 })
  })

  await t.test("the island at the top centre comments on the whole page, with no pin", async () => {
    const island = page.locator("vitehub-comments [data-slot='comment-page-island']")
    const trigger = island.locator("[data-slot='comment-page-island-trigger']")
    const commentMode = () => page.evaluate(() => document.documentElement.classList.contains("vitehub-comment-mode"))
    await page.evaluate(() => { document.documentElement.style.fontSize = "" })
    await page.setViewportSize({ width: 1024, height: 720 })
    if (await composer.count()) {
      await composer.fill("")
      await page.keyboard.press("Escape")
      await composer.waitFor({ state: "detached", timeout: 5000 })
    } else await page.keyboard.press("Escape")
    if (await commentMode()) await page.keyboard.press("c")
    await page.waitForFunction(() => document.querySelector("vitehub-comments").shadowRoot.querySelector("[data-slot='comment-page-island']").dataset.state === "none", undefined, { timeout: 2000 })
    await page.waitForFunction(() => !document.querySelector("vitehub-comments").shadowRoot.querySelector("[data-slot='comment-page-island-card']"), undefined, { timeout: 2000 })

    await page.keyboard.press("c")
    await page.waitForFunction(() => document.querySelector("vitehub-comments").shadowRoot.querySelector("[data-slot='comment-page-island']").dataset.state === "hint")
    await page.waitForFunction(() => document.querySelector("vitehub-comments").shadowRoot.querySelector("[data-slot='comment-page-island-card']").style.translate, undefined, { timeout: 2000 })
    await page.waitForFunction(() => {
      const card = document.querySelector("vitehub-comments").shadowRoot.querySelector("[data-slot='comment-page-island-card']")
      return !card.style.translate && !card.style.clipPath && !card.style.opacity
    }, undefined, { timeout: 3000 })
    assert.match(await trigger.innerText(), /Comment on the whole page/)
    const hint = await trigger.boundingBox()
    assert.ok(Math.abs(hint.x + hint.width / 2 - 512) < 1, `the island centers at ${hint.x + hint.width / 2}`)
    assert.ok(hint.y >= 11.5 && hint.y < 13, `the island sits ${hint.y}px from the top`)
    assert.equal(Math.round(hint.height), 32)

    await trigger.click()
    await page.waitForFunction(() => document.querySelector("vitehub-comments").shadowRoot.querySelector("[data-slot='comment-page-island']").dataset.state === "open")
    const field = island.locator("textarea[aria-label='Comment']")
    await page.waitForFunction(() => document.querySelector("vitehub-comments").shadowRoot.activeElement?.closest("[data-slot='comment-page-island']"), undefined, { timeout: 2000 })
    assert.equal(await page.locator("vitehub-comments [data-slot='comment-layer-item'][data-kind='page']").count(), 0, "no pin for the whole-page draft")
    await page.waitForFunction(() => !document.querySelector("vitehub-comments").shadowRoot.querySelector("[data-slot='comment-page-island-card']").style.width, undefined, { timeout: 5000 })
    const card = await island.locator("[data-slot='comment-page-island-card']").boundingBox()
    assert.ok(Math.abs(card.width - 340) < 1 && Math.abs(card.x + card.width / 2 - 512) < 1, `the open card is ${card.width}px at ${card.x}`)
    if (evidence) await page.screenshot({ path: `${evidence}/island-open.png` })

    await field.fill("About the whole page")
    await field.press("Enter")
    const threads = await api.stored(threads => threads.some(item => item.messages[0].body === "About the whole page"))
    assert.equal(threads.find(item => item.messages[0].body === "About the whole page").anchor.kind, "page")
    await page.waitForFunction(() => document.querySelector("vitehub-comments").shadowRoot.querySelector("[data-slot='comment-page-island']").dataset.state === "hint", undefined, { timeout: 5000 })
    assert.equal(await page.locator("vitehub-comments [data-slot='comment-layer-item'][data-kind='page']").count(), 0, "no pin for the whole-page thread")

    await page.keyboard.press("c")
    await page.waitForFunction(() => document.querySelector("vitehub-comments").shadowRoot.querySelector("[data-slot='comment-page-island']").dataset.state === "count")
    await page.waitForFunction(() => document.querySelector("vitehub-comments").shadowRoot.querySelector("[data-slot='comment-page-island-label']").style.width, undefined, { timeout: 2000 })
    await page.waitForFunction(() => {
      const label = document.querySelector("vitehub-comments").shadowRoot.querySelector("[data-slot='comment-page-island-label']")
      return !label.style.width && label.textContent === "1"
    }, undefined, { timeout: 5000 })
    assert.equal(await island.locator("[data-slot='comment-page-island-faces'] [data-slot='avatar-stack-item']").count(), 1)
    assert.equal(await trigger.getAttribute("aria-label"), "1 comment on the whole page")

    await trigger.click()
    await page.waitForFunction(() => document.querySelector("vitehub-comments").shadowRoot.querySelector("[data-slot='comment-page-island']").dataset.state === "open")
    await island.locator("[data-slot='comment-page-island-item']").first().click()
    await island.locator("[data-slot='comment-thread']").waitFor({ timeout: 5000 })
    assert.match(await island.locator("[data-slot='comment-thread']").innerText(), /About the whole page/)
    await page.keyboard.press("Escape")
    await page.mouse.click(900, 650)
    await page.waitForFunction(() => document.querySelector("vitehub-comments").shadowRoot.querySelector("[data-slot='comment-page-island']").dataset.state === "count", undefined, { timeout: 5000 })
  })

  await t.test("the island reading surface opens at once, including under reduced motion", async () => {
    const trigger = page.locator("vitehub-comments [data-slot='comment-page-island-trigger']")
    try {
      for (const reducedMotion of ["no-preference", "reduce"]) {
        await page.emulateMedia({ reducedMotion })
        const opened = await trigger.evaluate(async (button) => {
          button.click()
          await Promise.resolve()
          const card = button.parentElement
          const content = card.querySelector("[data-slot='comment-page-island-content']")
          const animations = card.getAnimations().length + (content?.getAnimations().length ?? 0)
          card.dispatchEvent(new PointerEvent("pointerover", { bubbles: true, composed: true }))
          await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))
          return {
            expanded: button.getAttribute("aria-expanded"),
            rowVisible: content?.querySelector("button")?.getBoundingClientRect().height > 0,
            animations,
            springs: [card.style.translate, card.style.scale, card.style.clipPath, card.style.width].join(""),
          }
        })
        assert.deepEqual(opened, { expanded: "true", rowVisible: true, animations: 0, springs: "" })
        await page.keyboard.press("Escape")
        await trigger.locator("xpath=..").locator("[data-slot='comment-page-island-content']").waitFor({ state: "detached" })
      }
    }
    finally {
      await page.emulateMedia({ reducedMotion: "no-preference" })
    }
  })

  await t.test("the top island previews attachments and keeps removal in reach at 375px", async (t) => {
    t.after(async () => {
      await page.evaluate(() => document.documentElement.style.removeProperty("font-size"))
      await page.setViewportSize({ width: 1024, height: 720 })
    })
    await page.setViewportSize({ width: 375, height: 720 })
    await page.evaluate(() => { document.documentElement.style.fontSize = "20px" })
    await page.keyboard.press("c")
    const island = page.locator("vitehub-comments [data-slot='comment-page-island']")
    await island.locator("[data-slot='comment-page-island-trigger']").click()
    await island.locator("input[type='file']").setInputFiles({
      name: "preview.png", mimeType: "image/png",
      buffer: Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=", "base64"),
    })
    await island.getByRole("button", { name: /^Show .*picture/ }).hover({ timeout: 5000 })
    const preview = island.getByRole("button", { name: "Preview preview.png" })
    const dialog = page.locator("vitehub-comments").getByRole("dialog", { name: "preview.png" })
    await preview.click({ timeout: 5000 })
    await dialog.getByRole("img", { name: "preview.png" }).waitFor({ timeout: 5000 })
    await page.keyboard.press("Escape")
    await dialog.waitFor({ state: "detached", timeout: 5000 })
    assert.ok(await preview.evaluate(button => button.getRootNode().activeElement === button))
    const remove = island.getByRole("button", { name: "Remove preview.png" })
    await remove.click({ timeout: 5000 })
    await remove.waitFor({ state: "detached" })
    await page.keyboard.press("Escape")
    await page.keyboard.press("c")
  })

  await t.test("two quotes of one paragraph get two pins that each take a click", async () => {
    await page.mouse.click(900, 650)
    await page.keyboard.press("Escape")
    if (await page.evaluate(() => document.documentElement.classList.contains("vitehub-comment-mode"))) await page.keyboard.press("c")
    await page.evaluate(() => {
      const text = document.querySelector("#first").lastChild
      const range = document.createRange()
      range.setStart(text, text.data.indexOf("worth"))
      range.setEnd(text, text.data.indexOf("worth") + "worth staying".length)
      getSelection().removeAllRanges()
      getSelection().addRange(range)
    })
    await page.locator("vitehub-comments [data-slot='comment-selection-bar']").waitFor({ timeout: 5000 })
    await page.keyboard.press("c")
    await composer.fill("Second quote")
    await composer.press("Enter")
    await composer.waitFor({ state: "detached", timeout: 5000 })
    const pins = page.locator("vitehub-comments [data-slot='comment-pin'][aria-label*='quote'], vitehub-comments [data-slot='comment-pin'][aria-label*='airport']")
    await page.waitForFunction(() => document.querySelector("vitehub-comments").shadowRoot.querySelectorAll("[data-slot='comment-pin'][aria-label*='Second quote']").length === 1)
    const boxes = await pins.evaluateAll(elements => elements.map((pin) => {
      const box = pin.getBoundingClientRect()
      const hit = pin.getRootNode().elementFromPoint(box.x + box.width / 2, box.y + box.height / 2)
      return { label: pin.getAttribute("aria-label"), y: box.y, hit: hit?.closest("[data-slot='comment-pin']") === pin }
    }))
    assert.equal(boxes.length, 2)
    assert.ok(Math.abs(boxes[0].y - boxes[1].y) >= 28, JSON.stringify(boxes))
    assert.ok(boxes.every(box => box.hit), JSON.stringify(boxes))
    const height = Math.ceil(Math.max(...boxes.map(box => box.y))) + 20
    await page.setViewportSize({ width: 1024, height })
    await page.waitForTimeout(200)
    const low = await pins.evaluateAll(elements => elements.map(pin => pin.getBoundingClientRect().bottom))
    await page.setViewportSize({ width: 1024, height: 720 })
    assert.ok(low.every(bottom => bottom <= height), `pins end at ${low} in a ${height}px screen`)
  })

  await t.test("highlights the page and comments with a picture of the strokes", async () => {
    await page.evaluate(() => getSelection().removeAllRanges())
    await page.mouse.click(900, 600)
    await page.keyboard.press("b")
    const layer = page.locator("vitehub-marker .layer")
    await layer.waitFor({ timeout: 5000 })
    assert.equal(await page.evaluate(() => document.elementFromPoint(300, 200)?.localName), "vitehub-marker")
    const line = await page.evaluate(() => {
      const box = document.querySelector("#second").getBoundingClientRect()
      return { left: box.left + 4, right: box.left + 300, y: box.top + 14 }
    })
    assert.equal(await page.evaluate(({ x, y }) => document.elementFromPoint(x, y)?.localName, { x: line.left, y: line.y }), "vitehub-marker")
    await drag(page, { x: line.left, y: line.y }, { x: line.right, y: line.y })
    if (evidence) await page.screenshot({ path: `${evidence}/highlight-drawing.png` })
    await page.locator("vitehub-tool button", { hasText: "Done" }).click()
    await composer.waitFor({ timeout: 10000 })
    assert.equal(await layer.evaluate(element => element.hasAttribute("data-frozen")), true)
    await composer.fill("This flight is wrong")
    if (evidence) await page.screenshot({ path: `${evidence}/highlight-comment.png` })
    await composer.press("Enter")
    await composer.waitFor({ state: "detached", timeout: 10000 })
    await page.locator("vitehub-marker").waitFor({ state: "detached", timeout: 5000 })
    const thread = (await api.stored(threads => threads.some(item => item.messages[0].body === "This flight is wrong"))).find(item => item.messages[0].body === "This flight is wrong")
    assert.equal(thread.anchor.kind, "area")
    const [key] = thread.messages[0].attachments
    const file = api.files.get(key)
    assert.equal(file.type, "image/webp")
    if (evidence) await writeFile(`${evidence}/highlight-picture.webp`, file.data)
    const picture = await page.evaluate(async ({ bytes, at }) => {
      const bitmap = await createImageBitmap(new Blob([new Uint8Array(bytes)], { type: "image/webp" }))
      const canvas = new OffscreenCanvas(bitmap.width, bitmap.height)
      const context = canvas.getContext("2d")
      context.drawImage(bitmap, 0, 0)
      const row = (y, from, to) => context.getImageData(from, y, to - from, 1).data
      const pink = (data) => {
        let count = 0
        for (let index = 0; index < data.length; index += 4) if (data[index] > 220 && data[index] - data[index + 1] > 30 && data[index + 2] > 180) count++
        return count
      }
      return { width: bitmap.width, height: bitmap.height, ink: pink(row(at.y, at.left, at.right)), blank: pink(row(at.y + 120, at.left, at.right)) }
    }, { bytes: [...file.data], at: { left: Math.round(line.left), right: Math.round(line.right), y: Math.round(line.y) } })
    assert.deepEqual([picture.width, picture.height], [1024, 720])
    assert.ok(picture.ink > 60, `${picture.ink} pink pixels on the highlighted line`)
    assert.equal(picture.blank, 0)
  })

  await t.test("draws with the pen, an arrow, and a label, in four colors, and the picture carries each", async () => {
    const tips = await browser.newPage({ viewport: { width: 1024, height: 720 } })
    try {
      await tips.goto(`http://127.0.0.1:${port}/`)
      await tips.locator("vitehub-comments [data-slot='comment-layer']").waitFor({ state: "attached" })
      await tips.mouse.click(900, 600)
      await tips.keyboard.press("b")
      const layer = tips.locator("vitehub-marker .layer")
      await layer.waitFor({ timeout: 5000 })
      const pick = label => tips.locator(`vitehub-tool button[aria-label='${label}']`).click()
      const line = await tips.evaluate(() => {
        const box = document.querySelector("#second").getBoundingClientRect()
        return { left: box.left + 4, right: box.left + 300, y: box.top + 14 }
      })
      await drag(tips, { x: line.left, y: line.y }, { x: line.right, y: line.y })
      await tips.keyboard.press("p")
      await pick("Blue ink")
      await drag(tips, { x: 220, y: 470 }, { x: 420, y: 470 })
      await pick("Arrow")
      await pick("Green ink")
      await drag(tips, { x: 460, y: 600 }, { x: 620, y: 480 })
      await tips.keyboard.press("t")
      await pick("Amber ink")
      await tips.mouse.click(660, 560)
      await tips.keyboard.type("Too big")
      assert.equal(await tips.locator("vitehub-marker input[aria-label='Label']").inputValue(), "Too big")
      if (evidence) await tips.screenshot({ path: `${evidence}/tips-typing.png` })
      await tips.keyboard.press("Enter")
      await tips.locator("vitehub-marker .label").waitFor({ timeout: 5000 })
      assert.equal(await tips.locator("vitehub-marker path.marker").count(), 1)
      assert.equal(await tips.locator("vitehub-marker path.pen").count(), 1)
      assert.equal(await tips.locator("vitehub-marker path.arrow").count(), 1)
      assert.equal(await tips.locator("vitehub-tool button[aria-label='Text']").getAttribute("aria-pressed"), "true")
      if (evidence) await tips.screenshot({ path: `${evidence}/tips-drawing.png` })

      await tips.locator("vitehub-tool button", { hasText: "Done" }).click()
      const box = tips.locator("vitehub-comments textarea[aria-label='Comment']")
      await box.waitFor({ timeout: 10000 })
      await box.fill("Each tip, in its color")
      if (evidence) await tips.screenshot({ path: `${evidence}/tips-comment.png` })
      await box.press("Enter")
      const bytes = await sentPicture(api, "Each tip, in its color")
      const counts = await tips.evaluate(async ({ bytes, at }) => {
        const blob = new Blob([new Uint8Array(bytes)], { type: "image/webp" })
        const bitmap = await createImageBitmap(blob)
        const canvas = new OffscreenCanvas(bitmap.width, bitmap.height)
        const context = canvas.getContext("2d")
        context.drawImage(bitmap, 0, 0)
        const count = (left, top, width, height, test) => {
          const data = context.getImageData(left, top, width, height).data
          let found = 0
          for (let index = 0; index < data.length; index += 4) if (test(data[index], data[index + 1], data[index + 2])) found++
          return found
        }
        return {
          size: [bitmap.width, bitmap.height],
          picture: [...new Uint8Array(await blob.arrayBuffer())],
          pink: count(at.left, at.y - 2, at.right - at.left, 4, (r, g, b) => r > 220 && r - g > 30 && b > 180),
          blue: count(230, 466, 180, 8, (r, g, b) => b > 180 && r < 80 && g < 140),
          green: count(500, 500, 100, 90, (r, g, b) => g > 120 && r < 60 && b < 110),
          amber: count(655, 548, 20, 24, (r, g, b) => r > 220 && g > 130 && g < 180 && b < 60),
          dark: count(660, 548, 70, 24, (r, g, b) => r < 40 && g < 40 && b < 40),
          blank: count(220, 420, 400, 20, (r, g, b) => !(r > 240 && g > 240 && b > 240)),
        }
      }, { bytes, at: { left: Math.round(line.left), right: Math.round(line.right), y: Math.round(line.y) } })
      if (evidence) await writeFile(`${evidence}/tips-picture.webp`, Buffer.from(counts.picture))
      assert.deepEqual(counts.size, [1024, 720])
      assert.ok(counts.pink > 60, `${counts.pink} pink pixels on the marked line`)
      assert.ok(counts.blue > 150, `${counts.blue} blue pixels on the pen's line`)
      assert.ok(counts.green > 100, `${counts.green} green pixels on the arrow`)
      assert.ok(counts.amber > 100, `${counts.amber} amber pixels in the label`)
      assert.ok(counts.dark > 20, `${counts.dark} dark pixels of the label's words`)
      assert.equal(counts.blank, 0)
    }
    finally {
      await tips.close()
    }
  })

  await t.test("the picture keeps sticky and fixed parts of a scrolled page where they are on screen", async () => {
    const scrolled = await browser.newPage({ viewport: { width: 1024, height: 720 } })
    try {
      await scrolled.goto(`http://127.0.0.1:${port}/`)
      await scrolled.locator("vitehub-comments [data-slot='comment-layer']").waitFor({ state: "attached" })
      await scrolled.evaluate(() => {
        const header = document.createElement("header")
        header.style.cssText = "position:sticky;top:0;height:48px;background:rgb(18,52,86)"
        document.body.prepend(header)
        const tall = document.createElement("div")
        tall.style.height = "2000px"
        document.body.append(tall)
        scrollTo(0, 600)
      })
      await scrolled.mouse.click(900, 400)
      await scrolled.keyboard.press("b")
      await scrolled.locator("vitehub-marker .layer").waitFor({ timeout: 5000 })
      await drag(scrolled, { x: 300, y: 300 }, { x: 600, y: 300 })
      await scrolled.locator("vitehub-tool button", { hasText: "Done" }).click()
      const box = scrolled.locator("vitehub-comments textarea[aria-label='Comment']")
      await box.waitFor({ timeout: 10000 })
      await box.fill("The header stays on top")
      await box.press("Enter")
      const bytes = await sentPicture(api, "The header stays on top")
      const colors = await scrolled.evaluate(async (bytes) => {
        const bitmap = await createImageBitmap(new Blob([new Uint8Array(bytes)], { type: "image/webp" }))
        const canvas = new OffscreenCanvas(bitmap.width, bitmap.height)
        const context = canvas.getContext("2d")
        context.drawImage(bitmap, 0, 0)
        const pixel = (x, y) => [...context.getImageData(x, y, 1, 1).data.slice(0, 3)]
        return { header: pixel(500, 20), menu: pixel(30, 680), size: [bitmap.width, bitmap.height] }
      }, bytes)
      if (evidence) await scrolled.screenshot({ path: `${evidence}/highlight-scrolled.png` })
      assert.deepEqual(colors.size, [1024, 720])
      assert.ok(colors.header.every((channel, index) => Math.abs(channel - [18, 52, 86][index]) < 12), `header ${colors.header}`)
      assert.ok(colors.menu.every(channel => channel > 200 && channel < 250), `menu button ${colors.menu}`)
    }
    finally {
      await scrolled.close()
    }
  })

  await t.test("a tap on the Comment bar comments on the selected text", async () => {
    const touch = await browser.newPage({ viewport: { width: 390, height: 720 }, hasTouch: true })
    try {
      await touch.goto(`http://127.0.0.1:${port}/`)
      await touch.locator("vitehub-comments [data-slot='comment-layer']").waitFor({ state: "attached" })
      await touch.evaluate(() => {
        const range = document.createRange()
        range.selectNodeContents(document.querySelector("#second"))
        getSelection().removeAllRanges()
        getSelection().addRange(range)
      })
      const button = touch.locator("vitehub-comments [data-slot='comment-selection-bar-action']")
      await button.waitFor({ timeout: 5000 })
      await button.hover()
      assert.equal(await button.evaluate(element => getComputedStyle(element).backgroundColor), "rgba(0, 0, 0, 0)")
      await touch.emulateMedia({ reducedMotion: "reduce" })
      assert.doesNotMatch(await button.evaluate(element => getComputedStyle(element).transitionProperty), /scale/)
      await touch.evaluate(() => addEventListener("pointerdown", () => getSelection().removeAllRanges(), { capture: true }))
      await button.tap()
      await touch.locator("vitehub-comments textarea[aria-label='Comment']").waitFor({ timeout: 5000 })
      assert.equal((await highlights(touch))["vh-comment-draft"], 1)
    }
    finally {
      await touch.close()
    }
  })

  await t.test("on a touch screen the Comment bar goes above text that ends near the bottom edge, clear of the system menu", async () => {
    const touch = await browser.newPage({ viewport: { width: 390, height: 720 }, hasTouch: true })
    try {
      await touch.goto(`http://127.0.0.1:${port}/`)
      await touch.locator("vitehub-comments [data-slot='comment-layer']").waitFor({ state: "attached" })
      const end = await touch.evaluate(() => {
        const second = document.querySelector("#second")
        const range = document.createRange()
        range.selectNodeContents(second)
        second.style.marginTop = `${parseFloat(getComputedStyle(second).marginTop) + 700 - range.getBoundingClientRect().bottom}px`
        getSelection().removeAllRanges()
        getSelection().addRange(range)
        return range.getBoundingClientRect().bottom
      })
      assert.ok(Math.abs(end - 700) < 2, `selection ends at ${end}`)
      const button = touch.locator("vitehub-comments [data-slot='comment-selection-bar-action']")
      await button.waitFor({ timeout: 5000 })
      await touch.locator("vitehub-comments [data-slot='comment-selection-bar']").evaluate(bar => new Promise((resolve) => {
        const check = () => (bar.style.translate || bar.style.clipPath || bar.style.opacity ? requestAnimationFrame(check) : resolve())
        check()
      }))
      const box = await touch.locator("vitehub-comments [data-slot='comment-selection-bar']").boundingBox()
      assert.ok(box.y >= 0 && box.y + box.height <= 720, `bar from ${box.y} to ${box.y + box.height}`)
      const start = await touch.evaluate(() => getSelection().getRangeAt(0).getBoundingClientRect().top)
      assert.ok(start - (box.y + box.height) >= 63, `bar ends at ${box.y + box.height}, text starts at ${start}`)
      const cdp = await touch.context().newCDPSession(touch)
      await cdp.send("DOM.getDocument", { depth: -1, pierce: true })
      await cdp.send("CSS.enable")
      const { result } = await cdp.send("Runtime.evaluate", { expression: `(() => {
        const tool = document.querySelector("vitehub-tool")
        for (const root of [tool.shadowRoot, tool].filter(Boolean)) {
          const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT)
          for (let node = walker.nextNode(); node; node = walker.nextNode()) if (node.textContent.trim() === "Comments") return node.parentElement
        }
      })()` })
      const { nodeId } = await cdp.send("DOM.requestNode", { objectId: result.objectId })
      const { fonts } = await cdp.send("CSS.getPlatformFontsForNode", { nodeId })
      assert.ok(fonts.length > 0 && fonts.every(font => !/serif/i.test(font.familyName) || /sans/i.test(font.familyName)), `toolbar fonts ${fonts.map(font => font.familyName)}`)
      if (evidence) await touch.screenshot({ path: `${evidence}/touch-bar-near-bottom.png` })
      await button.tap()
      await touch.locator("vitehub-comments textarea[aria-label='Comment']").waitFor({ timeout: 5000 })
    }
    finally {
      await touch.close()
    }
  })

  await t.test("the Comment bar keeps its size and stays on screen when the page's root text is larger", async () => {
    const large = await browser.newPage({ viewport: { width: 1024, height: 720 } })
    try {
      await large.goto(`http://127.0.0.1:${port}/`)
      await large.locator("vitehub-comments [data-slot='comment-layer']").waitFor({ state: "attached" })
      await large.evaluate(() => {
        document.documentElement.style.fontSize = "24px"
        const first = document.querySelector("#first")
        Object.assign(first.style, { position: "fixed", left: "0", top: "20px", margin: "0" })
        const range = document.createRange()
        range.selectNodeContents(first.querySelector("strong"))
        getSelection().removeAllRanges()
        getSelection().addRange(range)
      })
      const bar = large.locator("vitehub-comments [data-slot='comment-selection-bar']")
      await bar.waitFor({ timeout: 5000 })
      await large.waitForTimeout(200)
      const box = await bar.boundingBox()
      assert.equal(Math.round(box.height), 38)
      assert.ok(box.x >= 0 && box.y >= 0 && box.x + box.width <= 1024 && box.y + box.height <= 720, `bar at ${JSON.stringify(box)}`)
    }
    finally {
      await large.close()
    }
  })

  await t.test("with comments hidden, a new comment shows for a moment, then pops out, and the others stay hidden", async () => {
    await page.mouse.click(900, 650)
    await page.keyboard.press("Escape")
    await page.keyboard.press("Escape")
    await page.mouse.move(5, 5)
    const items = page.locator("vitehub-comments [data-slot='comment-layer-item']:not([data-draft])")
    const areas = () => page.evaluate(() => document.querySelector("vitehub-comment-areas").shadowRoot.querySelectorAll("[data-slot='comment-mark-area']").length)
    const all = await items.count()
    assert.ok(all >= 3, `${all} pins before the eye`)
    if (evidence) await page.screenshot({ path: `${evidence}/hidden-0-all.png` })
    const eye = page.locator("vitehub-tool button.eye")
    assert.equal(await eye.count(), 0)
    await (await menuItem(page, "Hide comments")).click()
    assert.equal(await eye.getAttribute("aria-label"), "Show comments")
    assert.equal(await eye.getAttribute("title"), "Comments are hidden. Show comments (Shift+C)")
    await page.waitForFunction(() => document.querySelectorAll("vitehub-comments").length && !document.querySelector("vitehub-comments").shadowRoot.querySelector("[data-slot='comment-layer-item']"), undefined, { timeout: 5000 })
    assert.equal(await areas(), 0)
    assert.equal((await highlights(page))["vh-comment"] ?? 0, 0)
    assert.equal(await page.evaluate(() => localStorage.getItem("vitehub-comments-visibility")), "hidden")
    const island = page.locator("vitehub-comments [data-slot='comment-page-island']")
    assert.equal(await island.getAttribute("data-state"), "none", "the island hides with the comments")
    if (evidence) await page.screenshot({ path: `${evidence}/hidden-1-eye.png` })

    await page.keyboard.press("c")
    await page.locator("vitehub-comments [data-slot='comment-layer-overlay']").waitFor()
    assert.equal(await island.getAttribute("data-state"), "hint", "comment mode still offers the whole page while comments are hidden")
    const liveCard = island.locator("[data-slot='comment-page-island-card']:not([data-motion=none])")
    assert.equal(await liveCard.locator("[data-slot='comment-page-island-faces']").count(), 0)
    assert.equal(await liveCard.locator("[data-slot='comment-page-island-trigger']").getAttribute("aria-label"), "Comment on the whole page")
    const box = await page.locator("#second").boundingBox()
    await page.mouse.click(box.x + box.width - 40, box.y + 8)
    await composer.waitFor({ timeout: 5000 })
    assert.equal(await items.count(), 0)
    await composer.fill("Only this one shows")
    await composer.press("Enter")
    await page.mouse.move(5, 5)
    await items.first().locator("[data-slot='comment-pin']").waitFor({ timeout: 5000 })
    await page.evaluate(() => {
      const root = document.querySelector("vitehub-comments").shadowRoot
      const start = performance.now()
      const log = window.pinLog = []
      const record = () => {
        const pins = [...root.querySelectorAll("[data-slot='comment-layer-item']:not([data-draft], [data-motion=none])")].filter(item => item.querySelector("[data-slot='comment-pin']"))
        const copy = root.querySelector("[data-slot='comment-layer-item'][data-motion=none]")
        const entry = { at: performance.now() - start, count: pins.length, leaving: pins.some(item => item.dataset.leaving === "true"), hidden: pins.some(item => item.style.opacity === "0"), copy: Boolean(copy) }
        const last = log.at(-1)
        if (!last || last.count !== entry.count || last.leaving !== entry.leaving || last.copy !== entry.copy) log.push(entry)
      }
      record()
      new MutationObserver(record).observe(root, { subtree: true, childList: true, attributes: true, attributeFilter: ["data-leaving", "style"] })
    })
    assert.equal(await items.count(), 1)
    assert.match(await items.first().locator("[data-slot='comment-pin']").getAttribute("aria-label"), /Only this one shows/)
    assert.equal(await eye.getAttribute("aria-label"), "Show comments")
    if (evidence) await page.screenshot({ path: `${evidence}/hidden-2-flash.png` })

    await page.waitForFunction(() => window.pinLog.at(-1).count === 0, undefined, { timeout: 5000 })
    const log = await page.evaluate(() => window.pinLog)
    const leave = log.find(entry => entry.leaving)
    assert.ok(leave, `the pin popped out: ${JSON.stringify(log)}`)
    assert.ok(leave.at >= 1800 && leave.at < 3000, `the new comment showed for ${leave.at}ms`)
    assert.ok(leave.hidden && leave.copy, `the pin hid and a copy of it folded away: ${JSON.stringify(leave)}`)
    const gone = log.find(entry => entry.at > leave.at && entry.count === 0).at - leave.at
    assert.ok(gone >= 120 && gone < 500, `the pin went after ${gone}ms`)
    assert.ok(log.every(entry => entry.count <= 1), "no other pin showed")
    await page.waitForFunction(() => !document.querySelector("vitehub-comments").shadowRoot.querySelector("[data-slot='comment-layer-item']:not([data-draft])"), undefined, { timeout: 3000 })
    assert.equal(await areas(), 0)
    assert.equal(await eye.getAttribute("aria-label"), "Show comments")
    if (evidence) await page.screenshot({ path: `${evidence}/hidden-4-after.png` })

    await page.keyboard.press("Escape")
    await eye.click()
    await page.waitForFunction(count => document.querySelector("vitehub-comments").shadowRoot.querySelectorAll("[data-slot='comment-layer-item']").length === count, all + 1, { timeout: 5000 })
    assert.equal(await island.getAttribute("data-state"), "count", "the island comes back with the comments")
    assert.equal(await page.evaluate(() => localStorage.getItem("vitehub-comments-visibility")), null)
  })

  await t.test("Send closes the box at once, and the next comment goes out while the first is held", async () => {
    const held = await browser.newPage({ viewport: { width: 1024, height: 720 } })
    try {
      const releases = []
      const posted = async (count) => {
        for (let tries = 0; releases.length < count && tries < 50; tries++) await held.waitForTimeout(100)
        assert.equal(releases.length, count)
      }
      await held.route(url => url.pathname.endsWith("/_vitehub/comments/threads"), async (route) => {
        if (route.request().method() === "POST") await new Promise(resolve => releases.push(resolve))
        await route.continue()
      })
      await held.goto(`http://127.0.0.1:${port}/held`)
      await held.locator("vitehub-comments [data-slot='comment-layer']").waitFor({ state: "attached" })
      const box = held.locator("vitehub-comments textarea[aria-label='Comment']")
      const pending = held.locator("vitehub-comments [data-slot='comment-pin'][data-pending='true']")
      const spot = await held.locator("#second").boundingBox()
      await held.mouse.click(900, 650)
      await held.keyboard.press("c")
      await held.locator("vitehub-comments [data-slot='comment-layer-overlay']").waitFor()

      const bodies = ["The first, held", "The second, written meanwhile"]
      await held.mouse.click(spot.x + 60, spot.y + 8)
      await box.fill(bodies[0])
      await box.press("Enter")
      await box.waitFor({ state: "detached", timeout: 1000 })
      await pending.first().waitFor({ timeout: 1000 })
      await posted(1)

      await held.mouse.click(spot.x + 300, spot.y + 8)
      await box.fill(bodies[1])
      await box.press("Enter")
      await box.waitFor({ state: "detached", timeout: 1000 })
      await held.waitForFunction(() => document.querySelector("vitehub-comments").shadowRoot.querySelectorAll("[data-slot='comment-pin'][data-pending='true']").length === 2, undefined, { timeout: 2000 })
      assert.equal(releases.length, 1)
      assert.equal((await api.threads()).filter(thread => bodies.includes(thread.messages[0].body)).length, 0)

      releases[0]()
      await posted(2)
      releases[1]()
      const threads = await api.stored(threads => bodies.every(body => threads.some(thread => thread.messages[0].body === body)))
      const [first, second] = bodies.map(body => threads.find(thread => thread.messages[0].body === body))
      assert.ok(first && second, "both comments reached the server")
      assert.ok(first.n < second.n, `in order: ${first.n} before ${second.n}`)
      await pending.first().waitFor({ state: "detached", timeout: 5000 })
    }
    finally {
      await held.close()
    }
  })

  assert.deepEqual(errors, [])
})

test("the built overlay loads its chunks from its own folder", { timeout: 60_000 }, async (t) => {
  const browser = await chromium.launch()
  t.after(() => browser.close())
  const context = await browser.newContext()
  const origin = "http://localhost:4799"
  const assets = "/_vitehub/comments/assets/"
  const scripts = []
  await context.route(`${origin}/**`, async (route) => {
    const path = new URL(route.request().url()).pathname
    if (path.endsWith(".js")) scripts.push(path)
    if (path === "/") {
      return route.fulfill({ contentType: "text/html", body: `<!doctype html><main><p>Hello</p></main><script type="module">
        import start from "${assets}overlay.js"
        const pill = document.createElement("vitehub-pill")
        const bar = document.createElement("vitehub-tool")
        bar.slot = "comments"
        pill.append(bar)
        document.documentElement.append(pill)
        start({
          tool: { id: "comments", label: "Comments", icon: "i-lucide-message-square-text", script: "${assets}overlay.js" },
          bar,
          signal: new AbortController().signal,
          open: false,
          exit() {},
          onOpen() {},
          beforeExit() {},
          openTool: async () => false,
          createWindow() { throw new Error("Unexpected retained window") },
        })
      </script>` })
    }
    if (path.startsWith(assets)) {
      const body = await readFile(new URL(path.slice(assets.length), builtOverlay)).catch(() => undefined)
      return body ? route.fulfill({ contentType: "text/javascript", body }) : route.fulfill({ status: 404 })
    }
    if (path === "/_vitehub/comments/session") {
      return route.fulfill({ json: { data: { user: { id: "u1", name: "Maxi" }, can: { read: true, comment: true, resolve: true }, realtime: true, content: false }, people: [] } })
    }
    if (path.startsWith("/_vitehub/comments/")) return route.fulfill({ json: { data: [], people: [] } })
    return route.fulfill({ status: 404 })
  })
  const page = await context.newPage()
  const errors = []
  page.on("pageerror", error => errors.push(error.message))
  const socket = page.waitForEvent("websocket", { timeout: 15_000 })
  await page.goto(`${origin}/`)
  assert.match((await socket).url(), /\/_vitehub\/realtime\/comments\//)
  assert.ok(scripts.length > 1, `the overlay loaded its chunks: ${scripts.join(", ")}`)
  assert.deepEqual(scripts.filter(path => !path.startsWith(assets)), [])
  assert.deepEqual(errors, [])
})
