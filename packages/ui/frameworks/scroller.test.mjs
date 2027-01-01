import assert from "node:assert/strict"
import { createRequire } from "node:module"
import { after, test } from "node:test"
import { fileURLToPath } from "node:url"
import { svelte } from "@sveltejs/vite-plugin-svelte"
import vue from "@vitejs/plugin-vue"
import { chromium } from "playwright-core"
import { createServer } from "vite"
import { generate } from "./generate.ts"

generate()

const root = fileURLToPath(new URL("./", import.meta.url))
const engines = { "comments/core": "comments-core", diffs: "diffs", "file-tree": "file-tree", highlight: "highlight", "diffs/core": "diffs-core", "editor/core": "editor-core", "file-tree/core": "file-tree-core", "highlight/core": "highlight-core", "markdown": "markdown", "markdown/core": "markdown-core", "markdown/string-core": "markdown-string-core", "message-parts": "message-parts", "motion": "motion", "motion/core": "motion-core" }
const vueCompiler = await import(createRequire(new URL("../package.json", import.meta.url)).resolve("vue/compiler-sfc"))
const server = await createServer({
  cacheDir: `${root}node_modules/.vite-scroller`,
  configFile: false,
  logLevel: "error",
  optimizeDeps: { entries: ["fixtures/scroller-vue.html", "fixtures/scroller-react.html", "fixtures/scroller-svelte.html"] },
  oxc: { jsx: { importSource: "react", runtime: "automatic" } },
  plugins: [vue({ compiler: vueCompiler }), svelte({ configFile: false })],
  resolve: { alias: Object.entries(engines).map(([name, file]) => ({ find: new RegExp(`^@vite-hub/ui/${name}$`), replacement: `${root}../src/${file}.ts` })), dedupe: ["@ui-sdk/core"] },
  root,
  server: { fs: { strict: false }, host: "127.0.0.1", port: 0 },
})
await server.listen()
const browser = await chromium.launch()
after(async () => {
  await browser.close()
  await server.close()
})

const viewport = '[data-slot="message-scroller-viewport"]'
const button = '[data-slot="message-scroller-button"]'
const frame = page => page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => setTimeout(resolve, 30)))))
const gap = page => page.locator(viewport).evaluate(node => node.scrollHeight - node.clientHeight - node.scrollTop)
const top = page => page.locator(viewport).evaluate(node => node.scrollTop)
const atEnd = page => page.locator(viewport).evaluate(node => node.hasAttribute("data-at-end"))
const growth = "More of the answer arrives while the reader looks at it. ".repeat(6)

async function settled(page) {
  await page.evaluate(() => { delete window.heightState })
  await page.waitForFunction(() => {
    const node = document.querySelector('[data-slot="message-scroller-viewport"]')
    const now = performance.now()
    const state = window.heightState ?? (window.heightState = { at: now, height: -1 })
    if (state.height !== node.scrollHeight) Object.assign(state, { at: now, height: node.scrollHeight })
    return now - state.at > 400
  }, undefined, { polling: 50 })
}

async function open(page, url) {
  const errors = []
  page.on("pageerror", error => errors.push(error.message))
  await page.goto(`${server.resolvedUrls.local[0]}fixtures/${url}`)
  await page.waitForFunction(() => document.querySelectorAll('[data-slot="chat-message"]').length === 12, undefined, { timeout: 60_000 })
  await settled(page)
  await page.locator(viewport).waitFor()
  await page.waitForFunction(selector => document.querySelector(selector).hasAttribute("data-at-end"), viewport)
  const box = await page.locator(viewport).boundingBox()
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2)
  return errors
}

async function openTallFixture(page, url) {
  const errors = await open(page, url)
  await page.addStyleTag({ content: '[data-message-id="tall"] { min-height: 40rem }' })
  return errors
}

async function assertTallMessage(page) {
  const { height, viewportHeight } = await page.locator(viewport).evaluate(node => ({
    height: node.querySelector('[data-message-id="tall"]').getBoundingClientRect().height,
    viewportHeight: node.clientHeight,
  }))
  assert.ok(height > viewportHeight, `expected a tall message, got ${height}px in a ${viewportHeight}px viewport`)
}

async function wheelUp(page, amount = 200) {
  const before = await top(page)
  await page.mouse.wheel(0, -amount)
  await page.waitForFunction(start => document.querySelector('[data-slot="message-scroller-viewport"]').scrollTop < start, before)
  await page.evaluate(() => new Promise((resolve) => {
    const node = document.querySelector('[data-slot="message-scroller-viewport"]')
    let last = -1
    let still = 0
    const tick = () => {
      still = node.scrollTop === last ? still + 1 : 0
      last = node.scrollTop
      if (still >= 5) resolve()
      else requestAnimationFrame(tick)
    }
    tick()
  }))
}

const cases = [
  ["vue", "scroller-vue.html"],
  ["react", "scroller-react.html"],
  ["react without StrictMode", "scroller-react.html?strict=0"],
  ["svelte", "scroller-svelte.html"],
]

for (const [name, url] of cases) {
  test(`${name}: text that grows at the end is followed, and not after a wheel up`, async () => {
    const page = await browser.newPage({ reducedMotion: "reduce", viewport: { height: 700, width: 900 } })
    const errors = await open(page, url)
    assert.ok(await page.locator(viewport).evaluate(node => node.scrollHeight > node.clientHeight + 100), "the transcript does not overflow")
    await page.evaluate(() => window.scroller.setStatus("streaming"))
    const start = await page.locator(viewport).evaluate(node => node.scrollHeight)
    for (let turn = 0; turn < 8; turn += 1) {
      await page.evaluate(text => window.scroller.grow("m11", text), growth)
      await frame(page)
      assert.ok(await gap(page) <= 8, `turn ${turn}: the viewport stayed ${await gap(page)}px above the end`)
      assert.equal(await atEnd(page), true)
    }
    assert.ok(await page.locator(viewport).evaluate((node, before) => node.scrollHeight > before + 200, start), "the text did not grow")
    await wheelUp(page)
    assert.equal(await atEnd(page), false)
    const held = await top(page)
    const height = await page.locator(viewport).evaluate(node => node.scrollHeight)
    for (let turn = 0; turn < 4; turn += 1) {
      await page.evaluate(text => window.scroller.grow("m11", text), growth)
      await frame(page)
    }
    assert.ok(await page.locator(viewport).evaluate((node, before) => node.scrollHeight > before + 100, height), "the text did not grow after the wheel")
    assert.equal(await top(page), held, "the viewport followed the text after a wheel up")
    assert.equal(await atEnd(page), false)
    assert.equal(await page.locator(button).isVisible(), true)
    assert.deepEqual(errors, [])
    await page.close()
  })

  test(`${name}: a touch drag up in small steps near the end holds the reader's place`, async () => {
    const context = await browser.newContext({ hasTouch: true, reducedMotion: "reduce", viewport: { height: 700, width: 900 } })
    const page = await context.newPage()
    const errors = await open(page, url)
    const touch = await context.newCDPSession(page)
    const box = await page.locator(viewport).boundingBox()
    const x = box.x + box.width / 2
    const y = box.y + box.height / 2
    const end = await top(page)
    await touch.send("Input.dispatchTouchEvent", { touchPoints: [{ x, y }], type: "touchStart" })
    for (let step = 1; step <= 6; step += 1) {
      await touch.send("Input.dispatchTouchEvent", { touchPoints: [{ x, y: y + step * 5 }], type: "touchMove" })
      await frame(page)
    }
    await touch.send("Input.dispatchTouchEvent", { touchPoints: [], type: "touchEnd" })
    await frame(page)
    const held = await top(page)
    assert.ok(held < end, "the touch drag did not scroll the transcript")
    await page.evaluate(text => window.scroller.grow("m11", text), growth)
    await frame(page)
    assert.equal(await top(page), held, "the viewport went back to the end after a touch drag up")
    await page.locator(viewport).evaluate(node => { node.scrollTop = node.scrollHeight })
    await frame(page)
    const beforeShrink = await top(page)
    await page.locator('[data-slot="chat-message"]').first().evaluate(node => { node.style.display = "none" })
    await frame(page)
    assert.ok(await top(page) < beforeShrink, "the transcript did not shrink")
    await page.evaluate(text => window.scroller.grow("m11", text), growth)
    await frame(page)
    assert.ok(await gap(page) <= 8, "the viewport stopped following after the transcript shrank")
    assert.deepEqual(errors, [])
    await context.close()
  })

  test(`${name}: older messages added on top keep the reader's place`, async () => {
    const page = await browser.newPage({ reducedMotion: "reduce", viewport: { height: 700, width: 900 } })
    const errors = await open(page, url)
    await wheelUp(page, 300)
    await wheelUp(page, 300)
    const place = () => page.locator(viewport).evaluate((node) => {
      const rect = node.getBoundingClientRect()
      const item = [...node.querySelectorAll('[data-slot="message-scroller-item"]')].find(element => element.getBoundingClientRect().top >= rect.top)
      return { id: item.dataset.messageId, offset: item.getBoundingClientRect().top - rect.top }
    })
    for (let turn = 0; turn < 3; turn += 1) {
      const before = await place()
      const grown = await page.evaluate(async () => {
        const node = document.querySelector('[data-slot="message-scroller-viewport"]')
        const start = { height: node.scrollHeight, top: node.scrollTop }
        window.scroller.prepend(5)
        const painted = () => new Promise(resolve => requestAnimationFrame(() => {
          const channel = new MessageChannel()
          channel.port1.onmessage = resolve
          channel.port2.postMessage(null)
        }))
        for (let index = 0; index < 30 && node.scrollHeight === start.height; index += 1) await painted()
        return { height: node.scrollHeight - start.height, top: node.scrollTop - start.top }
      })
      assert.ok(grown.height > 400, `turn ${turn}: the older messages did not render`)
      assert.ok(Math.abs(grown.top - grown.height) <= 1, `turn ${turn}: the content grew by ${grown.height}px above the reader and scrollTop moved by ${grown.top}px`)
      await settled(page)
      const reader = page.locator(`[data-message-id="${before.id}"]`)
      const offset = () => reader.evaluate(item => item.getBoundingClientRect().top - item.closest('[data-slot="message-scroller-viewport"]').getBoundingClientRect().top)
      assert.ok(Math.abs(await offset() - before.offset) <= 1)
      if (turn === 1) await wheelUp(page, 150)
      const heldOffset = await offset()
      const height = await page.locator(viewport).evaluate(node => node.scrollHeight)
      await page.evaluate(({ text, turn }) => {
        const id = turn === 0 ? "m1" : document.querySelector('[data-slot="message-scroller-item"]').dataset.messageId
        window.scroller.grow(id, text)
      }, { text: growth, turn })
      await page.waitForFunction(start => document.querySelector('[data-slot="message-scroller-viewport"]').scrollHeight > start, height)
      await settled(page)
      assert.ok(Math.abs(await offset() - heldOffset) <= 1, "late growth above the reader shifted the visible message")
    }
    assert.deepEqual(errors, [])
    await page.close()
  })

  test(`${name}: a tall new message is anchored without a frame at the end`, async () => {
    const page = await browser.newPage({ reducedMotion: "reduce", viewport: { height: 700, width: 900 } })
    const errors = await openTallFixture(page, url)
    const painted = await page.evaluate(async () => {
      const node = document.querySelector('[data-slot="message-scroller-viewport"]')
      const seen = []
      let running = true
      const tick = () => {
        seen.push(node.scrollTop)
        if (running) requestAnimationFrame(tick)
      }
      tick()
      window.scroller.send("tall", "A long question")
      await new Promise(resolve => setTimeout(resolve, 600))
      running = false
      const item = node.querySelector('[data-message-id="tall"]')
      return { offset: Math.round(item.getBoundingClientRect().top - node.getBoundingClientRect().top), seen }
    })
    await assertTallMessage(page)
    const moves = painted.seen.filter((value, index) => value !== painted.seen[index - 1])
    console.log(`${name}: scrollTop per frame after a tall message: ${moves.join(" -> ")}; message offset at the end: ${painted.offset}px`)
    assert.ok(painted.offset <= 64 + 1 && painted.offset >= 0, `the message sits ${painted.offset}px below the top`)
    assert.equal(moves.length, 2, `scrollTop went through ${moves.join(", ")}`)
    assert.deepEqual(errors, [])
    await page.close()
  })

  test(`${name}: a short new message at the end stays where it was put while text grows below it`, async () => {
    const page = await browser.newPage({ reducedMotion: "reduce", viewport: { height: 700, width: 900 } })
    const errors = await open(page, url)
    await page.evaluate(() => window.scroller.send("short", "A short question"))
    await page.locator('[data-message-id="short"]').waitFor({ state: "attached" })
    await settled(page)
    const held = await top(page)
    const height = await page.locator(viewport).evaluate(node => node.scrollHeight)
    for (let turn = 0; turn < 4; turn += 1) {
      await page.evaluate(text => window.scroller.grow("short", text), growth)
      await frame(page)
    }
    assert.ok(await page.locator(viewport).evaluate((node, before) => node.scrollHeight > before + 100, height), "the text did not grow")
    assert.equal(await top(page), held, "the viewport followed the text below an anchored message")
    assert.deepEqual(errors, [])
    await page.close()
  })

  test(`${name}: a new message stays where it was put while older messages above it render late`, async () => {
    const page = await browser.newPage({ reducedMotion: "reduce", viewport: { height: 700, width: 900 } })
    const errors = await openTallFixture(page, url)
    const painted = await page.evaluate(async () => {
      const node = document.querySelector('[data-slot="message-scroller-viewport"]')
      const samples = []
      const start = node.scrollHeight
      let running = true
      const afterPaint = () => new Promise(resolve => requestAnimationFrame(() => {
        const channel = new MessageChannel()
        channel.port1.onmessage = resolve
        channel.port2.postMessage(null)
      }))
      const run = (async () => {
        while (running) {
          await afterPaint()
          const item = node.querySelector('[data-message-id="tall"]')
          if (item) samples.push({ height: node.scrollHeight, offset: item.getBoundingClientRect().top - node.getBoundingClientRect().top })
        }
      })()
      window.scroller.prepend(5)
      window.scroller.send("tall", "A long question")
      await new Promise(resolve => setTimeout(resolve, 600))
      running = false
      await run
      return { samples, start }
    })
    await assertTallMessage(page)
    const offsets = painted.samples.map(sample => Math.round(sample.offset * 10) / 10)
    console.log(`${name}: message offset per painted frame with older messages rendering late: ${offsets.filter((value, index) => value !== offsets[index - 1]).join(" -> ")}`)
    assert.ok(painted.samples.length > 3, "the message was never painted")
    assert.ok(painted.samples.at(-1).height > painted.start + 1000, "the older messages did not render")
    assert.ok(offsets.every(value => value >= 0 && value <= 65), `the message was painted at ${offsets.join(", ")}px`)
    assert.ok(Math.max(...offsets) - Math.min(...offsets) <= 1, `the message moved: ${offsets.join(", ")}px`)
    assert.deepEqual(errors, [])
    await page.close()
  })
}

for (const [name, url] of cases.filter(([name]) => name !== "vue")) {
  test(`${name}: refreshes the end state when only the threshold changes`, async () => {
    const page = await browser.newPage()
    const errors = await open(page, url)
    await wheelUp(page)
    assert.equal(await atEnd(page), false)
    await page.evaluate(() => window.scroller.setEdgeThreshold(10000))
    await frame(page)
    assert.equal(await atEnd(page), true)
    assert.deepEqual(errors, [])
    await page.close()
  })
}
