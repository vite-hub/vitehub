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
    const element = document.querySelector("[data-slot=comment-card]:not([data-preview])")
    await Promise.all(element.getAnimations().map(animation => animation.finished))
    await document.fonts.ready
    await new Promise(requestAnimationFrame)
    const { left, top, right, bottom } = element.getBoundingClientRect()
    const pin = document.querySelector("[data-slot=comment-pin][data-active]").getBoundingClientRect()
    return { card: { left, top, right, bottom }, corner: element.dataset.corner, pin: pin.toJSON() }
  }, [x, y])
}

const near = (actual, expected, label) => assert.ok(Math.abs(actual - expected) < 1.5, `${label}: ${actual} is not ${expected}`)

const paste = (field, text, file = false) => field.evaluate((element, { text, file }) => {
  const data = new DataTransfer()
  data.setData("text/plain", text)
  if (file) data.items.add(new File(["<svg xmlns='http://www.w3.org/2000/svg' width='32' height='32'><rect width='32' height='32'/></svg>"], "sample.svg", { type: "image/svg+xml" }))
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
      assert.equal(await style(composer, "maxHeight"), "784px")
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

    test("distinguishes people and agents with the same name by username", async () => {
      const { page, errors } = await open("cards&handles")
      const field = page.getByLabel("New comment", { exact: true }).locator("textarea")
      await field.fill("@an")
      const options = page.getByRole("option")
      await options.nth(2).waitFor()
      await page.evaluate(() => document.fonts.ready)
      await shot(page, "mention-handles")
      assert.match(await options.nth(0).innerText(), /@ana-review\s*Agent/)
      await options.nth(0).click()
      assert.equal((await field.inputValue()).trim(), "@ana-review")
      await field.press("Enter")
      await page.waitForFunction(() => document.body.dataset.sent === "@ana-review")
      assert.equal(await page.locator("body").getAttribute("data-mentions"), '["agent"]')
      assert.deepEqual(errors, [])
      await page.close()
    })

    test("opens the mentions as one flat menu above the box, and colors the chosen name in the text", async () => {
      const { page, errors } = await open("cards")
      const card = page.locator("[data-slot=comment-card][data-kind=composer]")
      const field = card.locator("textarea")
      await field.fill("Ask @An")
      const menu = card.locator("[data-slot=comment-composer-mentions]")
      await menu.waitFor()
      await shot(page, "mention-menu")
      assert.equal(await menu.evaluate(element => element.matches(":popover-open")), true)
      const [list, box] = [await menu.boundingBox(), await card.locator("[data-slot=comment-composer]").boundingBox()]
      near(list.x, box.x, "menu left")
      near(list.width, box.width, "menu width")
      assert.ok(list.y + list.height <= box.y || list.y >= box.y + box.height, "the menu covers the box")
      await field.press("Tab")
      const name = card.locator("[data-slot=comment-composer-mirror-mention]")
      await name.waitFor()
      await field.pressSequentially("about a line that is long enough to wrap in this narrow card")
      await shot(page, "mention-name")
      assert.equal(await name.innerText(), "@Ana Ruiz")
      assert.equal(await field.evaluate(element => getComputedStyle(element).color.replace(/ /g, "")), "rgba(0,0,0,0)")
      const [text, drawn] = await field.evaluate(element => [element, element.closest("[data-slot=comment-composer-box]").querySelector("[data-slot=comment-composer-mirror]")].map(({ clientWidth, scrollHeight }) => [clientWidth, scrollHeight]))
      assert.deepEqual(drawn, text)
      const [under, over] = [await field.boundingBox(), await card.locator("[data-slot=comment-composer-mirror]").boundingBox()]
      near(over.x, under.x, "text left")
      near(over.y, under.y, "text top")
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

    for (const [label, view, kind] of [
      ["pinned draft", "attachment-pin", "composer"],
      ["margin draft", "attachment-margin", "composer"],
      ["thread reply", "attachment-pin", "thread"],
    ]) {
      test(`can preview and remove an image in a ${label}`, async (t) => {
        const { page, errors } = await open(view)
        t.after(() => page.close())
        await page.emulateMedia({ reducedMotion: "reduce" })
        await page.waitForFunction(() => window.comments)
        if (kind === "thread") await openThread(page, 200, 350)
        else await page.evaluate(() => {
          const spot = document.querySelector("#spot")
          Object.assign(spot.style, { left: "200px", top: "350px" })
          window.comments.startDraft(spot, { point: { x: 200, y: 350 } })
        })
        const card = page.locator(`[data-slot=comment-card][data-kind=${kind}]:not([data-preview])`)
        const form = card.locator("[data-slot=comment-composer]")
        assert.equal(await form.getAttribute("data-size"), "md")
        if (view !== "attachment-margin") await card.locator("xpath=self::*[@data-positioned]").waitFor()
        assert.equal(await card.getAttribute("data-positioned") !== null, view !== "attachment-margin")
        await paste(form.locator("textarea"), "", true)
        const maxHeight = await card.evaluate(element => getComputedStyle(element).maxHeight)
        assert.notEqual(maxHeight, "none")
        await card.getByRole("button", { name: /Show .*picture/ }).hover()
        const preview = card.getByRole("button", { name: "Preview sample.svg" })
        await preview.click()
        const dialog = page.getByRole("dialog", { name: "sample.svg", exact: true })
        await dialog.waitFor()
        assert.equal(await card.evaluate(element => getComputedStyle(element).maxHeight), maxHeight)
        await page.keyboard.press("Escape")
        await dialog.waitFor({ state: "detached" })
        await card.getByRole("button", { name: "Remove sample.svg" }).click()
        await card.locator("[data-slot=comment-image-stack]").waitFor({ state: "detached" })
        assert.deepEqual(errors, [])
      })
    }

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

    for (const [label, x, y, corner] of [
      ["beside the pin", 200, 160, "top-left"],
      ["beside the pin when a short thread fits", 200, 500, "top-left"],
      ["below the pin at the right edge", 1200, 160, "top-right"],
      ["beside the pin at the bottom edge", 200, 760, "bottom-left"],
      ["above the pin in the bottom right", 1200, 760, "bottom-right"],
    ]) {
      test(`opens the thread ${label}`, async () => {
        const { page, errors } = await open("comments")
        await page.waitForFunction(() => window.comments)
        const { card, corner: actual, pin } = await openThread(page, x, y)
        assert.equal(actual, corner)
        if (corner.endsWith("left")) near(card.left, pin.right + 8, "left")
        else near(card.right, 1280 - 8, "right")
        if (corner === "bottom-right") near(card.bottom, pin.top - 8, "bottom")
        else if (corner === "bottom-left") near(card.bottom, 800 - 8, "bottom")
        else near(card.top, corner === "top-right" ? pin.bottom + 8 : pin.top, "top")
        await shot(page, `card-${x}-${y}`)
        assert.deepEqual(errors, [])
        await page.close()
      })
    }

    test("an open card follows its pin when the screen gets narrower", async () => {
      const { page } = await open("comments")
      await page.waitForFunction(() => window.comments)
      const wide = await openThread(page, 700, 160)
      near(wide.card.left, wide.pin.right + 8, "left at 1280px")
      await page.setViewportSize({ width: 900, height: 800 })
      const narrow = page.locator("[data-slot=comment-card][data-corner=top-left]")
      await page.waitForFunction(() => document.querySelector("[data-slot=comment-card]")?.style.left === "552px")
      near((await narrow.boundingBox()).y, wide.pin.bottom + 8, "top at 900px")
      await page.close()
    })

    test("on a phone, the card stays inside the screen and points at the pin", async () => {
      const { page } = await open("comments", { width: 375, height: 700 })
      await page.waitForFunction(() => window.comments)
      for (const [x, side] of [[40, "top-left"], [180, "top-left"], [340, "top-right"]]) {
        const { card, corner, pin } = await openThread(page, x, 160)
        assert.ok(card.left >= 8 - 1 && card.right <= 375 - 8 + 1, `x=${x}: ${card.left}, ${card.right}`)
        near(card.top, pin.bottom + 8, `x=${x} top`)
        assert.equal(corner, side, `x=${x} corner`)
        await shot(page, `card-phone-${x}`)
        await page.evaluate(() => window.comments.close())
      }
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
