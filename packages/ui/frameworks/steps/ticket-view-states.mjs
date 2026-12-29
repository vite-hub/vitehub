import assert from "node:assert/strict"

const part = (box, name) => `[data-slot="example-${box}"] [data-slot="ticket-view-${name}"]`
const states = box => `${part(box, "states")} [data-slot="ticket-view-state"]`
const boxes = box => `[data-slot="example-${box}"] [data-slot="ticket-view-checklist-item"] input`
const links = box => part(box, "pull-request-link")
const seen = new WeakMap()
const expectLog = async (page, line) => {
  const lines = [...(seen.get(page) ?? []), line]
  seen.set(page, lines)
  await page.waitForFunction(expected => document.querySelector('[data-slot="example-log"]').textContent === expected, lines.join(" | "))
}
const flags = (page, selector, read) => page.locator(selector).evaluateAll((nodes, source) => nodes.map(node => new Function("node", `return ${source}`)(node)), read)
const pressed = (page, box) => flags(page, states(box), 'node.getAttribute("aria-pressed")')
const checked = (page, box) => flags(page, boxes(box), "node.checked")

const named = steps => steps.map(({ name, run }) => ({
  name,
  run: async (page) => {
    try {
      await run(page)
    } catch (error) {
      const where = new URL(page.url()).searchParams
      throw new Error(`${where.get("framework")} (${where.get("mode")}) failed at "${name}": ${error.message}`, { cause: error })
    }
  },
}))

export default named([
  {
    name: "the current state is pressed and a move sends the chosen state",
    run: async (page) => {
      assert.deepEqual(await pressed(page, "full"), ["false", "false", "true", "false", "false"])
      await page.click(`${states("full")}:nth-child(3)`)
      await page.click(`${states("full")}:nth-child(4)`)
      await expectLog(page, 'full move {"id":"done"}')
    },
  },
  {
    name: "a checkbox keeps the data's value when the parent does nothing",
    run: async (page) => {
      assert.deepEqual(await checked(page, "full"), [true, false, false])
      await page.click(`${boxes("full")} >> nth=1`)
      await expectLog(page, 'full check {"id":"b","done":true}')
      assert.deepEqual(await checked(page, "full"), [true, false, false])
      await page.click(`${boxes("full")} >> nth=0`)
      await expectLog(page, 'full check {"id":"a","done":false}')
      assert.deepEqual(await checked(page, "full"), [true, false, false])
    },
  },
  {
    name: "Space on a focused checkbox sends the change and the box stays",
    run: async (page) => {
      await page.focus(`${boxes("full")} >> nth=2`)
      await page.keyboard.press("Space")
      await expectLog(page, 'full check {"id":"c","done":true}')
      assert.deepEqual(await checked(page, "full"), [true, false, false])
    },
  },
  {
    name: "Tab walks the state buttons, then the checkboxes",
    run: async (page) => {
      await page.focus(`${states("full")}:nth-child(1)`)
      for (let step = 0; step < 4; step++) await page.keyboard.press("Tab")
      assert.equal(await page.evaluate(() => document.activeElement?.textContent.trim()), "Canceled")
      await page.keyboard.press("Tab")
      assert.equal(await page.evaluate(() => document.activeElement?.tagName), "A")
    },
  },
  {
    name: "Enter on a state button moves to it",
    run: async (page) => {
      await page.focus(`${states("full")}:nth-child(1)`)
      await page.keyboard.press("Enter")
      await expectLog(page, 'full move {"id":"backlog"}')
    },
  },
  {
    name: "a pull request with a link and one without both send open",
    run: async (page) => {
      await page.click(`${links("full")} >> nth=0`)
      await expectLog(page, 'full open {"title":"Fix the month range","type":"click"}')
      await page.click(`${links("full")} >> nth=1`)
      await expectLog(page, 'full open {"title":"Rework the week view","type":"click"}')
      assert.deepEqual(await flags(page, links("full"), "node.tagName"), ["A", "BUTTON", "A", "BUTTON"])
      assert.deepEqual(await flags(page, links("full"), 'node.getAttribute("type")'), [null, "button", null, "button"])
    },
  },
  {
    name: "Enter on a pull request button sends open",
    run: async (page) => {
      await page.focus(`${links("full")} >> nth=3`)
      await page.keyboard.press("Enter")
      await expectLog(page, 'full open {"title":"State we do not know","type":"click"}')
      await page.keyboard.press("Space")
      await expectLog(page, 'full open {"title":"State we do not know","type":"click"}')
    },
  },
  {
    name: "read-only shows the steps and an icon for each checklist item",
    run: async (page) => {
      assert.equal(await page.getAttribute(part("readonly", "states"), "aria-label"), "Where it stands")
      assert.deepEqual(await flags(page, states("readonly"), 'node.getAttribute("aria-current")'), [null, null, "step", null, null])
      assert.equal(await page.locator(boxes("readonly")).count(), 0)
      assert.deepEqual(await flags(page, `${part("readonly", "checklist")} svg`, 'node.getAttribute("aria-label")'), ["Done", "Not done", "Not done"])
    },
  },
  {
    name: "busy turns the state buttons and checkboxes off",
    run: async (page) => {
      assert.deepEqual(await flags(page, states("busy"), "node.disabled"), [true, true, true, true, true])
      assert.deepEqual(await flags(page, boxes("busy"), "node.disabled"), [true, true, true])
    },
  },
  {
    name: "loading shows four skeletons and no bar",
    run: async (page) => {
      assert.equal(await page.getAttribute(`[data-slot="example-loading"] [data-slot="ticket-view"]`, "aria-busy"), "true")
      assert.equal(await page.locator(`${part("loading", "skeleton")} > *`).count(), 4)
      assert.equal(await page.locator(part("loading", "bar")).count(), 0)
    },
  },
  {
    name: "one assignee and one pull request use the singular words",
    run: async (page) => {
      assert.equal((await page.textContent(`${part("single", "assignees")} dt`)).trim(), "Assignee")
      assert.equal((await page.textContent(`${part("single", "pull-requests")} dt`)).trim(), "Pull request")
      assert.equal((await page.textContent(`${part("full", "assignees")} dt`)).trim(), "Assignees")
      assert.equal((await page.textContent(`${part("full", "pull-requests")} dt`)).trim(), "Pull requests")
      assert.equal(await page.locator(part("bare", "meta")).count(), 0)
      assert.equal(await page.locator(part("bare", "checklist")).count(), 0)
    },
  },
  {
    name: "names that are also object methods show no state label",
    run: async (page) => {
      assert.equal(await page.locator(part("hostile", "pull-request-state")).count(), 0)
      await page.click(`${links("hostile")} >> nth=0`)
      await expectLog(page, 'hostile open {"title":"Constructor","type":"click"}')
    },
  },
  {
    name: "when the parent applies the change the box and the state follow",
    run: async (page) => {
      await page.click(`${states("live")}:nth-child(4)`)
      await expectLog(page, 'live move "done"')
      assert.deepEqual(await pressed(page, "live"), ["false", "false", "false", "true", "false"])
      await page.click(`${boxes("live")} >> nth=1`)
      await expectLog(page, 'live check {"id":"b","done":true}')
      assert.deepEqual(await checked(page, "live"), [true, true, false])
      assert.equal(await page.locator(`${part("live", "checklist-item")}[data-done]`).count(), 2)
    },
  },
])
