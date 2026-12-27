import assert from "node:assert/strict"

const textarea = '[data-slot="prompt-input-textarea"]'
const sent = (page, text) => page.waitForFunction(expected => document.querySelector('[data-slot="example-prompt-input-sent"]')?.textContent === expected, text)
const value = page => page.locator(textarea).inputValue()
const submitDisabled = page => page.locator('[data-slot="prompt-input-submit"]').isDisabled()

function paste(element) {
  const clipboardData = new DataTransfer()
  clipboardData.items.add(new File(["hello"], "notes.txt", { type: "text/plain" }))
  element.dispatchEvent(new ClipboardEvent("paste", { bubbles: true, cancelable: true, clipboardData }))
}

function composingEnter(element) {
  return element.dispatchEvent(new KeyboardEvent("keydown", { bubbles: true, cancelable: true, isComposing: true, key: "Enter" }))
}

export default [
  {
    name: "send is off while empty",
    run: async page => assert.equal(await submitDisabled(page), true),
  },
  { name: "Tab to the prompt", run: page => page.keyboard.press("Tab") },
  {
    name: "type a prompt",
    run: async (page) => {
      await page.keyboard.type("Fix the build")
      assert.equal(await value(page), "Fix the build")
      assert.equal(await submitDisabled(page), false)
    },
  },
  {
    name: "typing adds no text node, so the browser keeps the styles of the page",
    run: async (page) => {
      assert.equal(await page.locator(textarea).evaluate(element => element.childNodes.length), 0)
    },
  },
  {
    name: "Shift+Enter adds a line and does not send",
    run: async (page) => {
      await page.keyboard.press("Shift+Enter")
      await page.keyboard.type("and the tests")
      assert.equal(await value(page), "Fix the build\nand the tests")
      await sent(page, "Nothing sent yet.")
    },
  },
  {
    name: "Enter during an IME composition does not send",
    run: async (page) => {
      assert.equal(await page.locator(textarea).evaluate(composingEnter), true)
      await sent(page, "Nothing sent yet.")
    },
  },
  {
    name: "Enter sends",
    run: async (page) => {
      await page.keyboard.press("Enter")
      await sent(page, "Sent: Fix the build\nand the tests")
      assert.equal(await value(page), "Fix the build\nand the tests")
    },
  },
  {
    name: "paste a file",
    run: async (page) => {
      await page.locator(textarea).evaluate(paste)
      await page.waitForSelector('[data-slot="attachment-title"]:text-is("notes.txt")')
      assert.equal(await page.locator('[data-slot="prompt-input-submit"]').getAttribute("data-loading"), null)
    },
  },
  {
    name: "remove the attachment",
    run: async (page) => {
      await page.getByRole("button", { name: "Remove notes.txt" }).click()
      await page.waitForSelector('[data-slot="prompt-input-attachments"]', { state: "detached" })
    },
  },
  {
    name: "click send",
    run: async (page) => {
      await page.locator(textarea).fill("Ship it")
      await page.getByRole("button", { name: "Send prompt" }).click()
      await sent(page, "Sent: Ship it")
    },
  },
]
