import assert from "node:assert/strict"
import { quiet } from "./quiet.mjs"

export async function ready(page) {
  await page.evaluate(() => import("/steps/thread-motion.mjs"))
  await page.evaluate(() => {
    let ids = 0
    crypto.randomUUID = () => `00000000-0000-4000-8000-${String(++ids).padStart(12, "0")}`
  })
}

const overlay = '[data-slot="comment-layer-overlay"]'
const draft = '[data-slot="comment-layer-item"][data-draft]'
const saved = '[data-slot="comment-layer-item"][data-kind]:not([data-draft])'
const island = '[data-slot="comment-page-island"]'
const send = async (field, body) => {
  await field.fill(body)
  await field.press("Enter")
}
const motionReady = page => page.waitForFunction(() => Boolean(window.__comarkMotion))
const closed = async (page, selector) => page.locator(selector).waitFor({ state: "detached" })
const locationOf = (page, selector) => page.locator(selector).evaluate(node => [parseFloat(node.style.left), parseFloat(node.style.top)])

export default quiet([
  {
    name: "C focuses the page composer and Escape leaves comment mode",
    run: async page => {
      await page.keyboard.press("c")
      await page.locator(overlay).waitFor()
      await page.locator(`${island} textarea:focus`).waitFor()
      await page.keyboard.press("Escape")
      await closed(page, overlay)
    },
  },
  {
    name: "clicking the page places a draft at the pointer",
    run: async page => {
      await page.keyboard.press("c")
      await page.locator(overlay).waitFor()
      const box = await page.locator("#passage").boundingBox()
      const x = Math.round(box.x + box.width / 2)
      const y = Math.round(box.y + 120)
      await page.mouse.click(x, y)
      await page.locator(`${draft} textarea:focus`).waitFor()
      const [left, top] = await locationOf(page, draft)
      assert.ok(Math.abs(left - x) < 2 && Math.abs(top - y) < 2)
    },
  },
  {
    name: "the saved pin follows the passage on scroll and resize",
    run: async page => {
      await page.mouse.move(15, 15)
      await send(page.locator(`${draft} textarea`), "Pin this.")
      await closed(page, draft)
      await page.keyboard.press("Escape")
      await closed(page, overlay)
      const [x, y] = await locationOf(page, saved)
      await page.evaluate(() => {
        const app = document.querySelector("#app")
        const host = document.createElement("div")
        app.before(host)
        const shadow = host.attachShadow({ mode: "open" })
        for (const style of document.head.querySelectorAll("style")) shadow.append(style.cloneNode(true))
        shadow.append(app)
        try {
          const layer = shadow.querySelector('[data-slot="comment-layer"]')
          const pin = shadow.querySelector('[data-slot="comment-pin"]')
          if (getComputedStyle(layer).position !== "fixed" || getComputedStyle(pin).translate !== "0px -100%") throw new Error("Missing comment styles in the shadow root")
        } finally {
          host.replaceWith(app)
        }
      })
      await page.evaluate(() => window.scrollTo(0, 60))
      await page.waitForFunction(([selector, top]) => Math.abs(parseFloat(document.querySelector(selector).style.top) - top) < 2, [saved, y - 60])
      const viewport = page.viewportSize()
      await page.setViewportSize({ ...viewport, width: viewport.width - 120 })
      await page.waitForFunction(([selector, left]) => parseFloat(document.querySelector(selector).style.left) < left - 10, [saved, x])
      await page.setViewportSize(viewport)
      await page.evaluate(() => window.scrollTo(0, 0))
    },
  },
  {
    name: "a click outside closes the pinned thread",
    run: async page => {
      await page.locator(`${saved} [data-slot="comment-pin"]`).click()
      const thread = '[data-slot="comment-thread"]:not([data-preview])'
      await page.locator(thread).getByText("Pin this.", { exact: true }).first().waitFor()
      await motionReady(page)
      await page.mouse.click(15, 15)
      await closed(page, thread)
    },
  },
  {
    name: "the selection bar creates a thread with the selected quote",
    run: async page => {
      await page.locator("#passage").evaluate(node => document.getSelection().selectAllChildren(node))
      await page.locator('[data-slot="comment-selection-bar"] [data-action="comment"]').click()
      await send(page.locator(`${draft}[data-kind="text"] textarea`), "Check the amount.")
      await page.locator("output").getByText("Check this price.", { exact: true }).waitFor()
      await page.keyboard.press("Escape")
      await closed(page, overlay)
    },
  },
  {
    name: "a whole-page comment opens from the page island",
    run: async page => {
      await page.keyboard.press("c")
      await send(page.locator(`${island} textarea`), "Whole page.")
      await page.waitForFunction(selector => document.querySelector(selector)?.value === "", `${island} textarea`)
      await page.keyboard.press("Escape")
      await page.locator('[data-slot="comment-page-island-trigger"]').click()
      await page.locator('[data-slot="comment-page-island-item"]').getByText("Whole page.").click()
      await page.mouse.move(15, 15)
      const thread = `${island} [data-slot="comment-thread"]`
      await page.locator(`${thread} [data-slot="markdown"] p:text-is("Whole page.")`).first().waitFor()
      await motionReady(page)
      await page.keyboard.press("Escape")
      await closed(page, thread)
    },
  },
])
