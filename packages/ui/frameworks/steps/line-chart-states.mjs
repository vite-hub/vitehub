import assert from "node:assert/strict"
import { quiet } from "./quiet.mjs"

const plot = name => `[data-slot="example-${name}"] [data-slot="line-chart-plot"]`
const cursor = name => `[data-slot="example-${name}"] [data-slot="line-chart-cursor"]`
const tooltip = name => `[data-slot="example-${name}"] [data-slot="line-chart-tooltip"]`

async function at(page, name, share) {
  const box = await page.locator(plot(name)).boundingBox()
  return [box.x + box.width * share, box.y + box.height / 2]
}

export default quiet([
  {
    name: "a pointer over the plot shows the nearest point and leaving hides it",
    run: async (page) => {
      assert.equal(await page.locator(tooltip("two")).count(), 0)
      const [x, y] = await at(page, "two", 0.9)
      await page.mouse.move(x, y)
      await page.waitForSelector(tooltip("two"))
      assert.match(await page.textContent(tooltip("two")), /3Reads60Writes20/)
      assert.equal(await page.getAttribute(cursor("two"), "aria-valuetext"), "3, Reads 60, Writes 20")
      await page.mouse.move(0, 0)
      await page.waitForFunction(selector => !document.querySelector(selector), tooltip("two"))
    },
  },
  {
    name: "a pointer press picks the point and a missing value leaves its series out",
    run: async (page) => {
      const [x, y] = await at(page, "two", 0.34)
      await page.mouse.move(x, y)
      await page.mouse.down()
      await page.mouse.up()
      assert.equal(await page.getAttribute(cursor("two"), "aria-valuetext"), "1, Reads 40")
      await page.mouse.move(0, 0)
    },
  },
  {
    name: "the cursor follows the arrow keys and Home and End",
    run: async (page) => {
      await page.focus(cursor("two"))
      await page.waitForSelector(tooltip("two"))
      assert.equal(await page.getAttribute(cursor("two"), "aria-valuetext"), "3, Reads 60, Writes 20")
      await page.keyboard.press("ArrowLeft")
      assert.equal(await page.getAttribute(cursor("two"), "aria-valuetext"), "2, Reads 25, Writes 30")
      await page.keyboard.press("Home")
      assert.equal(await page.getAttribute(cursor("two"), "aria-valuetext"), "0, Reads 10, Writes 5")
      await page.keyboard.press("End")
      assert.equal(await page.getAttribute(cursor("two"), "aria-valuetext"), "3, Reads 60, Writes 20")
      await page.keyboard.press("Tab")
      await page.waitForFunction(selector => !document.querySelector(selector), tooltip("two"))
    },
  },
  {
    name: "the forecast chart rests on the point nearest where the forecast starts",
    run: async (page) => {
      assert.equal(await page.getAttribute(cursor("full"), "aria-valuetext"), "Fri 00:00, Storage left 30%")
    },
  },
  {
    name: "a custom tooltip replaces the default one",
    run: async (page) => {
      await page.focus(cursor("tooltip"))
      await page.waitForSelector(tooltip("tooltip"))
      assert.equal(await page.textContent(`${tooltip("tooltip")} [data-slot="example-tip"]`), "x 3: a=60 b=20")
      await page.keyboard.press("Tab")
    },
  },
  {
    name: "a chart with one point, no points or no series has a cursor only when it has an x",
    run: async (page) => {
      assert.equal(await page.locator(cursor("single")).count(), 1)
      assert.equal(await page.locator(cursor("none")).count(), 0)
      assert.equal(await page.locator(cursor("no-series")).count(), 0)
    },
  },
])
