import assert from "node:assert/strict"
import { readFile } from "node:fs/promises"
import { test } from "node:test"
import { chromium } from "playwright-core"

test("a standalone card composes and replies in a closed shadow root", async (t) => {
  const browser = await chromium.launch()
  t.after(() => browser.close())
  const page = await browser.newPage({ reducedMotion: "reduce" })
  const code = await readFile(new URL("../../dist/card.js", import.meta.url), "utf8")
  const fixture = await page.evaluateHandle(async (source) => {
    const url = URL.createObjectURL(new Blob([source], { type: "text/javascript" }))
    const { mountCommentCard } = await import(url)
    URL.revokeObjectURL(url)
    const shadow = document.body.attachShadow({ mode: "closed" })
    const card = mountCommentCard(shadow, { trustedOnly: true, inset: { top: 56 } })
    const anchor = { attach: "pin", rect: { left: 20, right: 40, top: 12, bottom: 32 } }
    const user = { id: "reader", name: "Reader" }
    const sent = []
    const close = () => card.show(null)
    card.show({
      kind: "composer", anchor, context: { pin: true }, onCancel: close,
      onSubmit(body, mentions, files) {
        sent.push([body, mentions, files])
        const createdAt = Date.now()
        card.show({
          kind: "thread", anchor, user,
          thread: {
            id: "t1", scope: "site", n: 1, subject: { kind: "page", id: "/" }, anchor: { kind: "page" },
            author: user, status: "open", createdAt, updatedAt: createdAt,
            messages: [{ id: "m1", threadId: "t1", author: user, body, mentions, attachments: [], createdAt }],
          },
          can: action => action === "reply",
          onReply: (...args) => sent.push(args),
          onClose: close,
          slots: { after: host => host.append("Screenshot") },
        })
      },
    })
    return { shadow, card, sent }
  }, code)
  const element = selector => fixture.evaluateHandle(({ shadow }, selector) => shadow.querySelector(selector), selector)
  const field = await element("textarea")
  assert.equal(await field.getAttribute("placeholder"), "Comment, ↵ to send")
  const shell = await element('[data-slot="comment-card"]')
  assert.equal(await shell.evaluate(node => getComputedStyle(node).borderTopLeftRadius), "6px")
  assert.equal((await shell.boundingBox()).y, 56)
  await field.fill("Check the link")
  const send = await element('[data-slot="prompt-input-submit"]')
  assert.equal(await send.isEnabled(), true)
  await send.evaluate(button => button.click())
  const allowed = await field.evaluate((input) => {
    const events = ["keydown", "paste", "drop", "submit"]
    return events.filter(type => (type === "submit" ? input.form : input).dispatchEvent(new Event(type, { bubbles: true, cancelable: true })))
  })
  assert.deepEqual(allowed, [])
  assert.deepEqual(await fixture.evaluate(({ sent }) => sent), [])
  await send.click()
  assert.deepEqual(await fixture.evaluate(({ sent }) => sent), [["Check the link", [], []]])
  assert.match(await (await element('[role="dialog"]')).innerText(), /Check the link/)
  assert.equal(await (await element('[data-slot="comment-thread-after"]')).innerText(), "Screenshot")

  const reply = await element("textarea")
  await reply.fill("Fixed")
  await reply.press("Enter")
  assert.deepEqual(await fixture.evaluate(({ sent }) => sent), [["Check the link", [], []], ["Fixed", [], []]])
  await (await element('[aria-label="Close"]')).click()
  assert.equal(await fixture.evaluate(({ shadow }) => shadow.querySelector("section")), null)
  assert.equal(await fixture.evaluate(({ card, shadow }) => {
    card.unmount()
    return shadow.childElementCount
  }), 0)
})
