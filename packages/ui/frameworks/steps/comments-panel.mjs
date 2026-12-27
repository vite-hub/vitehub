import assert from "node:assert/strict"
import { quiet } from "./quiet.mjs"

const panel = '[data-slot="example-comments-panel-panel"] [data-slot="comment-panel"]'
const items = `${panel} [data-slot="comment-panel-item"]`
const card = '[data-slot="comment-card"]'
const cardField = `${card} [data-slot="prompt-input-textarea"]`
const panelField = `${panel} [data-slot="comment-panel-composer"] [data-slot="prompt-input-textarea"]`
const text = async (page, slot, expected) => {
  const node = page.locator(`[data-slot="${slot}"]`)
  await page.waitForFunction(([selector, value]) => document.querySelector(selector)?.textContent === value, [`[data-slot="${slot}"]`, expected], { timeout: 5000 }).catch(() => {})
  assert.equal(await node.textContent(), expected)
}
const state = (page, expected) => text(page, "example-comments-panel-state", expected)
const log = (page, expected) => text(page, "example-comments-panel-log", expected)
const ids = page => page.locator(items).evaluateAll(nodes => nodes.map(node => node.getAttribute("data-thread-id")))

export default quiet([
  {
    name: "the panel lists the open threads and counts both filters",
    run: async (page) => {
      await page.waitForFunction(selector => document.querySelectorAll(selector).length === 2, items)
      assert.deepEqual((await ids(page)).sort(), ["thread-1", "thread-2"])
      assert.equal(await page.locator(`${panel} [aria-label="Filter comments"] [role="radio"]`).first().getAttribute("aria-checked"), "true")
      await state(page, "thread none, status open, sources web,mail, picked none")
    },
  },
  {
    name: "the resolved filter shows the resolved thread, an arrow key goes back",
    run: async (page) => {
      await page.locator(`${panel} [aria-label="Filter comments"] [role="radio"]`).nth(1).click()
      await state(page, "thread none, status resolved, sources web,mail, picked none")
      await page.waitForFunction(selector => document.querySelectorAll(selector).length === 1, items)
      assert.deepEqual(await ids(page), ["thread-3"])
      await page.keyboard.press("ArrowLeft")
      await state(page, "thread none, status open, sources web,mail, picked none")
      assert.equal(await page.evaluate(() => document.activeElement?.getAttribute("aria-checked")), "true")
    },
  },
  {
    name: "a source chip turns off and on",
    run: async (page) => {
      await page.locator(`${panel} [aria-label="Sources"] button`).first().click()
      await state(page, "thread none, status open, sources mail, picked none")
      assert.equal(await page.locator(`${panel} [aria-label="Sources"] button`).first().getAttribute("aria-pressed"), "false")
      await page.locator(`${panel} [aria-label="Sources"] button`).first().click()
      await state(page, "thread none, status open, sources web,mail, picked none")
    },
  },
  {
    name: "a row opens its thread with focus, a reply lands, Back returns focus to the row",
    run: async (page) => {
      await page.locator(`${items}[data-thread-id="thread-1"]`).click()
      await state(page, "thread thread-1, status open, sources web,mail, picked thread-1")
      await page.waitForSelector(`${panel}[data-view="thread"] [data-slot="comment-thread"]`)
      await page.waitForFunction(selector => document.querySelector(selector)?.contains(document.activeElement), `${panel} [data-slot="comment-thread"]`, { timeout: 5000 }).catch(async () => assert.fail(`focus is on ${await page.evaluate(() => document.activeElement?.outerHTML.slice(0, 120))}`))
      const field = `${panel} [data-slot="comment-thread"] [data-slot="prompt-input-textarea"]`
      await page.locator(field).first().fill("On it.")
      await page.locator(field).first().press("Enter")
      await page.locator(`${panel} [data-slot="comment-reply"] p`).filter({ hasText: /^On it\.$/ }).first().waitFor()
      await page.getByRole("button", { name: "Back to comments" }).click()
      await state(page, "thread none, status open, sources web,mail, picked thread-1")
      await page.waitForFunction(() => document.activeElement?.getAttribute("data-thread-id") === "thread-1", undefined, { timeout: 5000 }).catch(async () => assert.fail(`focus after Back is on ${await page.evaluate(() => document.activeElement?.outerHTML.slice(0, 120))}`))
    },
  },
  {
    name: "group headers and list actions render while a row expands inline",
    run: async (page) => {
      const toggle = page.getByRole("button", { name: "Group comments" })
      await toggle.click()
      assert.equal(await page.locator('[data-slot="comment-panel-actions"]').textContent(), "Options")
      assert.deepEqual((await page.locator('[data-slot="comment-panel-group-header"]').allTextContents()).sort(), ["Ana Ruiz (1)", "Ben Okafor (1)"])
      await page.locator(`${items}[data-thread-id="thread-2"]`).click()
      await page.locator('[data-slot="comment-panel-group"] [data-slot="comment-thread"]').waitFor()
      assert.deepEqual(await ids(page), ["thread-1"])
      await page.getByRole("button", { name: "Close", exact: true }).first().click()
      await toggle.click()
    },
  },
  {
    name: "the panel composer creates a page thread",
    run: async (page) => {
      await page.locator(panelField).fill("A new page note.")
      await page.locator(panelField).press("Enter")
      await page.waitForFunction(selector => document.querySelectorAll(selector).length === 3, items)
      assert.equal(await page.locator(panelField).inputValue(), "")
    },
  },
  {
    name: "opening a thread and going back keeps an unsent page draft",
    run: async (page) => {
      await page.locator(panelField).fill("Keep this draft.")
      await page.locator(`${items}[data-thread-id="thread-1"]`).click()
      await page.waitForSelector(`${panel}[data-view="thread"] [data-slot="comment-thread"]`)
      await page.getByRole("button", { name: "Back to comments" }).click()
      await page.waitForSelector(panelField)
      assert.equal(await page.locator(panelField).inputValue(), "Keep this draft.")
      await page.locator(panelField).fill("")
    },
  },
  {
    name: "the card composer opens at its anchor, Escape closes it",
    run: async (page) => {
      await page.getByRole("button", { name: "New comment", exact: true }).click()
      await page.waitForSelector(`${card}[data-kind="composer"]`)
      const box = await page.locator(card).boundingBox()
      assert.ok(box && box.width > 0 && box.height > 0)
      assert.equal(await page.locator(card).evaluate(node => getComputedStyle(node).position), "fixed")
      assert.equal(await page.locator(card).evaluate(node => node.style.zIndex), "101")
      await page.locator(cardField).press("F2")
      await page.waitForFunction(selector => document.querySelector(selector)?.style.left === "140px", card)
      assert.equal(await page.locator(card).evaluate(node => node.style.width), "340px")
      await page.locator(cardField).press("F2")
      await page.waitForFunction(selector => document.querySelector(selector)?.style.width === "288px", card)
      await page.locator(cardField).focus()
      await page.locator(cardField).press("Escape")
      await log(page, "Cancelled.")
      assert.equal(await page.locator(card).count(), 0)
    },
  },
  {
    name: "a failing card send keeps the text and shows the error, the retry sends it",
    run: async (page) => {
      await page.getByRole("button", { name: "New comment", exact: true }).click()
      const retry = page.getByRole("button", { name: "Fail next send", exact: true })
      const subscriptions = await retry.evaluate(async button => {
        let added = 0
        const listen = window.addEventListener
        window.addEventListener = function (...args) {
          if (args[0] === "scroll" && args[2] === true) added++
          return listen.apply(this, args)
        }
        try {
          button.click()
          await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))
          return added
        } finally {
          window.addEventListener = listen
        }
      })
      assert.equal(subscriptions, 0)
      await page.locator(cardField).fill("Pin note")
      await page.locator(cardField).press("Enter")
      await page.waitForSelector(`${card} [data-slot="comment-composer-error"]`)
      assert.equal(await page.locator(`${card} [data-slot="comment-composer-error"]`).innerText(), "The server refused the comment.")
      assert.equal(await page.locator(cardField).inputValue(), "Pin note")
      await page.locator(cardField).press("Enter")
      await log(page, "Sent: Pin note")
      assert.equal(await page.locator(card).count(), 0)
    },
  },
  {
    name: "switching pages clears the draft and keeps new comments on the second page",
    run: async (page) => {
      const switchPage = page.getByRole("button", { name: "Switch page" })
      const field = page.locator(panelField)
      await field.fill("First page draft")
      await switchPage.click()
      await page.waitForFunction(selector => document.querySelectorAll(selector).length === 0, items)
      assert.equal(await field.inputValue(), "")
      await field.fill("Second page note")
      await field.press("Enter")
      await page.locator(items).getByText("Second page note").waitFor()
      await switchPage.click()
      await page.waitForFunction(selector => document.querySelectorAll(selector).length === 3, items)
      await switchPage.click()
      await page.locator(items).getByText("Second page note").waitFor()
      assert.equal(await page.locator(items).count(), 1)
    },
  },
])
