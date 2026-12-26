import assert from "node:assert/strict"
import { quiet } from "./quiet.mjs"

const open = '[data-slot="example-comments-thread-open"]'
const resolved = '[data-slot="example-comments-thread-resolved"]'
const field = `${open} [data-slot="comment-thread-composer"] [data-slot="prompt-input-textarea"], ${open} > [data-slot="comment-thread"] > [data-slot="comment-composer"] [data-slot="prompt-input-textarea"]`
const replies = `${open} [data-slot="comment-reply"]`
const log = (page, text) => page.waitForFunction(expected => document.querySelector('[data-slot="example-comments-thread-log"]')?.textContent === expected, text)
const counts = (page, text) => page.waitForFunction(expected => document.querySelector('[data-slot="example-comments-thread-calls"]')?.textContent === expected, text)
const control = (page, name) => page.getByRole("button", { name, exact: true }).dispatchEvent("click")
const typed = async (page, selector, text) => {
  await page.locator(selector).first().click()
  await page.locator(selector).first().fill("")
  await page.locator(selector).first().pressSequentially(text)
}

// Hydration can defer the first motion preference read until the list changes.
// Start the page-lifetime listener before comparing mounted resources.
export const ready = page => page.evaluate(() => import("/steps/thread-motion.mjs"))

export default quiet([
  {
    name: "React sends the draft text and mention IDs shown after editing",
    run: async (page) => {
      if (new URL(page.url()).searchParams.get("framework") !== "react") return
      const result = await page.evaluate(async () => (await import("/steps/react-draft.mjs")).sendDraft())
      assert.deepEqual(result, { rendered: "Hello @cy", submitted: { body: "Hello @cy", mentions: ["cy"] } })
    },
  },
  {
    name: "mention: @ opens the people, an arrow and Enter put the mention in the box",
    run: async (page) => {
      await typed(page, field, "Hi @")
      await page.waitForSelector(`${open} [data-slot="comment-composer-mentions"][role="listbox"]`)
      await page.locator(field).first().press("ArrowDown")
      await page.locator(field).first().press("Enter")
      await page.waitForFunction(selector => document.querySelector(selector)?.value.startsWith("Hi @cy"), field)
      assert.equal(await page.locator(`${open} [data-slot="comment-composer-mentions"]`).count(), 0)
    },
  },
  {
    name: "send: the reply lands with a mention chip",
    run: async (page) => {
      await page.locator(field).first().press("Enter")
      await log(page, "Replied: Hi @cy")
      await page.waitForFunction(selector => document.querySelectorAll(selector).length === 3, replies)
      assert.equal(await page.locator(`${replies} [data-slot="comment-mention"]`).innerText(), "@cy")
      assert.equal(await page.locator(field).first().inputValue(), "")
      await counts(page, "calls 1, closes 0")
    },
  },
  {
    name: "Escape on a dirty box shakes it and does not close",
    run: async (page) => {
      await typed(page, field, "Draft")
      await page.locator(field).first().press("Escape")
      await page.waitForSelector(`${open} [data-slot="comment-composer"][data-shake]`)
      await counts(page, "calls 1, closes 0")
      assert.equal(await page.locator(field).first().inputValue(), "Draft")
      await page.locator(field).first().fill("")
    },
  },
  {
    name: "edit and save: the body changes and shows edited",
    run: async (page) => {
      await page.locator(`${replies}:first-child [aria-label="Edit"]`).first().click()
      const box = `${replies} [data-slot="comment-composer"] [data-slot="prompt-input-textarea"]`
      await page.waitForSelector(box)
      await page.locator(box).fill("Check the price again.")
      await page.locator(box).press("Enter")
      await log(page, "Edited: Check the price again.")
      await page.waitForSelector(`${replies} [data-slot="comment-reply-edited"]`)
      assert.equal(await page.locator(`${replies} [data-slot="comment-composer"]`).count(), 0)
    },
  },
  {
    name: "resolve and reopen flip the status",
    run: async (page) => {
      await page.locator(`${open} [aria-label="Resolve"]`).click()
      await log(page, "Resolved.")
      await page.waitForSelector(`${open} [data-slot="comment-thread"][data-status="resolved"]`)
      await page.locator(`${open} [aria-label="Reopen"]`).click()
      await log(page, "Reopened.")
      await page.waitForSelector(`${open} [data-slot="comment-thread"][data-status="open"]`)
    },
  },
  {
    name: "a failing reply keeps the text and shows the error, the retry sends it",
    run: async (page) => {
      await control(page, "Fail next send")
      await typed(page, field, "Try me")
      await page.locator(field).first().press("Enter")
      await page.waitForSelector(`${open} [data-slot="comment-composer-error"]`)
      assert.equal(await page.locator(`${open} [data-slot="comment-composer-error"]`).innerText(), "The server refused the reply.")
      assert.equal(await page.locator(field).first().inputValue(), "Try me")
      await counts(page, "calls 2, closes 0")
      await page.locator(field).first().press("Enter")
      await log(page, "Replied: Try me")
      assert.equal(await page.locator(`${open} [data-slot="comment-composer-error"]`).count(), 0)
    },
  },
  {
    name: "a send while busy is ignored",
    run: async (page) => {
      await control(page, "Hold sends")
      await typed(page, field, "Held")
      await page.locator(field).first().press("Enter")
      await counts(page, "calls 4, closes 0")
      await page.locator(field).first().press("Enter")
      await page.locator(field).first().press("Enter")
      await page.waitForTimeout(100)
      await counts(page, "calls 4, closes 0")
      await control(page, "Release send")
      await log(page, "Replied: Held")
      assert.equal(await page.locator(field).first().inputValue(), "")
    },
  },
  {
    name: "a failing people lookup says so, and Retry loads them",
    run: async (page) => {
      await control(page, "Break lookup")
      await typed(page, field, "Hi @")
      await page.waitForSelector(`${open} [data-slot="comment-composer-mentions"][data-state="error"]`)
      assert.equal(await page.locator(`${open} [data-slot="comment-composer-mention-empty"]`).innerText(), "Couldn’t load people.")
      await control(page, "Fix lookup")
      await page.locator(`${open} [data-slot="comment-composer-mentions"] button`).dispatchEvent("click")
      await page.waitForSelector(`${open} [data-slot="comment-composer-mentions"][role="listbox"]`)
      await page.locator(field).first().press("Escape")
      await page.locator(field).first().fill("")
    },
  },
  {
    name: "a press outside a clean thread closes it",
    run: async (page) => {
      await page.getByRole("button", { name: "Fix lookup", exact: true }).click()
      await page.waitForFunction(() => document.querySelector('[data-slot="example-comments-thread-calls"]')?.textContent?.endsWith("closes 1"))
    },
  },
  {
    name: "delete asks first, then removes the thread",
    run: async (page) => {
      await page.locator(`${resolved} [aria-label="Delete"]`).dispatchEvent("click")
      await page.waitForSelector(`${resolved} [data-slot="comment-reply-confirm"]`)
      await page.locator(`${resolved} [data-slot="comment-reply-confirm"]`).getByRole("button", { name: "Delete thread" }).dispatchEvent("click")
      await log(page, "Deleted: message-3")
      await page.waitForFunction(selector => !document.querySelector(selector), resolved)
    },
  },
])
