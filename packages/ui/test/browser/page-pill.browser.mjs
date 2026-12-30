import assert from "node:assert/strict"
import { test } from "node:test"
import { fileURLToPath } from "node:url"
import { PagePill } from "@vite-hub/ui"
import { chromium } from "playwright-core"
import { h } from "vue"
import { renderToString } from "vue/server-renderer"

test("the history tab stays compact and matches the bar on light and dark pages", async t => {
  const browser = await chromium.launch()
  t.after(() => browser.close())
  const html = await renderToString(h(PagePill, { label: "Editor" }, {
    default: () => h("button", { "aria-pressed": true }, "Design"),
    tab: () => ["Undo", "Redo", "Reset"].map(name => h("button", { "aria-label": name }, h("svg"))),
  }))
  for (const hasTouch of [false, true]) {
    const page = await browser.newPage({ hasTouch })
    await page.setContent(`<!doctype html><style>html { color-scheme: light dark }</style>${html}`)
    await page.addStyleTag({ path: fileURLToPath(import.meta.resolve("@vite-hub/ui/styles/core.css")) })
    const bar = page.getByRole("group", { name: "Editor" })
    const tab = page.locator('[data-slot="page-pill-tab"]')
    const undo = page.getByRole("button", { name: "Undo" })
    for (const colorScheme of ["light", "dark"]) {
      await page.emulateMedia({ colorScheme })
      for (const surface of [bar, tab]) {
        assert.equal(await surface.evaluate(el => getComputedStyle(el).backgroundColor), "rgba(17, 17, 17, 0.92)")
      }
      const main = await bar.boundingBox()
      const history = await tab.boundingBox()
      assert.equal(history.y + history.height, main.y)
      assert.ok(Math.abs(history.x + history.width / 2 - (main.x + main.width / 2)) < 0.1)
      assert.equal(history.width, hasTouch ? 136 : 76)
      const design = await bar.getByRole("button", { name: "Design" }).boundingBox()
      const targets = await tab.getByRole("button").evaluateAll(buttons => buttons.map(button => button.getBoundingClientRect()))
      for (const target of targets) {
        assert.equal(target.width, hasTouch ? 44 : 24)
        assert.equal(target.height, hasTouch ? 44 : 20)
        assert.ok(design.y - (target.y + target.height / 2) >= 12)
      }
      assert.equal((await undo.locator("svg").boundingBox()).width, 12)
    }
  }
})
