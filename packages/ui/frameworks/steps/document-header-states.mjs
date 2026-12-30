import assert from "node:assert/strict"
import { quiet } from "./quiet.mjs"

const toggle = name => `[data-slot="example-${name}"] [data-slot="document-header-toggle"]`
const expanded = async (page, name) => page.getAttribute(toggle(name), "aria-expanded")
const text = (page, slot) => page.textContent(`[data-slot="${slot}"]`)

export default quiet([
  {
    name: "a click opens and closes the extra rows and reports each change",
    run: async (page) => {
      assert.equal(await expanded(page, "full"), "false")
      await page.click(toggle("full"))
      assert.equal(await expanded(page, "full"), "true")
      assert.equal(await text(page, "example-changes"), "Changes: true")
      await page.click(toggle("full"))
      assert.equal(await expanded(page, "full"), "false")
      assert.equal(await text(page, "example-changes"), "Changes: true, false")
    },
  },
  {
    name: "Enter and Space on the focused toggle open and close it",
    run: async (page) => {
      await page.focus(toggle("full"))
      await page.keyboard.press("Enter")
      assert.equal(await expanded(page, "full"), "true")
      await page.keyboard.press("Space")
      assert.equal(await expanded(page, "full"), "false")
      assert.equal(await text(page, "example-changes"), "Changes: true, false, true, false")
    },
  },
  {
    name: "closed extra rows cannot take focus and open ones can",
    run: async (page) => {
      const slug = '[data-slot="example-full"] #slug'
      await page.focus(toggle("full"))
      await page.keyboard.press("Tab")
      await page.keyboard.press("Tab")
      assert.notEqual(await page.evaluate(() => document.activeElement?.id), "slug")
      await page.focus(toggle("full"))
      await page.keyboard.press("Enter")
      await page.focus(slug)
      assert.equal(await page.evaluate(() => document.activeElement?.id), "slug")
      await page.focus(toggle("full"))
      await page.keyboard.press("Enter")
    },
  },
  {
    name: "custom words start open and swap on click",
    run: async (page) => {
      assert.equal(await expanded(page, "labels"), "true")
      assert.equal((await text(page, "example-labels")).includes("Hide details"), true)
      await page.click(toggle("labels"))
      assert.equal(await expanded(page, "labels"), "false")
      assert.equal((await text(page, "example-labels")).includes("Show details"), true)
    },
  },
  {
    name: "a controlled header asks for a change and stays closed",
    run: async (page) => {
      await page.click(toggle("controlled"))
      assert.equal(await expanded(page, "controlled"), "false")
      await page.click(toggle("controlled"))
      assert.equal(await text(page, "example-refused"), "Asked: true, true")
    },
  },
])
