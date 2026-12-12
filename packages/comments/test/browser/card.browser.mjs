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
    const actions = []
    let rejectSend
    let threadView
    const close = () => card.show(null)
    card.show({
      kind: "composer", anchor, context: { pin: true }, onCancel: close,
      async onSubmit(body, mentions, files) {
        sent.push([body, mentions, files.map(file => file.name)])
        if (sent.length === 1) await new Promise((_, reject) => { rejectSend = reject })
        const createdAt = Date.now()
        threadView = {
          kind: "thread", anchor, user,
          thread: {
            id: "t1", scope: "site", n: 1, subject: { kind: "page", id: "/" }, anchor: { kind: "page" },
            author: user, status: "open", createdAt, updatedAt: createdAt,
            messages: [{ id: "m1", threadId: "t1", author: user, body, mentions, attachments: [], createdAt }],
          },
          can: action => action === "reply",
          onReply: (...args) => sent.push(args),
          onCopyLink: () => { actions.push("copy") },
          onDeleteThread: () => { actions.push("delete") },
          menu: [{ label: "Custom action", onSelect: () => { actions.push("custom") } }],
          onClose: close,
          slots: { after: host => host.append("Screenshot") },
        }
        card.show(threadView)
      },
    })
    return {
      shadow, card, sent, actions,
      fail: () => rejectSend(new Error("Try sending again")),
      allowDelete: () => card.show({
        ...threadView,
        can: (action, { message }) => action === "reply" || (action === "delete" && message?.id === "m1"),
      }),
    }
  }, code)
  const element = selector => fixture.evaluateHandle(({ shadow }, selector) => shadow.querySelector(selector), selector)
  async function chooseFile(files) {
    const attach = await element('[data-slot="prompt-input-attach"]')
    const [chooser] = await Promise.all([page.waitForEvent("filechooser", { timeout: 5000 }), attach.click()])
    await chooser.setFiles(files)
  }
  const field = await element("textarea")
  assert.equal(await field.getAttribute("placeholder"), "Comment, ↵ to send")
  const shell = await element('[data-slot="comment-card"]')
  assert.equal(await shell.evaluate(node => getComputedStyle(node).borderTopLeftRadius), "6px")
  assert.equal((await shell.boundingBox()).y, 56)
  await chooseFile({ name: "note.txt", mimeType: "text/plain", buffer: Buffer.from("note") })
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
  await field.press("Enter")
  await field.press("Enter")
  const submitted = ["Check the link", [], ["note.txt"]]
  assert.deepEqual(await fixture.evaluate(({ sent }) => sent), [submitted])
  assert.equal(await send.isDisabled(), true)
  await fixture.evaluate(({ fail }) => fail())
  assert.equal(await (await element('[role="alert"]')).innerText(), "Try sending again")
  assert.equal(await field.inputValue(), "Check the link")
  await send.click()
  assert.deepEqual(await fixture.evaluate(({ sent }) => sent), [submitted, submitted])
  assert.match(await (await element('[role="dialog"]')).innerText(), /Check the link/)
  assert.equal(await (await element('[data-slot="comment-thread-after"]')).innerText(), "Screenshot")

  const summary = await element("summary")
  const action = label => fixture.evaluateHandle(({ shadow }, label) =>
    [...shadow.querySelectorAll("details button")].find(button => button.textContent.trim() === label) ?? null, label)
  await summary.click()
  assert.equal(await (await action("Delete thread")).jsonValue(), null)
  const copy = await action("Copy link")
  await copy.evaluate(button => button.click())
  assert.deepEqual(await fixture.evaluate(({ actions }) => actions), [])
  await copy.click()
  await summary.click()
  await (await action("Custom action")).click()
  await fixture.evaluate(({ allowDelete }) => allowDelete())
  await summary.click()
  await (await action("Delete thread")).click()
  assert.deepEqual(await fixture.evaluate(({ actions }) => actions), ["copy", "custom", "delete"])

  await chooseFile([])
  const reply = await element("textarea")
  await reply.fill("Fixed")
  await reply.press("Enter")
  assert.deepEqual(await fixture.evaluate(({ sent }) => sent), [submitted, submitted, ["Fixed", [], []]])
  await (await element('[aria-label="Close"]')).click()
  assert.equal(await fixture.evaluate(({ shadow }) => shadow.querySelector("section")), null)
  assert.equal(await fixture.evaluate(({ card, shadow }) => {
    card.unmount()
    return shadow.childElementCount
  }), 0)
})
