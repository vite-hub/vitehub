import assert from "node:assert/strict"
import { mkdirSync } from "node:fs"
import { createRequire } from "node:module"
import { join } from "node:path"
import { after, describe, test } from "node:test"
import { fileURLToPath } from "node:url"
import nuxtUI from "@nuxt/ui/vite"
import vue from "@vitejs/plugin-vue"
import { chromium } from "playwright-core"
import { createServer } from "vite"

import { vitehubTheme } from "../../../docs/src/vitehub-theme.ts"
import { registrySourceStyles } from "../../registry/source-styles.ts"

const root = fileURLToPath(new URL("./motion/", import.meta.url))
const repo = fileURLToPath(new URL("../../../../", import.meta.url))
const nuxtUIRequire = createRequire(fileURLToPath(import.meta.resolve("@nuxt/ui/vite")))
const shots = process.env.MOTION_SHOTS
if (shots) mkdirSync(shots, { recursive: true })

const server = await createServer({
  configFile: false,
  logLevel: "warn",
  plugins: [registrySourceStyles(), vue(), nuxtUI({ autoImport: false, colorMode: false, components: false, dts: false, router: false, ui: vitehubTheme })],
  resolve: { alias: [{ find: /^@iconify\/vue$/, replacement: nuxtUIRequire.resolve("@iconify/vue") }] },
  root,
  server: { host: "127.0.0.1", port: 0, fs: { allow: [repo] } },
})
await server.listen()
const base = server.resolvedUrls.local[0]
const browser = await chromium.launch()
after(async () => {
  await browser.close()
  await server.close()
})

async function open(query = "", width = 900) {
  const context = await browser.newContext({ viewport: { width, height: 900 }, deviceScaleFactor: 2 })
  const page = await context.newPage()
  const errors = []
  page.on("pageerror", error => errors.push(error.message))
  page.on("console", message => message.type() === "error" && errors.push(message.text()))
  await page.goto(`${base}attachments.html${query}`)
  await page.waitForFunction(() => window.ready, undefined, { timeout: 60_000 })
  return { context, errors, page }
}

async function pick(page, from, count) {
  await page.evaluate(async ({ from, count }) => {
    const input = document.querySelector("[data-test=composer] input[type=file]")
    const transfer = new DataTransfer()
    for (let index = from; index < from + count; index++) transfer.items.add(await window.picture(index))
    input.files = transfer.files
    input.dispatchEvent(new Event("change", { bubbles: true }))
  }, { from, count })
}

async function traceCards(page, start, frames = 70) {
  return page.evaluate(async ({ start, frames }) => {
    await new Function(`return (${start})()`)()
    const read = () => [...document.querySelectorAll("[data-slot=comment-image-stack-card]")].map((card) => {
      const box = card.getBoundingClientRect()
      return { x: box.left, y: box.top, width: box.width, translate: card.style.translate, scale: card.style.scale }
    })
    const values = []
    for (let index = 0; index < frames; index++) {
      await new Promise(resolve => requestAnimationFrame(resolve))
      values.push(read())
    }
    return values
  }, { start: start.toString(), frames })
}

describe("the stack of a comment box", () => {
  test("all Remove badges in a crowded fan are reachable without overlap", async () => {
    for (const [query, count] of [["", 10], ["?box", 2]]) {
      const { context, page } = await open(query, 390)
      try {
        await page.evaluate(() => window.reduce(true))
        await pick(page, 0, count)
        await page.locator("[data-slot=comment-image-stack-toggle]").hover()
        for (let index = 1; index <= count; index++) {
          const remove = page.getByRole("button", { name: `Remove Screenshot ${index}.png`, exact: true })
          await remove.click({ trial: true, timeout: 2000 })
        }
        await page.getByRole("button", { name: `Remove Screenshot ${count}.png`, exact: true }).click()
        assert.equal((await page.evaluate(() => window.files())).length, count - 1)
      } finally {
        await context.close()
      }
    }
  })

  test("the fan clears both edges of a multiline comment box", async () => {
    const { context, page } = await open()
    try {
      await page.evaluate(() => window.reduce(true))
      await pick(page, 0, 1)
      await page.locator(".controls").evaluate((controls) => controls.remove())
      await page.locator("[data-test=composer] textarea").fill("First line\nSecond line")
      for (const below of [false, true]) {
        await page.locator(".page").evaluate((root, top) => { root.style.paddingTop = top }, below ? "0px" : "160px")
        await page.locator("[data-slot=comment-image-stack-toggle]").hover()
        const box = await page.locator("[data-test=composer] [data-slot=comment-composer]").boundingBox()
        const card = await page.locator("[data-slot=comment-image-stack-card]").boundingBox()
        const gap = below ? card.y - box.y - box.height : box.y - card.y - card.height
        assert.ok(Math.abs(gap - 8) < 1, `gap: ${gap}`)
        await page.mouse.move(0, 0)
        await page.waitForSelector("[data-slot=comment-image-stack][data-fanned]", { state: "detached" })
      }
    } finally {
      await context.close()
    }
  })

  test("Tab enters the fan, pointer exit keeps focus, and Escape returns to the toggle", async () => {
    const { context, page } = await open()
    try {
      await pick(page, 0, 2)
      const toggle = page.locator("[data-slot=comment-image-stack-toggle]")
      await toggle.focus()
      await page.keyboard.press("Tab")
      assert.equal(await page.locator(".vh-image-preview:focus").count(), 1)
      await page.keyboard.press("Tab")
      const remove = page.getByRole("button", { name: "Remove Screenshot 1.png" })
      assert.equal(await remove.evaluate(button => button.matches(":focus")), true)
      await toggle.hover()
      await page.mouse.move(0, 0)
      await page.waitForTimeout(350)
      assert.equal(await remove.evaluate(button => button.matches(":focus")), true)
      await page.keyboard.press("Escape")
      assert.equal(await toggle.getAttribute("aria-expanded"), "false")
      assert.equal(await toggle.evaluate(button => button.matches(":focus")), true)
    } finally {
      await context.close()
    }
  })
  test("Escape closes the preview and returns to its thumbnail, and the next Escape folds the stack", async () => {
    const { context, errors, page } = await open()
    try {
      await pick(page, 0, 2)
      const stack = page.locator("[data-slot=comment-image-stack]")
      const toggle = page.locator("[data-slot=comment-image-stack-toggle]")
      await toggle.click()
      await page.waitForTimeout(500)
      const thumbnail = page.locator("[data-slot=comment-image-stack-card]:not([data-motion-ghost]) .vh-image-preview").first()
      await thumbnail.click()
      await page.waitForSelector(".vh-image-dialog")
      await page.keyboard.press("Escape")
      await page.waitForSelector(".vh-image-dialog", { state: "detached" })
      assert.equal(await stack.getAttribute("data-fanned"), "true")
      assert.equal(await thumbnail.evaluate(button => button.matches(":focus")), true)
      await page.keyboard.press("Escape")
      assert.equal(await stack.getAttribute("data-fanned"), null)
      assert.equal(await toggle.evaluate(button => button.matches(":focus")), true)
      assert.deepEqual(errors, [])
    } finally {
      await context.close()
    }
  })

  test("a card opens its picture from the card, the arrows step through the box's pictures, and the fan stays open", async () => {
    const { context, errors, page } = await open()
    try {
      await pick(page, 0, 3)
      await page.locator("[data-slot=comment-image-stack-toggle]").click()
      await page.waitForTimeout(500)
      const card = await page.locator("[data-slot=comment-image-stack-card]:not([data-motion-ghost]) .vh-image-preview").first().boundingBox()
      const opening = await page.evaluate(async () => {
        document.querySelector("[data-slot=comment-image-stack-card]:not([data-motion-ghost]) .vh-image-preview").click()
        const boxes = []
        for (let index = 0; index < 60; index++) {
          await new Promise(resolve => requestAnimationFrame(resolve))
          const image = document.querySelector(".vh-image-gallery .vh-image-dialog__image")
          if (image) boxes.push({ ...image.getBoundingClientRect().toJSON(), scale: image.style.scale })
        }
        return boxes
      })
      const start = opening.find(box => box.scale)
      assert.ok(start, "the picture travels")
      assert.ok(Math.abs(start.x + start.width / 2 - (card.x + card.width / 2)) < 40, `it starts at ${start.x}, the card is at ${card.x}`)
      assert.equal(opening.at(-1).scale, "")
      await page.keyboard.press("ArrowRight")
      assert.equal(await page.locator(".vh-image-gallery .vh-image-dialog__name").innerText(), "Screenshot 2.png")
      await page.mouse.move(0, 0)
      await page.waitForTimeout(400)
      assert.equal(await page.locator("[data-slot=comment-image-stack]").getAttribute("data-fanned"), "true")
      await page.keyboard.press("Escape")
      await page.waitForSelector(".vh-image-gallery", { state: "detached", timeout: 3000 })
      assert.deepEqual(errors, [])
    } finally {
      await context.close()
    }
  })

  test("a picked picture comes out of the attach button into the stack, and the count rolls", async () => {
    const { context, errors, page } = await open()
    await pick(page, 0, 1)
    await page.waitForSelector("[data-slot=comment-image-stack-card]")
    const attach = await page.locator("[data-test=composer] button[aria-label='Add attachment']").boundingBox()
    const frames = await traceCards(page, async () => {
      const input = document.querySelector("[data-test=composer] input[type=file]")
      const transfer = new DataTransfer()
      transfer.items.add(await window.picture(1))
      transfer.items.add(await window.picture(2))
      input.files = transfer.files
      input.dispatchEvent(new Event("change", { bubbles: true }))
      await new Promise(resolve => setTimeout(resolve))
    })
    const first = frames[0]
    assert.equal(first.length, 3)
    const rest = frames.at(-1)[2]
    assert.ok(first[2].x > rest.x + 8, `the new card starts at ${first[2].x}, its place is ${rest.x}`)
    assert.ok(Math.abs(first[2].x - attach.x) < Math.abs(rest.x - attach.x))
    assert.deepEqual(frames.at(-1).map(card => card.translate), ["", "", ""])
    assert.equal(await page.locator("[data-slot=comment-image-stack-count]").innerText(), "3")
    assert.deepEqual(await page.evaluate(() => window.files()), ["Screenshot 1.png", "Screenshot 2.png", "Screenshot 3.png"])
    if (shots) await page.locator("[data-test=composer]").screenshot({ path: join(shots, "stack.png") })
    assert.deepEqual(errors, [])
    await context.close()
  })

  test("hover fans the cards out above the box, each travelling from the stack, and leaving folds them back", async () => {
    const { context, errors, page } = await open()
    await pick(page, 0, 3)
    await page.waitForTimeout(800)
    const stack = page.locator("[data-slot=comment-image-stack]")
    const folded = await page.evaluate(() => [...document.querySelectorAll("[data-slot=comment-image-stack-card]")].map(card => card.getBoundingClientRect().width))
    assert.deepEqual(folded.map(Math.round), [28, 28, 28])
    await stack.hover()
    await page.waitForTimeout(900)
    assert.equal(await stack.getAttribute("data-fanned"), "true")
    const fanned = await page.evaluate(() => [...document.querySelectorAll("[data-slot=comment-image-stack-card]")].map(card => card.getBoundingClientRect().toJSON()))
    const box = await page.locator("[data-test=composer] [data-slot=comment-composer]").boundingBox()
    assert.deepEqual(fanned.map(card => Math.round(card.width)), [56, 56, 56])
    assert.ok(fanned.every(card => card.bottom <= box.y), "the fan sits above the box")
    assert.ok(fanned[1].left > fanned[0].left && fanned[2].left > fanned[1].left, "the cards sit side by side")
    if (shots) await page.screenshot({ path: join(shots, "fan.png"), clip: { x: box.x - 20, y: box.y - 110, width: box.width + 40, height: box.height + 130 } })
    const frames = await traceCards(page, async () => {
      const stack = document.querySelector("[data-slot=comment-image-stack]")
      stack.dispatchEvent(new PointerEvent("pointerleave", { pointerType: "mouse" }))
      await new Promise(resolve => setTimeout(resolve, 260))
    }, 50)
    assert.ok(frames.some(cards => cards[0].scale && cards[0].scale !== "1 1"), "a card is scaled on its way")
    assert.equal(await stack.getAttribute("data-fanned"), null)
    assert.deepEqual(frames.at(-1).map(card => Math.round(card.width)), [28, 28, 28])
    assert.deepEqual(errors, [])
    await context.close()
  })

  test("Remove in the fan takes the picture out of the files, and Esc folds the fan and keeps the text", async () => {
    const { context, errors, page } = await open()
    await pick(page, 0, 2)
    await page.locator("[data-test=composer] textarea").fill("See these")
    await page.locator("[data-slot=comment-image-stack-toggle]").click()
    await page.waitForTimeout(500)
    await page.locator("button[aria-label='Remove Screenshot 1.png']").click()
    assert.deepEqual(await page.evaluate(() => window.files()), ["Screenshot 2.png"])
    await page.locator("[data-slot=comment-image-stack-card]:not([data-motion-ghost]) .vh-image-preview").focus()
    await page.keyboard.press("Escape")
    assert.equal(await page.locator("[data-slot=comment-image-stack]").getAttribute("data-fanned"), null)
    assert.equal(await page.locator("[data-test=composer] textarea").inputValue(), "See these")
    assert.deepEqual(errors, [])
    await context.close()
  })
})

describe("the mosaic of a message", () => {
  test("the preview centers on the page and its scrim covers the viewport, with no kit scope root", async () => {
    const { context, page } = await open("?thread")
    try {
      await page.evaluate(() => window.reduce(true))
      await page.getByRole("button", { name: "Preview Screenshot 1.png" }).click()
      await page.waitForSelector(".vh-image-dialog .vh-image-dialog__image")
      const { dialog, overlay, scoped, view } = await page.evaluate(() => {
        const box = (selector) => {
          const { height, width, x, y } = document.querySelector(selector).getBoundingClientRect()
          return { height, width, x, y }
        }
        return {
          dialog: box(".vh-image-dialog"),
          overlay: box(".vh-image-overlay"),
          scoped: document.querySelector(".ui-sdk") !== null,
          view: { height: innerHeight, width: innerWidth },
        }
      })
      assert.equal(scoped, false)
      assert.deepEqual(overlay, { ...view, x: 0, y: 0 })
      assert.ok(Math.abs(dialog.x + dialog.width / 2 - view.width / 2) < 2, `the dialog is at ${dialog.x}, ${dialog.width} wide`)
      assert.ok(Math.abs(dialog.y + dialog.height / 2 - view.height / 2) < 2, `the dialog is at ${dialog.y}, ${dialog.height} high`)
    } finally {
      await context.close()
    }
  })

  test("a dismissible thread keeps its gallery controls inside, but still closes on outside clicks", async () => {
    const { context, page } = await open("?thread")
    try {
      await page.evaluate(() => window.reduce(true))
      await page.getByRole("button", { name: "Preview Screenshot 1.png" }).click()
      await page.getByRole("button", { name: "Next picture" }).click()
      assert.equal(await page.locator(".vh-image-dialog__name").innerText(), "Screenshot 2.png")
      await page.getByRole("button", { name: "Close image preview" }).click()
      await page.waitForSelector(".vh-image-gallery", { state: "detached" })
      assert.equal(await page.locator("[data-slot=comment-thread]").count(), 1)
      await page.mouse.click(5, 5)
      await page.waitForSelector("[data-slot=comment-thread]", { state: "detached" })
    } finally {
      await context.close()
    }
  })
  test("six pictures show four tiles, the last with +3", async () => {
    const { context, errors, page } = await open()
    const images = page.locator("[data-test=thread] [data-slot=comment-reply-images]")
    assert.equal(await images.getAttribute("data-count"), "4")
    assert.equal(await images.locator("[data-slot=comment-reply-image]").count(), 4)
    assert.equal(await images.locator("[data-slot=comment-reply-image-more]").innerText(), "+3")
    await page.waitForFunction(() => [...document.querySelectorAll("[data-slot=comment-reply-image] img")].every(image => image.complete))
    if (shots) await page.locator("[data-test=thread]").screenshot({ path: join(shots, "mosaic.png") })
    assert.deepEqual(errors, [])
    await context.close()
  })

  test("a tile opens its picture from where it is, the arrows step, and Esc sends it back to its tile", async () => {
    const { context, errors, page } = await open()
    await page.waitForFunction(() => [...document.querySelectorAll("[data-slot=comment-reply-image] img")].every(image => image.complete))
    const tile = await page.locator("[data-slot=comment-reply-image]").first().boundingBox()
    const opening = await page.evaluate(async () => {
      document.querySelector("[data-slot=comment-reply-image]").click()
      const boxes = []
      for (let index = 0; index < 60; index++) {
        await new Promise(resolve => requestAnimationFrame(resolve))
        const image = document.querySelector(".vh-image-gallery .vh-image-dialog__image")
        if (image) boxes.push({ ...image.getBoundingClientRect().toJSON(), scale: image.style.scale })
      }
      return boxes
    })
    const start = opening.find(box => box.scale)
    assert.ok(start, "the picture travels")
    assert.ok(Math.abs(start.x + start.width / 2 - (tile.x + tile.width / 2)) < 40, `it starts at ${start.x}, the tile is at ${tile.x}`)
    assert.ok(start.width < opening.at(-1).width / 2)
    assert.equal(opening.at(-1).scale, "")
    assert.equal(await page.locator("[data-slot=comment-reply-image]").first().getAttribute("data-open"), "true")
    if (shots) await page.screenshot({ path: join(shots, "preview.png") })
    await page.keyboard.press("ArrowRight")
    assert.equal(await page.locator(".vh-image-gallery .vh-image-dialog__name").innerText(), "Screenshot 2.png")
    await page.waitForTimeout(400)
    assert.match(await page.locator(".vh-image-gallery__count").innerText(), /2\s*of 6/)
    await page.keyboard.press("Escape")
    await page.waitForTimeout(80)
    assert.equal(await page.locator(".vh-image-gallery").count(), 1)
    await page.waitForSelector(".vh-image-gallery", { state: "detached", timeout: 3000 })
    assert.equal(await page.locator("[data-slot=comment-reply-image][data-open]").count(), 0)
    assert.deepEqual(errors, [])
    await context.close()
  })

  test("under reduced motion the picture opens and closes at once", async () => {
    const { context, errors, page } = await open()
    await page.evaluate(() => window.reduce(true))
    await page.locator("[data-slot=comment-reply-image]").first().click()
    await page.waitForSelector(".vh-image-gallery .vh-image-dialog__image")
    assert.equal(await page.locator(".vh-image-gallery .vh-image-dialog__image").evaluate(image => image.style.scale), "")
    await page.keyboard.press("Escape")
    await page.waitForSelector(".vh-image-gallery", { state: "detached", timeout: 500 })
    assert.deepEqual(errors, [])
    await context.close()
  })
})
