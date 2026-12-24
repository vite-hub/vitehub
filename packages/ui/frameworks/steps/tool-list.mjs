import assert from "node:assert/strict"

const first = '[data-slot="tool-list-disclosure"]'
const open = async (page, value) => assert.equal(await page.locator(first).first().evaluate(element => element.open), value)
const focused = page => page.evaluate(() => document.activeElement?.dataset.slot)

export default [
  { name: "Tab to the first tool", run: page => page.keyboard.press("Tab") },
  {
    name: "Enter opens, focus stays",
    run: async (page) => {
      await page.keyboard.press("Enter")
      await open(page, true)
      assert.equal(await focused(page), "tool-list-row")
    },
  },
  { name: "Tab to the call count", run: page => page.keyboard.press("Tab") },
  {
    name: "Enter selects the tool and leaves it open",
    run: async (page) => {
      await page.keyboard.press("Enter")
      await page.waitForSelector('[data-slot="example-tool-list-selected"]:text-is("Selected: read_file")')
      await open(page, true)
    },
  },
  { name: "Tab to the input schema", run: page => page.keyboard.press("Tab") },
  { name: "Enter opens the JSON schema", run: page => page.keyboard.press("Enter") },
  { name: "Shift+Tab back to the tool", run: page => page.keyboard.press("Shift+Tab").then(() => page.keyboard.press("Shift+Tab")) },
  {
    name: "Space closes, focus stays",
    run: async (page) => {
      await page.keyboard.press("Space")
      await open(page, false)
      assert.equal(await focused(page), "tool-list-row")
    },
  },
]
