import assert from "node:assert/strict"
import { after, test } from "node:test"
import { fileURLToPath } from "node:url"
import { chromium } from "playwright-core"
import { svelte } from "@sveltejs/vite-plugin-svelte"
import { createServer } from "vite"
import { generate } from "./generate.ts"

generate()

const root = fileURLToPath(new URL("./", import.meta.url))
const server = await createServer({
  cacheDir: `${root}node_modules/.vite-pierre`,
  configFile: false,
  logLevel: "error",
  optimizeDeps: { entries: ["fixtures/pierre-react.html", "fixtures/pierre-svelte.html"] },
  plugins: [svelte({ configFile: false })],
  resolve: { alias: [
    { find: /^@vite-hub\/ui\/diffs\/core$/, replacement: `${root}../src/diffs-core.ts` },
    { find: /^@vite-hub\/ui\/file-tree\/core$/, replacement: `${root}../src/file-tree-core.ts` },
    ...["diffs", "trees"].map(name => ({ find: new RegExp(`^@pierre/${name}$`), replacement: fileURLToPath(import.meta.resolve(`@pierre/${name}`, new URL("../package.json", import.meta.url))) })),
  ] },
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

const frame = page => page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))))
async function open(engine, shown, slot, part) {
  const page = await browser.newPage()
  const errors = []
  page.on("pageerror", error => errors.push(error.message))
  await page.goto(`${server.resolvedUrls.local[0]}fixtures/pierre-${engine}.html?case=${shown}`)
  await page.waitForFunction(([name, selector]) => document.querySelector(`[data-slot="${name}"]`)?.shadowRoot?.querySelector(selector), [slot, part], { timeout: 30_000 })
  await page.evaluate(() => new Promise(resolve => setTimeout(resolve, 500)))
  return { errors, page }
}
async function tenRenders(page) {
  const start = await page.evaluate(() => ({ ...window.counts }))
  for (let turn = 0; turn < 10; turn += 1) {
    await page.evaluate(() => window.rerender())
    await frame(page)
  }
  const end = await page.evaluate(() => ({ ...window.counts }))
  assert.ok(end.parentRenders - start.parentRenders >= 10)
  return { end, start }
}

for (const [shown, option] of [["render", "renderHeaderPrefix"], ["parse", "parseDiffOptions with headerOptions"]])
  test(`a React parent with an inline ${option} renders ten times`, async () => {
    const { errors, page } = await open("react", shown, "patch-diff", "[data-selected-line]")
    const { end, start } = await tenRenders(page)
    console.log(`inline ${option}: Pierre renders over ten parent renders: ${end.renders - start.renders}`)
    assert.equal(end.renders - start.renders, shown === "render" ? 10 : 0)
    assert.equal(end.made - end.cleaned, 1)
    assert.deepEqual(errors, [])
    await page.close()
  })

test("a Svelte parent that changes ten times keeps one Pierre diff and cleans it on unmount", async () => {
  const { errors, page } = await open("svelte", "handler", "patch-diff", "[data-selected-line]")
  const { end, start } = await tenRenders(page)
  console.log(`svelte diff: instances ${end.made - end.cleaned}; Pierre renders over ten parent changes: ${end.renders - start.renders}`)
  assert.equal(start.made - start.cleaned, 1)
  assert.equal(end.made - end.cleaned, 1)
  assert.equal(end.renders - start.renders, 0)
  await page.locator("[data-slot=\"patch-diff\"]").locator("[data-line]").first().click()
  assert.equal(await page.evaluate(() => window.counts.clicks), 10, "the latest Svelte onLineClick was not called")
  await page.evaluate(() => window.unmount())
  assert.equal(await page.evaluate(() => window.counts.made - window.counts.cleaned), 0, "unmount left a Pierre instance")
  assert.deepEqual(errors, [])
  await page.close()
})

for (const engine of ["react", "svelte"]) {
  test(`a ${engine} parent with inline tree options keeps one model through ten renders`, async () => {
    const { errors, page } = await open(engine, "tree", "file-tree", "[role=\"treeitem\"]")
    const tree = page.locator("[data-slot=\"file-tree\"]")
    const row = name => tree.locator("[role=\"treeitem\"]").filter({ hasText: name }).first()
    assert.equal(await page.evaluate(() => window.counts.treesMade - window.counts.treesCleaned), 1, "more than one tree model is alive after mount")
    await row("server").click()
    await page.waitForFunction(() => [...document.querySelector("[data-slot=\"file-tree\"]").shadowRoot.querySelectorAll("[role=\"treeitem\"]")].some(item => item.textContent.includes("server") && item.getAttribute("aria-expanded") === "true"))
    const { end, start } = await tenRenders(page)
    const expanded = await page.evaluate(() => [...document.querySelector("[data-slot=\"file-tree\"]").shadowRoot.querySelectorAll("[role=\"treeitem\"][aria-expanded=\"true\"]")].map(item => item.textContent.trim()))
    console.log(`${engine} tree: models made over ten parent renders: ${end.treesMade - start.treesMade}; alive: ${end.treesMade - end.treesCleaned}; expanded folders: ${expanded.join(", ")}`)
    assert.equal(end.treesMade - start.treesMade, 0, "inline options made a new tree model")
    assert.equal(expanded.length, 2, "the folder the viewer opened closed again")
    await row("README").click()
    assert.equal(await page.evaluate(() => window.counts.selected), 10, "the latest onSelectionChange was not called")
    await row("README").click({ button: "right" })
    assert.equal(await page.evaluate(() => window.counts.opened), 10, "the latest nested onOpen was not called")
    await page.keyboard.press("Escape")
    await tree.locator("[data-file-tree-search-input]").fill("chat")
    await tenRenders(page)
    assert.equal(await tree.locator("[data-file-tree-search-input]").inputValue(), "chat")
    await page.evaluate(() => window.unmount())
    assert.equal(await page.evaluate(() => window.counts.treesMade - window.counts.treesCleaned), 0, "unmount left a tree model")
    assert.deepEqual(errors, [])
    await page.close()
  })

  test(`a ${engine} tree sorts again and draws the new decoration when those functions change`, async () => {
    const { errors, page } = await open(engine, "tree", "file-tree", "[role=\"treeitem\"]")
    const tree = page.locator("[data-slot=\"file-tree\"]")
    const rows = () => page.evaluate(() => [...document.querySelector("[data-slot=\"file-tree\"]").shadowRoot.querySelectorAll("[role=\"treeitem\"]")].map(item => `${item.textContent.trim()}${item.getAttribute("aria-expanded") === "true" ? " (open)" : ""}`))
    await tree.locator("[role=\"treeitem\"]").filter({ hasText: "server" }).first().click()
    await page.waitForFunction(() => document.querySelector("[data-slot=\"file-tree\"]").shadowRoot.querySelectorAll("[role=\"treeitem\"][aria-expanded=\"true\"]").length === 2)
    const before = await rows()
    const made = await page.evaluate(() => window.counts.treesMade)
    await page.evaluate(() => window.swapSort())
    await frame(page)
    await frame(page)
    const sorted = await rows()
    console.log(`${engine} tree rows before the new sort: ${before.join(" | ")}; after: ${sorted.join(" | ")}`)
    assert.notDeepEqual(sorted, before, "the new sort did not change the order shown")
    assert.equal(sorted.filter(row => row.endsWith("(open)")).length, 2, "the open folders closed")
    assert.equal(await page.evaluate(() => window.counts.treesMade), made, "the new sort made a new tree model")
    await page.evaluate(() => window.swapDecoration())
    await frame(page)
    await frame(page)
    const decorated = await rows()
    console.log(`${engine} tree rows after the new decoration: ${decorated.join(" | ")}`)
    assert.ok(decorated.every(row => row.includes("new") && !row.includes("old")), "the new renderRowDecoration was not drawn")
    assert.equal(decorated[0].replaceAll("new", "old"), sorted[0], "the new decoration lost the order")
    await page.evaluate(() => window.unmount())
    assert.equal(await page.evaluate(() => window.counts.treesMade - window.counts.treesCleaned), 0, "unmount left a tree model")
    assert.deepEqual(errors, [])
    await page.close()
  })
}
