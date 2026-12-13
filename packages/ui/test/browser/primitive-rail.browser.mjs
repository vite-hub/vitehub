import assert from "node:assert/strict"
import { test } from "node:test"
import { fileURLToPath } from "node:url"
import { chromium } from "playwright-core"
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
