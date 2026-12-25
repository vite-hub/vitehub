import assert from "node:assert/strict"
import { quiet } from "./quiet.mjs"

const png = [...Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==", "base64")]
const list = '[data-slot="example-comments-list"] > [data-slot="comment-list"]'
const rows = `${list} [data-slot="comment-list-item"]`
const state = '[data-slot="example-comments-list-state"]'
const composer = '[data-slot="example-comments-list-composer"]'
const reply = '[data-slot="example-comments-list-thread"]'
const cards = `${composer} [data-slot="comment-image-stack-card"]`
const dialog = ".vh-image-gallery__body"
const prepared = new WeakSet()
const readout = (page, selector, text) => page.waitForFunction(([target, expected]) => document.querySelector(target)?.textContent === expected, [selector, text])
const count = (page, selector, wanted) => page.waitForFunction(([target, expected]) => document.querySelectorAll(target).length === expected, [selector, wanted])
const filter = (page, name) => page.locator(`${list} [data-slot="comment-filter"]`, { hasText: name })
const parts = '[data-slot="example-comments-list-parts"]'
const pin = `${parts} [data-slot="comment-pin"]`
const pinState = '[data-slot="example-comments-list-pin"]'
const settle = page => page.evaluate(() => new Promise(resolve => setTimeout(resolve, 150)))
const stillHovered = async (page) => {
  await settle(page)
  assert.match(await page.locator(pinState).textContent(), /^hovered \d+$/)
}
const prepare = async (page) => {
  if (prepared.has(page)) return
  prepared.add(page)
  await page.route("**/pictures/*", route => route.fulfill({ body: Buffer.from(png), contentType: "image/png" }))
  await page.evaluate(() => { URL.createObjectURL = file => `/pictures/${file.name}` })
}
const fan = async (page) => {
  await page.locator(`${composer} [data-slot="comment-image-stack"]`).hover()
  await page.waitForSelector(`${composer} [data-slot="comment-image-stack"][data-fanned="true"]`)
}
const closeDialog = async (page) => {
  await page.keyboard.press("Escape")
  await page.waitForSelector(dialog, { state: "detached" })
}

export default quiet([
  {
    name: "the list shows the two open comments and the counts",
    run: async (page) => {
      await count(page, rows, 2)
      assert.match(await filter(page, "Open").textContent(), /Open\s*2/)
      assert.match(await filter(page, "Resolved").textContent(), /Resolved\s*1/)
      assert.equal(await page.locator('[data-slot="comment-toolbar-list"] span').textContent(), "2")
    },
  },
  {
    name: "the Resolved filter adds the resolved comment",
    run: async (page) => {
      await filter(page, "Resolved").click()
      await count(page, rows, 3)
      assert.equal(await filter(page, "Resolved").getAttribute("aria-pressed"), "true")
    },
  },
  {
    name: "the Mine filter keeps the comments of the user",
    run: async (page) => {
      await filter(page, "Mine").click()
      await count(page, rows, 1)
      assert.match(await page.locator(rows).first().textContent(), /Check the price/)
    },
  },
  {
    name: "the filters turn off again",
    run: async (page) => {
      await filter(page, "Mine").click()
      await filter(page, "Resolved").click()
      await count(page, rows, 2)
      assert.equal(await filter(page, "Mine").getAttribute("aria-pressed"), "false")
    },
  },
  {
    name: "the toolbar toggles the list and the comment mode",
    run: async (page) => {
      const listButton = page.locator('[data-slot="comment-toolbar-list"]')
      assert.equal(await listButton.getAttribute("aria-label"), "Comment list, 2 on this page")
      await listButton.click()
      await readout(page, state, "open none, mode off, list open")
      assert.equal(await listButton.getAttribute("aria-pressed"), "true")
      await page.locator('[data-slot="comment-toolbar-mode"]').click()
      await readout(page, state, "open none, mode on, list open")
      await page.locator('[data-slot="comment-toolbar-mode"]').click()
      await readout(page, state, "open none, mode off, list open")
    },
  },
  {
    name: "a row opens its thread",
    run: async (page) => {
      await page.locator(rows).nth(1).click()
      await readout(page, state, "open thread-2, mode off, list open")
      assert.equal(await page.locator(rows).nth(1).getAttribute("aria-current"), "true")
    },
  },
  {
    name: "a pin opens its thread",
    run: async (page) => {
      await page.locator(pin).click()
      await readout(page, state, "open thread-1, mode off, list open")
      assert.equal(await page.locator(pin).getAttribute("data-active"), "true")
    },
  },
  {
    name: "the pin leaves only when the pointer and the focus are both gone",
    run: async (page) => {
      await page.locator(pin).hover()
      await page.locator(pin).focus()
      await page.mouse.move(0, 0)
      await stillHovered(page)
      await page.locator(pin).blur()
      await readout(page, pinState, "left")
      await page.locator(pin).focus()
      await page.locator(pin).hover()
      await page.locator(pin).blur()
      await stillHovered(page)
      await page.mouse.move(0, 0)
      await readout(page, pinState, "left")
    },
  },
  {
    name: "the list renders a custom preview in each row",
    run: async (page) => {
      const previews = '[data-slot="example-comments-list-preview"] [data-slot="comment-list-item"] [data-slot="example-preview"]'
      await count(page, previews, 2)
      assert.equal(await page.locator(previews).first().textContent(), "#1 Check the price on this page.")
      assert.match(await page.locator('[data-slot="example-comments-list-preview"] [data-slot="comment-list-item"]').first().textContent(), /Ana Ruiz/)
    },
  },
  {
    name: "the list renders a custom row in place of the row",
    run: async (page) => {
      const custom = '[data-slot="example-comments-list-row"] [data-slot="comment-list-item"]'
      await count(page, `${custom} [data-slot="example-row"]`, 2)
      assert.equal(await page.locator(custom).first().textContent(), "thread-1: Check the price on this page.")
    },
  },
  {
    name: "the selection bar comments and suggests",
    run: async (page) => {
      const hints = page.locator('[data-slot="comment-selection-bar"] [data-slot="example-hint"]')
      assert.equal(await hints.count(), 2)
      assert.deepEqual(await hints.evaluateAll(nodes => nodes.map(node => [node.dataset.side, node.dataset.shortcut, node.title, node.firstElementChild?.getAttribute("title") ?? null])), [["top", "C", "Comment on the selected text", null], ["top", "E", "Suggest new words", null]])
      await page.locator('[data-slot="comment-selection-bar"] [data-action="comment"]').click()
      await readout(page, '[data-slot="example-comments-list-log"]', "Comment on the selection.")
      await page.locator('[data-slot="comment-selection-bar"] [data-action="suggest"]').click()
      await readout(page, '[data-slot="example-comments-list-log"]', "Suggest on the selection.")
    },
  },
  {
    name: "the trigger names its count and the new comments",
    run: async (page) => {
      const trigger = page.locator('[aria-label="Comments, 2 open, 1 new since you last looked"]')
      assert.equal(await trigger.locator('[data-slot="comment-count"][data-example]').textContent(), "2 open")
      await trigger.click()
      await readout(page, '[data-slot="example-comments-list-log"]', "Trigger pressed.")
    },
  },
  {
    name: "the reply shows its pictures and steps through them in the gallery",
    run: async (page) => {
      await prepare(page)
      await page.getByRole("button", { name: "Add reply pictures", exact: true }).dispatchEvent("click")
      await count(page, `${reply} [data-slot="comment-reply-image"]`, 2)
      await page.locator(`${reply} [data-slot="comment-reply-image"]`).first().click()
      await page.waitForSelector(dialog)
      assert.equal(await page.locator(".vh-image-dialog__name").textContent(), "one.png")
      await page.getByRole("button", { name: "Next picture", exact: true }).click()
      await page.waitForFunction(() => document.querySelector(".vh-image-dialog__name")?.textContent === "two.png")
      await closeDialog(page)
    },
  },
  {
    name: "picked pictures add to the stack",
    run: async (page) => {
      await prepare(page)
      await page.setInputFiles(`${composer} input[type="file"]`, [{ buffer: Buffer.from(png), mimeType: "image/png", name: "one.png" }, { buffer: Buffer.from(png), mimeType: "image/png", name: "two.png" }])
      await count(page, cards, 2)
      assert.equal(await page.locator(`${composer} [data-slot="comment-image-stack-count"]`).textContent(), "2")
    },
  },
  {
    name: "hovering the stack fans it out",
    run: async (page) => {
      await fan(page)
      assert.equal(await page.locator(`${composer} [aria-label="Remove one.png"]`).count(), 1)
    },
  },
  {
    name: "a picture opens in the gallery and Escape closes it",
    run: async (page) => {
      await page.locator(`${composer} [aria-label="Preview one.png"]`).dispatchEvent("click")
      await page.waitForSelector(dialog)
      assert.equal(await page.locator(".vh-image-dialog__name").textContent(), "one.png")
      await closeDialog(page)
    },
  },
  {
    name: "Enter on a remove button takes the picture out",
    run: async (page) => {
      await fan(page)
      await page.locator(`${composer} [aria-label="Remove one.png"]`).focus()
      await page.keyboard.press("Enter")
      await count(page, cards, 1)
      assert.equal(await page.locator(`${composer} [aria-label="Preview two.png"]`).count(), 1)
    },
  },
  {
    name: "a pasted picture lands in the stack",
    run: async (page) => {
      await page.locator(`${composer} [data-slot="prompt-input-textarea"]`).evaluate((field, bytes) => {
        const data = new DataTransfer()
        data.items.add(new File([new Uint8Array(bytes)], "pasted.png", { type: "image/png" }))
        field.dispatchEvent(new ClipboardEvent("paste", { bubbles: true, cancelable: true, clipboardData: data }))
      }, png)
      await count(page, cards, 2)
      assert.equal(await page.locator(`${composer} [aria-label="Preview pasted.png"]`).count(), 1)
    },
  },
])
