import assert from "node:assert/strict"

const textarea = '[data-slot="prompt-input-textarea"]'
const messages = page => page.locator('[data-slot="chat-message"]')

export default [
  { name: "Tab to the viewport", run: page => page.keyboard.press("Tab") },
  { name: "Tab to the prompt", run: page => page.keyboard.press("Tab") },
  {
    name: "type and send a prompt",
    run: async (page) => {
      await page.keyboard.type("Raise the limit")
      await page.keyboard.press("Enter")
      await page.waitForFunction(() => document.querySelectorAll('[data-slot="chat-message"]').length === 3)
      assert.equal(await page.locator(textarea).inputValue(), "")
    },
  },
  {
    name: "the new message is the last one",
    run: async (page) => {
      assert.equal(await messages(page).last().getAttribute("data-role"), "user")
      assert.match(await messages(page).last().innerText(), /Raise the limit/)
    },
  },
  {
    name: "scroll the viewport to the top",
    run: async (page) => {
      await page.locator('[data-slot="message-scroller-viewport"]').evaluate(node => {
        node.scrollTop = 0
      })
    },
  },
]
