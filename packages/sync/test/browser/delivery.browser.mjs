import assert from "node:assert/strict"
import { test } from "node:test"
import { fileURLToPath } from "node:url"
import { chromium } from "playwright-core"
import { build } from "vite"

test("a second tab delivers a committed draft and never sends unsubmitted edits", async (t) => {
  const bundle = await build({
    configFile: false, logLevel: "silent",
    define: { "process.env.NODE_ENV": JSON.stringify("production") },
    build: { write: false, lib: { entry: fileURLToPath(new URL("../../src/vue.ts", import.meta.url)), formats: ["iife"], name: "sync" } },
  })
  const [output] = Array.isArray(bundle) ? bundle : [bundle]
  const browser = await chromium.launch()
  t.after(() => browser.close())
  const context = await browser.newContext()
  await context.route("https://example.test/**", route => route.fulfill({ contentType: "text/html", body: "<main></main>" }))
  async function tab() {
    const page = await context.newPage()
    await page.goto("https://example.test/")
    await page.addScriptTag({ content: output.output[0].code })
    await page.evaluate(() => {
      window.sent = []
      const account = () => "one"
      window.sender = window.sync.useDelivery({ name: "notes", account, send: async entry => {
        window.sent.push(entry)
        return { sent: true }
      } })
      window.editor = window.sync.useDraft(account, () => "thread")
    })
    await page.waitForFunction(() => window.editor.ready.value)
    return page
  }
  const writer = await tab()
  const other = await tab()
  await context.setOffline(true)
  const id = await writer.evaluate(async () => {
    const { sender, editor } = window
    editor.text.value = "send this"
    const draft = await editor.snapshot()
    const id = await sender.enqueue("thread", { text: draft.text }, draft)
    editor.clear(draft)
    editor.text.value = "still editing"
    await editor.snapshot()
    return id
  })
  await writer.close()
  await context.setOffline(false)
  await other.waitForFunction(() => window.sent.length && !window.sender.entries.value.length)
  assert.deepEqual(await other.evaluate(() => window.sent.map(row => [row.id, row.input.text])), [[id, "send this"]])
  assert.equal(await other.evaluate(async () => {
    window.editor.text.value = "stale tab"
    return window.editor.snapshot().then(() => false, () => Boolean(window.editor.error.value))
  }), true)
  const reopened = await tab()
  assert.equal(await reopened.evaluate(() => window.editor.text.value), "still editing")
  assert.equal(await reopened.evaluate(async () => {
    const cache = window.sync.createLocalCache({ name: "test", account: "one", maxBytes: 64, maxEntries: 1, maxAge: 10000 })
    await cache.put("a", "first")
    await cache.put("b", "second")
    return !await cache.get("a") && (await cache.get("b")).value
  }), "second")
  await other.close()
  const retry = await reopened.evaluate(async () => {
    const attempts = []
    const sender = window.sync.useDelivery({
      name: "retry", account: () => "one",
      async send(entry) {
        attempts.push(entry.id)
        if (entry.attempts === 1) throw new TypeError("response lost")
        return { sent: true }
      },
    })
    window.attempts = attempts
    return sender.enqueue("thread", { text: "once" })
  })
  await reopened.waitForFunction(() => window.attempts.length === 2)
  assert.deepEqual(await reopened.evaluate(() => window.attempts), [retry, retry])
})
