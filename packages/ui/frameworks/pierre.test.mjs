import assert from "node:assert/strict"
import { after, test } from "node:test"
import { fileURLToPath } from "node:url"
import { chromium } from "playwright-core"
import { createServer } from "vite"
import { generate } from "./generate.ts"

generate()

const root = fileURLToPath(new URL("./", import.meta.url))
const server = await createServer({
  cacheDir: `${root}node_modules/.vite-pierre`,
  configFile: false,
  logLevel: "error",
  optimizeDeps: { entries: ["fixtures/pierre-react.html"] },
  resolve: { alias: [{ find: /^@vite-hub\/ui\/diffs\/core$/, replacement: `${root}../src/diffs-core.ts` }, { find: /^@pierre\/diffs$/, replacement: fileURLToPath(import.meta.resolve("@pierre/diffs", new URL("../package.json", import.meta.url))) }] },
  root,
  server: { fs: { strict: false }, host: "127.0.0.1", port: 0 },
})
await server.listen()
const browser = await chromium.launch()
after(async () => {
  await browser.close()
  await server.close()
})

test("a React parent that renders ten times does not render a 2,000-line diff again", async () => {
  const page = await browser.newPage()
  const errors = []
  page.on("pageerror", error => errors.push(error.message))
  await page.goto(`${server.resolvedUrls.local[0]}fixtures/pierre-react.html`)
  const inside = selector => page.waitForFunction(part => document.querySelector("[data-slot=\"patch-diff\"]")?.shadowRoot?.querySelector(part), selector, { timeout: 30_000 })
  await inside("[data-selected-line]")
  await page.evaluate(() => new Promise(resolve => setTimeout(resolve, 500)))
  const lines = await page.evaluate(() => document.querySelector("[data-slot=\"patch-diff\"]").shadowRoot.querySelectorAll("[data-line]").length)
  const start = await page.evaluate(() => {
    const host = document.querySelector("[data-slot=\"patch-diff\"]")
    window.mutations = 0
    new MutationObserver(list => (window.mutations += list.length)).observe(host.shadowRoot, { attributes: true, characterData: true, childList: true, subtree: true })
    document.querySelector("#scroller").scrollTop = 300
    return { ...window.counts }
  })
  assert.equal(start.made - start.cleaned, 1, "StrictMode left more than one Pierre instance")
  for (let turn = 0; turn < 10; turn += 1) {
    await page.evaluate(() => window.rerender())
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))))
  }
  const end = await page.evaluate(() => ({ ...window.counts, mutations: window.mutations, scrollTop: document.querySelector("#scroller").scrollTop, selected: document.querySelector("[data-slot=\"patch-diff\"]").shadowRoot.querySelectorAll("[data-selected-line]").length }))
  console.log(`lines in the diff: ${lines}; parent renders: ${end.parentRenders - start.parentRenders}; Pierre renders: ${end.renders - start.renders}; DOM changes inside the diff: ${end.mutations}; scrollTop: ${end.scrollTop}; selected lines: ${end.selected}`)
  assert.ok(end.parentRenders - start.parentRenders >= 10)
  assert.equal(end.renders - start.renders, 0)
  assert.equal(end.mutations, 0)
  assert.equal(end.scrollTop, 300)
  assert.ok(end.selected > 0)
  await page.locator("[data-slot=\"patch-diff\"]").locator("[data-line]").first().click()
  assert.equal(await page.evaluate(() => window.counts.clicks), 1, "the latest onLineClick was not called")
  await page.evaluate(() => window.rename())
  await page.waitForFunction(before => window.counts.renders > before, end.renders)
  await page.evaluate(() => window.unmount())
  const left = await page.evaluate(() => window.counts.made - window.counts.cleaned)
  assert.equal(left, 0, "unmount left a Pierre instance")
  assert.deepEqual(errors, [])
})
