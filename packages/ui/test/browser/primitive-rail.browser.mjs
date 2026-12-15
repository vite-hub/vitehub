import assert from "node:assert/strict"
import { test } from "node:test"
import { fileURLToPath } from "node:url"
import { chromium } from "playwright-core"
import { build } from "vite"
import { h } from "vue"
import { renderToString } from "vue/server-renderer"
import { PrimitiveRail, PrimitiveRailItem, PrimitiveRailLayout } from "@vite-hub/ui/primitive-rail"

test("the standalone rail covers the list and keeps both panes usable in a narrow container", async t => {
  const browser = await chromium.launch()
  t.after(() => browser.close())
  const page = await browser.newPage()
  const html = await renderToString(h(PrimitiveRailLayout, null, {
    rail: () => h(PrimitiveRail, { label: "Sections", "data-expanded": "" }, () =>
      h(PrimitiveRailItem, { current: true, label: "Files" })),
    sidebar: () => h("nav", { style: "height: 1200px" }, "Files"),
    default: () => h("main", { style: "height: 1400px" }, "Editor"),
  }))
  await page.setContent(`<!doctype html><div style="width: 320px; height: 600px">${html}</div>`)
  await page.addStyleTag({ path: fileURLToPath(import.meta.resolve("@vite-hub/ui/styles/primitive-rail.css")) })
  const surface = page.locator(".vh-primitive-rail__surface")
  const current = page.getByRole("button", { name: "Files" })
  const background = element => getComputedStyle(element).backgroundColor
  for (const element of [surface, current]) assert.notEqual(await element.evaluate(background), "rgba(0, 0, 0, 0)")
  assert.notEqual(await surface.evaluate(background), await current.evaluate(background))
  await page.locator("body").evaluate(body => body.style.setProperty("--vh-ui-bg-muted", "rebeccapurple"))
  assert.equal(await surface.evaluate(background), "rgb(102, 51, 153)")

  const list = page.locator(".vh-rail-layout__sidebar")
  const editor = page.locator(".vh-rail-layout__content")
  const narrow = await editor.boundingBox()
  assert.equal(narrow.width, 264)
  assert.ok(narrow.height >= 400)
  assert.ok((await list.boundingBox()).height > 0)
  assert.ok(await list.evaluate(el => (el.scrollTop = 100, el.scrollTop > 0)))
  assert.equal(await editor.evaluate(el => el.scrollTop), 0)

  await page.locator("body > div").evaluate(el => {
    el.style.width = "960px"
    el.style.setProperty("--vh-rail-sidebar-width", "300px")
  })
  assert.equal((await list.boundingBox()).width, 300)
  assert.equal((await editor.boundingBox()).width, 604)
  assert.equal((await editor.boundingBox()).height, 600)
})

test("the drawer keeps focus inside and closes on navigation, Escape, outside taps and resize", async t => {
  const [bundle] = await build({
    configFile: false,
    define: { "process.env.NODE_ENV": '"production"' },
    build: {
      write: false,
      lib: { entry: fileURLToPath(new URL("./primitive-rail.mjs", import.meta.url)), formats: ["iife"], name: "rail" },
    },
  })
  const browser = await chromium.launch()
  t.after(() => browser.close())
  const page = await browser.newPage({ viewport: { width: 390, height: 640 }, hasTouch: true, reducedMotion: "reduce" })
  page.setDefaultTimeout(5000)
  await page.setContent('<!doctype html><div id="app"></div>')
  await page.addStyleTag({ path: fileURLToPath(import.meta.resolve("@vite-hub/ui/styles/primitive-rail.css")) })
  await page.addScriptTag({ content: bundle.output[0].code })

  const dialog = page.getByRole("dialog", { name: "Sections" })
  const menu = page.getByRole("button", { name: "Menu" })
  const files = page.getByRole("button", { name: "Files" })
  const closed = () => dialog.waitFor({ state: "hidden" })
  assert.equal(await files.count(), 0)
  await menu.press("Enter")
  await dialog.waitFor()
  await page.waitForFunction(() => document.activeElement?.closest('[role="dialog"], dialog'))
  assert.equal(await files.locator(".vh-primitive-rail__label").evaluate(el => getComputedStyle(el).opacity), "1")
  for (let i = 0; i < 4; i++) {
    await page.keyboard.press("Tab")
    assert.ok(await dialog.evaluate(el => el.contains(document.activeElement)))
  }
  await page.keyboard.press("Escape")
  await closed()
  await page.waitForFunction(() => document.activeElement?.textContent === "Menu")

  await menu.tap()
  await page.getByRole("button", { name: "Settings" }).tap()
  assert.ok(await dialog.isVisible())
  await files.tap()
  await closed()
  await menu.tap()
  await dialog.waitFor()
  await page.touchscreen.tap(370, 200)
  await closed()
  await menu.tap()
  await page.getByRole("button", { name: "Close" }).tap()
  await closed()
  await menu.tap()
  await dialog.waitFor()
  await page.setViewportSize({ width: 940, height: 640 })
  await closed()
  await files.waitFor()
  assert.equal(await page.getByRole("navigation").count(), 1)
  await page.setViewportSize({ width: 390, height: 640 })
  await menu.waitFor()
  assert.equal(await files.count(), 0)
})
