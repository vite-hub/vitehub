import assert from "node:assert/strict"

const trigger = '[data-slot="trace-collapsible-trigger"]'
const expanded = async (page, value) => assert.equal(await page.getAttribute(trigger, "aria-expanded"), value)

export default [
  { name: "Tab to the trigger", run: page => page.keyboard.press("Tab") },
  {
    name: "Enter closes",
    run: async (page) => {
      await page.keyboard.press("Enter")
      await expanded(page, "false")
    },
  },
  {
    name: "Space opens",
    run: async (page) => {
      await page.keyboard.press("Space")
      await expanded(page, "true")
    },
  },
  {
    name: "click closes",
    run: async (page) => {
      await page.click(trigger)
      await expanded(page, "false")
    },
  },
  {
    name: "Enter opens, focus stays",
    run: async (page) => {
      await page.keyboard.press("Enter")
      await expanded(page, "true")
      assert.equal(await page.evaluate(() => document.activeElement?.dataset.slot), "trace-collapsible-trigger")
    },
  },
]
