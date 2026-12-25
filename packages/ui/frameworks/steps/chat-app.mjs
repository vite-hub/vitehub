import assert from "node:assert/strict"

const textarea = '[data-slot="prompt-input-textarea"]'
const session = (page, title) => page.locator('[data-slot="chat-app-sessions"] [data-slot="button"]', { hasText: title })
const current = page => page.locator('[data-slot="chat-app-sessions"] [aria-current="page"]').innerText()
const transcript = page => page.locator('[data-slot="message-scroller-content"]').innerText()

const choose = title => ({
  name: `open ${title}`,
  run: async (page) => {
    await session(page, title).click()
    await page.waitForFunction(text => document.querySelector('[data-slot="chat-app-sessions"] [aria-current="page"]')?.textContent?.trim() === text, title)
    assert.equal(await current(page), title)
  },
})

export default [
  {
    name: "the first session is open",
    run: async (page) => {
      assert.equal(await current(page), "Production deploy failure")
      assert.match(await transcript(page), /Why did the 09:05 deploy fail\?/)
      assert.equal(await page.locator('[data-slot="chat-session"]').getAttribute("aria-label"), "Production deploy failure")
    },
  },
  choose("Release readiness"),
  {
    name: "the other session shows its own messages",
    run: async (page) => {
      assert.match(await transcript(page), /Is the release ready to ship\?/)
      assert.doesNotMatch(await transcript(page), /09:05/)
    },
  },
  choose("New session"),
  {
    name: "an empty session asks for a first message",
    run: async (page) => {
      assert.match(await page.locator('[data-slot="chat-app-empty"]').innerText(), /Ask a question/)
      assert.equal(await page.locator('[data-slot="chat-message"]').count(), 0)
    },
  },
  {
    name: "send a message and wait for the reply",
    run: async (page) => {
      await page.locator(textarea).fill("Hello")
      await page.keyboard.press("Enter")
      await page.waitForSelector('[data-slot="chat-status"]')
      assert.equal(await page.locator(textarea).inputValue(), "")
      await page.waitForFunction(() => document.querySelectorAll('[data-slot="chat-message"]').length === 2)
      assert.match(await transcript(page), /This preview does not run a model/)
      assert.equal(await page.locator('[data-slot="chat-status"]').count(), 0)
      assert.equal(await page.locator('[data-slot="chat-app-empty"]').count(), 0)
    },
  },
  {
    name: "stop a reply that is on its way",
    run: async (page) => {
      await page.locator(textarea).fill("Another")
      await page.keyboard.press("Enter")
      await page.waitForSelector('[data-slot="chat-status"]')
      await page.locator('[data-slot="prompt-input-submit"]').click()
      await page.waitForFunction(() => !document.querySelector('[data-slot="chat-status"]'))
      await page.evaluate(() => new Promise(resolve => setTimeout(resolve, 800)))
      assert.equal(await page.locator('[data-slot="chat-message"]').count(), 3)
    },
  },
  {
    name: "a draft does not follow the reader to another session",
    run: async (page) => {
      await page.locator(textarea).fill("A draft")
      await session(page, "Production deploy failure").click()
      await page.waitForFunction(() => document.querySelector('[data-slot="chat-app-sessions"] [aria-current="page"]')?.textContent?.trim() === "Production deploy failure")
      assert.equal(await page.locator(textarea).inputValue(), "")
    },
  },
]

export const mobile = [
  choose("Release readiness"),
  {
    name: "the sessions sit above the transcript",
    run: async (page) => {
      const nav = await page.locator('[data-slot="chat-app-sessions"]').boundingBox()
      const chat = await page.locator('[data-slot="chat-session"]').boundingBox()
      assert.ok(nav.y + nav.height <= chat.y + 1, "the session list is not above the transcript")
    },
  },
]
