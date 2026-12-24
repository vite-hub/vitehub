import assert from "node:assert/strict"

const textarea = '[data-slot="prompt-input-textarea"]'
const messages = page => page.locator('[data-slot="chat-message"]')

const viewport = page => page.locator('[data-slot="message-scroller-viewport"]')
const button = page => page.locator('[data-slot="message-scroller-button"]')
const prompt = ["Raise the limit", ...Array.from({ length: 24 }, (_, line) => `Detail ${line + 1} of the request`)].join("\n")
const atEnd = async page => (await viewport(page).getAttribute("data-at-end")) !== null
const metrics = page => viewport(page).evaluate(node => ({ client: node.clientHeight, scroll: node.scrollHeight, top: node.scrollTop }))
const grow = page => page.locator('[data-slot="message-scroller-content"]').evaluate((node) => {
  const filler = document.createElement("p")
  filler.dataset.filler = ""
  filler.style.cssText = "height: 240px; margin: 0"
  node.append(filler)
})
const frames = page => page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))))

export default [
  { name: "Tab to the viewport", run: page => page.keyboard.press("Tab") },
  { name: "Tab to the prompt", run: page => page.keyboard.press("Tab") },
  {
    name: "type and send a multi-line prompt",
    run: async (page) => {
      await page.locator(textarea).fill(prompt)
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
      assert.match(await messages(page).last().innerText(), /Detail 24 of the request/)
    },
  },
  {
    name: "the transcript overflows",
    run: async (page) => {
      const { client, scroll } = await metrics(page)
      assert.ok(scroll > client + 100, `scrollHeight ${scroll} does not pass clientHeight ${client}`)
    },
  },
  {
    name: "jump to the end",
    run: async (page) => {
      await viewport(page).evaluate((node) => {
        node.scrollTop = node.scrollHeight
      })
      await page.waitForFunction(() => document.querySelector('[data-slot="message-scroller-viewport"]').hasAttribute("data-at-end"))
      assert.equal(await button(page).isVisible(), false)
    },
  },
  {
    name: "content that grows at the end is followed",
    run: async (page) => {
      await grow(page)
      await frames(page)
      const { client, scroll, top } = await metrics(page)
      assert.ok(scroll - client - top <= 8, `the viewport stayed ${scroll - client - top}px above the end`)
      assert.equal(await atEnd(page), true)
    },
  },
  {
    name: "a wheel up leaves the end and shows the button",
    run: async (page) => {
      const box = await viewport(page).boundingBox()
      await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2)
      const before = (await metrics(page)).top
      await page.mouse.wheel(0, -200)
      await page.waitForFunction(() => !document.querySelector('[data-slot="message-scroller-viewport"]').hasAttribute("data-at-end"))
      assert.ok((await metrics(page)).top < before, "the wheel did not move the viewport")
      await button(page).waitFor({ state: "visible" })
      assert.equal(await button(page).getAttribute("data-active"), "true")
    },
  },
  {
    name: "content that grows after a wheel up is not followed",
    run: async (page) => {
      const before = await metrics(page)
      await grow(page)
      await frames(page)
      await frames(page)
      const after = await metrics(page)
      assert.ok(after.scroll > before.scroll, "the content did not grow")
      assert.equal(after.top, before.top)
      assert.equal(await atEnd(page), false)
    },
  },
  {
    name: "the button returns to the end and hands focus to the viewport",
    run: async (page) => {
      await button(page).focus()
      await button(page).click()
      await page.waitForFunction(() => document.querySelector('[data-slot="message-scroller-viewport"]').hasAttribute("data-at-end"))
      await button(page).waitFor({ state: "hidden" })
      const { client, scroll, top } = await metrics(page)
      assert.ok(scroll - client - top <= 8, `the viewport is ${scroll - client - top}px from the end`)
      assert.equal(await page.evaluate(() => document.activeElement?.getAttribute("data-slot")), "message-scroller-viewport")
      await page.locator("[data-filler]").evaluateAll(nodes => nodes.forEach(node => node.remove()))
    },
  },
  {
    name: "scroll the viewport to the top",
    run: async (page) => {
      await viewport(page).evaluate((node) => {
        node.scrollTop = 0
      })
      await page.waitForFunction(() => document.querySelector('[data-slot="message-scroller-button"]').getAttribute("data-active") === "true")
      assert.equal(await atEnd(page), false)
      assert.equal((await metrics(page)).top, 0)
      await frames(page)
    },
  },
]
