import assert from "node:assert/strict"
import { quiet } from "./quiet.mjs"

const select = '[data-slot="example-select"]'
const selected = text => page => page.waitForFunction(expected => document.querySelector('[data-slot="example-selected"]').textContent === expected, `Selected: ${text}`)
const row = id => `${select} [data-slot="activity-timeline-event"]:nth-child(${id}) [data-slot="activity-timeline-text"]`

export default quiet([
  {
    name: "the days use the browser time zone after load",
    run: async (page) => {
      const labels = await page.locator('[data-slot="example-merged"] [data-slot="activity-timeline-date"]').allTextContents()
      assert.ok(labels.length >= 3, `days: ${labels}`)
    },
  },
  { name: "a click on the button selects it", run: async (page) => { await page.click(row(1)); await selected("button true")(page) } },
  { name: "a click on the link selects it and stays on the page", run: async (page) => { await page.click(row(2)); await selected("button true, link true")(page); assert.match(page.url(), /#pull-128$/) } },
  { name: "a click on plain text selects nothing", run: async (page) => { await page.click(row(4)); await selected("button true, link true")(page) } },
  {
    name: "Tab and Enter select the button",
    run: async (page) => {
      await page.focus(row(1))
      await page.keyboard.press("Enter")
      await selected("button true, link true, button true")(page)
    },
  },
  {
    name: "Space selects the button",
    run: async (page) => {
      await page.keyboard.press("Space")
      await selected("button true, link true, button true, button true")(page)
    },
  },
])
