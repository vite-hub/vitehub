import assert from "node:assert/strict"
import { mkdirSync } from "node:fs"
import { join } from "node:path"
import { after, describe, test } from "node:test"
import { fileURLToPath } from "node:url"
import vue from "@vitejs/plugin-vue"
import { chromium, firefox, webkit } from "playwright-core"
import { createServer } from "vite"
import { registrySourceStyles } from "../../registry/source-styles.ts"

const root = fileURLToPath(new URL("./anchored/", import.meta.url))
const screenshots = process.env.ANCHORED_SCREENSHOTS
if (screenshots) mkdirSync(screenshots, { recursive: true })

const server = await createServer({ configFile: false, logLevel: "warn", plugins: [registrySourceStyles(), vue()], root, server: { host: "127.0.0.1", port: 0 } })
await server.listen()
const base = server.resolvedUrls.local[0]
after(() => server.close())

async function openThread(page, x, y) {
  return page.evaluate(async ([x, y]) => {
    const spot = document.querySelector("#spot")
    Object.assign(spot.style, { left: `${x}px`, top: `${y}px` })
    window.comments.startDraft(spot, { point: { x, y } })
    window.comments.draft.value.body = "The yearly price should be 190, not 199."
    const thread = await window.comments.send()
    window.comments.open(thread)
    await new Promise(requestAnimationFrame)
    await new Promise(requestAnimationFrame)
    const item = document.querySelector("[data-slot=comment-layer-item]:has(> [data-slot=comment-layer-popover]:not([data-preview]))")
    const card = item.querySelector(":scope > [data-slot=comment-layer-popover]").getBoundingClientRect()
    const at = item.getBoundingClientRect()
    const flip = ["x", "y"].filter(axis => item.getAttribute(`data-flip-${axis}`) === "true").join("") || "none"
    return { card: { left: card.left, top: card.top, right: card.right, bottom: card.bottom, height: card.height }, flip, spot: { x: at.left, y: at.top } }
  }, [x, y])
}

const near = (actual, expected, label) => assert.ok(Math.abs(actual - expected) < 1.5, `${label}: ${actual} is not ${expected}`)

const paste = (field, text, file = false) => field.evaluate((element, { text, file }) => {
  const data = new DataTransfer()
  data.setData("text/plain", text)
  if (file) data.items.add(new File(["<svg xmlns='http://www.w3.org/2000/svg'/>"], "sample.svg", { type: "image/svg+xml" }))
  const event = new ClipboardEvent("paste", { bubbles: true, cancelable: true })
  Object.defineProperty(event, "clipboardData", { value: data })
  element.dispatchEvent(event)
  return event.defaultPrevented
}, { text, file })

for (const [name, type] of [["chromium", chromium], ["firefox", firefox], ["webkit", webkit]]) {
  describe(name, async () => {
    const browser = await type.launch()
    after(() => browser.close())
    const shot = async (page, label) => {
      if (screenshots) await page.screenshot({ path: join(screenshots, `${name}-${label}.png`) })
    }
    const open = async (view, viewport = { width: 1280, height: 800 }) => {
      const page = await browser.newPage({ viewport })
      const errors = []
      page.on("pageerror", error => errors.push(error.message))
      await page.goto(`${base}?view=${view}`)
      return { page, errors }
    }

    test("measures the shared composer, thread and rail and follows viewport changes", async () => {
      const { page, errors } = await open("cards")
      const composer = page.getByLabel("New comment", { exact: true })
      const thread = page.getByRole("dialog", { name: "Comment thread", exact: true })
      const rail = page.getByRole("dialog", { name: "Rail" })
      const style = (locator, property) => locator.evaluate((element, key) => getComputedStyle(element)[key], property)
      const field = composer.locator("textarea")
      await field.waitFor()
      assert.equal(await field.getAttribute("placeholder"), "Comment, ↵ to send")
      assert.equal(await field.evaluate(el => el.matches(":focus")), false)
      assert.equal(await style(composer, "left"), "116px")
      assert.equal(await style(composer, "top"), "100px")
      assert.equal(await style(composer, "width"), "288px")
      assert.equal(await style(composer, "transformOrigin"), "0px 14px")
      assert.equal(await style(composer, "borderRadius"), "6px 18px 18px")
      assert.equal(await style(composer, "animationDuration"), "0.15s")
      assert.equal(await style(composer, "maxHeight"), "none")
      const shadow = await style(composer, "boxShadow")
      assert.match(shadow, /0\.06\) 0px 0px 0px 1px/)
      assert.match(shadow, /0\.06\) 0px 2px 4px/)
      assert.match(shadow, /0\.18\) 0px 10px 24px -6px/)
      await field.focus()
      assert.match(await style(composer, "boxShadow"), /0\.22\)/)
      await field.blur()
      await page.evaluate(() => document.documentElement.style.colorScheme = "dark")
      assert.match(await style(composer, "boxShadow"), /255, 255, 255, 0\.1\)/)
      await shot(page, "shared-card-dark")
      await page.evaluate(() => document.documentElement.style.colorScheme = "light")
      assert.equal(await style(thread, "width"), "340px")
      assert.equal(await style(thread, "borderRadius"), "6px 16px 16px")
      assert.equal(await style(thread, "borderTopWidth"), "1px")
      assert.match(await style(thread, "boxShadow"), /0px 10px 15px -3px/)
      assert.equal(await style(thread, "maxHeight"), "448px")
      assert.equal(await style(thread, "animationDuration"), "0.18s")
      assert.equal(await style(thread.locator("[data-slot=comment-thread-title]"), "fontSize"), "12px")
      assert.equal(await style(thread.locator("[data-slot=comment-reply-author]").first(), "fontSize"), "13px")
      assert.equal(await style(thread.locator("[data-slot=avatar-stack-item]").first(), "width"), "18px")
      assert.equal(await style(thread.locator("[data-slot=comment-thread-header] > button").first(), "minHeight"), "28px")
      assert.equal(await style(thread.locator("[data-slot=comment-reply] [data-slot=markdown]").first(), "fontSize"), "13px")
      assert.equal(await style(rail, "width"), "220px")
      assert.equal(await style(rail, "borderRadius"), "12px")
      await shot(page, "shared-card")
      await page.setViewportSize({ width: 390, height: 600 })
      await page.waitForFunction(() => document.querySelector("[data-slot=comment-card]").style.top === "136px")
      assert.equal(await style(thread, "maxHeight"), "360px")
      await page.emulateMedia({ reducedMotion: "reduce" })
      assert.equal(await style(thread, "animationName"), "none")
      assert.equal(await style(composer, "animationName"), "none")
      await page.emulateMedia({ reducedMotion: "no-preference" })
      const leave = await thread.evaluate(async element => {
        element.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }))
        await Promise.resolve()
        return getComputedStyle(element).animationDuration
      })
      assert.equal(leave, "0.12s")
      await thread.waitFor({ state: "detached" })
      assert.deepEqual(errors, [])
      await page.close()
    })

    test("sends plain pasted text up to the field limit and keeps files for the next send", async () => {
      const { page, errors } = await open("cards")
      const composer = page.getByLabel("New comment", { exact: true })
      const field = composer.locator("textarea")
      await field.fill("abc")
      await field.evaluate(element => {
        element.maxLength = 6
        element.setSelectionRange(1, 2)
      })
      for (const link of ["See https://example.org", "mailto:help@example.org", "[See the guide](/docs/guide)"]) {
        assert.equal(await paste(field, link), false)
        assert.equal(await page.locator("body").getAttribute("data-sent"), null)
      }
      assert.equal(await paste(field, "x\r\ny😀"), true)
      await page.waitForFunction(() => document.body.dataset.sent === "ax\nyc")
      await paste(field, "photo", true)
      await composer.locator("[data-expanded]").waitFor()
      assert.equal(await page.locator("body").getAttribute("data-sent"), "ax\nyc")
      assert.equal(await field.getAttribute("placeholder"), "Add a note (optional)")
      assert.equal(await composer.evaluate(el => getComputedStyle(el).maxHeight), "384px")
      assert.equal(await composer.evaluate(el => getComputedStyle(el).overflowY), "auto")
      assert.deepEqual(errors, [])
      await page.close()
    })

    test("sends pasted text without a mention that the paste replaced", async () => {
      const { page, errors } = await open("cards")
      const field = page.getByLabel("New comment", { exact: true }).locator("textarea")
      await field.fill("@An")
      await page.getByRole("option", { name: "Ana Ruiz" }).click()
      assert.equal((await field.inputValue()).trim(), "@Ana Ruiz")
      await field.selectText()
      assert.equal(await paste(field, " Replacement "), true)
      await page.waitForFunction(() => document.body.dataset.sent === "Replacement")
      assert.equal(await page.locator("body").getAttribute("data-mentions"), "[]")
      assert.deepEqual(errors, [])
      await page.close()
    })

    test("keeps a tall thread within the vertical insets and scrolls messages", async () => {
      const { page, errors } = await open("tall-card", { width: 800, height: 600 })
      await page.emulateMedia({ reducedMotion: "reduce" })
      const thread = page.getByRole("dialog", { name: "Comment thread", exact: true })
      await page.waitForFunction(() => document.querySelector('[data-kind="thread"]').style.top === "80px")
      const box = await thread.boundingBox()
      near(box.y, 80, "top")
      near(box.y + box.height, 400, "bottom")
      assert.equal(await thread.locator("[data-slot=comment-thread-messages]").evaluate(element => {
        element.scrollTop = element.scrollHeight
        return element.scrollTop > 0
      }), true)
      assert.deepEqual(errors, [])
      await page.close()
    })

    test("the browser supports CSS anchor positioning", async () => {
      const { page } = await open("comments")
      assert.equal(await page.evaluate(() => CSS.supports("anchor-name: --a")), true)
      await page.close()
    })

    test("a thread's card opens under its pin and to the right where it fits, with its small corner at the pin", async () => {
      const { page, errors } = await open("comments")
      await page.waitForFunction(() => window.comments)
      const { card, flip, spot } = await openThread(page, 200, 160)
      near(card.left, spot.x + 8, "left")
      near(card.top, spot.y + 8, "top")
      assert.equal(flip, "none")
      await shot(page, "card-below-right")
      assert.deepEqual(errors, [])
      await page.close()
    })

    test("a card that fits under its pin stays there, though the guessed 420px card would not", async () => {
      const { page } = await open("comments")
      await page.waitForFunction(() => window.comments)
      const { card, flip, spot } = await openThread(page, 200, 500)
      assert.ok(spot.y + 420 > 800, "the spot is where the size guess flips the card")
      assert.ok(card.bottom <= 800 - 8, `the card fits (${card.bottom})`)
      near(card.top, spot.y + 8, "top")
      assert.equal(flip, "none")
      await page.close()
    })

    test("near the right edge, the card opens to the left of its pin", async () => {
      const { page } = await open("comments")
      await page.waitForFunction(() => window.comments)
      const { card, flip, spot } = await openThread(page, 1200, 160)
      near(card.right, spot.x - 8, "right")
      near(card.top, spot.y + 8, "top")
      assert.equal(flip, "x")
      await shot(page, "card-right-edge")
      await page.close()
    })

    test("near the bottom edge, the card opens above its pin", async () => {
      const { page } = await open("comments")
      await page.waitForFunction(() => window.comments)
      const { card, flip, spot } = await openThread(page, 200, 760)
      near(card.left, spot.x + 8, "left")
      near(card.bottom, spot.y - 40, "bottom")
      assert.equal(flip, "y")
      await shot(page, "card-bottom-edge")
      await page.close()
    })

    test("in the bottom right corner, the card opens above its pin and to the left", async () => {
      const { page } = await open("comments")
      await page.waitForFunction(() => window.comments)
      const { card, flip, spot } = await openThread(page, 1200, 760)
      near(card.right, spot.x - 8, "right")
      near(card.bottom, spot.y - 40, "bottom")
      assert.equal(flip, "xy")
      await shot(page, "card-corner")
      await page.close()
    })

    test("an open card moves to the left of its pin when the screen gets narrower, and its corner follows", async () => {
      const { page } = await open("comments")
      await page.waitForFunction(() => window.comments)
      const wide = await openThread(page, 700, 160)
      near(wide.card.left, wide.spot.x + 8, "left at 1280px")
      assert.equal(wide.flip, "none")
      await page.setViewportSize({ width: 900, height: 800 })
      const opened = "[data-slot=comment-layer-item]:has(> [data-slot=comment-layer-popover]:not([data-preview]))"
      await page.waitForFunction(opened => document.querySelector(opened)?.getAttribute("data-flip-x") === "true", opened)
      const narrow = await page.evaluate((opened) => {
        const item = document.querySelector(opened)
        return { right: item.querySelector(":scope > [data-slot=comment-layer-popover]").getBoundingClientRect().right, spot: item.getBoundingClientRect().left }
      }, opened)
      near(narrow.right, narrow.spot - 8, "right at 900px")
      await page.close()
    })

    test("on a phone, the card stays inside the screen", async () => {
      const { page } = await open("comments", { width: 375, height: 700 })
      await page.waitForFunction(() => window.comments)
      for (const [x, side] of [[40, "none"], [180, "none"], [340, "x"]]) {
        const { card, flip, spot } = await openThread(page, x, 160)
        assert.ok(card.left >= 8 - 1 && card.right <= 375 - 8 + 1, `x=${x}: ${card.left}, ${card.right}`)
        near(card.top, spot.y + 8, `x=${x} top`)
        assert.equal(flip, side, `x=${x} corner`)
        await page.evaluate(() => window.comments.close())
      }
      await shot(page, "card-phone")
      await page.close()
    })

    test("the session details card floats over the body's top end corner as a native popover", async () => {
      const { page, errors } = await open("session")
      const toggle = page.locator("[data-slot=agent-session-details-toggle]")
      const details = page.locator("[data-slot=agent-session-details]")
      await toggle.click()
      await page.waitForFunction(() => document.querySelector("[data-slot=agent-session-details]")?.matches(":popover-open"))
      assert.equal(await toggle.getAttribute("aria-pressed"), "true")
      const [card, body] = await Promise.all([details.boundingBox(), page.locator("[data-slot=agent-session-body]").boundingBox()])
      near(card.y, body.y, "top")
      near(card.x + card.width, body.x + body.width - 12, "right")
      await shot(page, "session-details")
      await page.keyboard.press("Escape")
      await page.waitForFunction(() => !document.querySelector("[data-slot=agent-session-details]").matches(":popover-open"))
      assert.equal(await toggle.getAttribute("aria-pressed"), "false")
      await toggle.click()
      await page.waitForFunction(() => document.querySelector("[data-slot=agent-session-details]").matches(":popover-open"))
      await page.mouse.click(1200, 700)
      await page.waitForFunction(() => !document.querySelector("[data-slot=agent-session-details]").matches(":popover-open"))
      await toggle.click()
      await page.waitForFunction(() => document.querySelector("[data-slot=agent-session-details]").matches(":popover-open"))
      await toggle.click()
      await page.waitForFunction(() => !document.querySelector("[data-slot=agent-session-details]").matches(":popover-open"))
      assert.deepEqual(errors, [])
      await page.close()
    })

    test("in a translated container, the session details card stays on the body's top end corner", async () => {
      const { page, errors } = await open("session&moved")
      await page.locator("[data-slot=agent-session-details-toggle]").click()
      await page.waitForFunction(() => document.querySelector("[data-slot=agent-session-details]")?.matches(":popover-open"))
      await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))))
      const place = () => Promise.all([page.locator("[data-slot=agent-session-details]").boundingBox(), page.locator("[data-slot=agent-session-body]").boundingBox()])
      let [card, body] = await place()
      near(card.y, body.y, "top")
      near(card.x + card.width, body.x + body.width - 12, "right")
      await shot(page, "session-details-moved")
      await page.evaluate(() => { document.querySelector(".session").style.translate = "40px 20px"; window.dispatchEvent(new Event("resize")) })
      await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
      [card, body] = await place()
      near(card.y, body.y, "top after the move")
      near(card.x + card.width, body.x + body.width - 12, "right after the move")
      assert.deepEqual(errors, [])
      await page.close()
    })
  })
}
