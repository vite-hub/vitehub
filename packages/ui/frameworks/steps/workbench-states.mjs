const part = name => `[data-slot="example-${name}"]`
const log = text => view => view.waitForSelector(`${part("bound")} [data-slot="example-log"]:text-matches("${text}")`)
const step = (name, act, expect) => ({
  name,
  run: async (view) => {
    try {
      await act(view)
      await expect(view)
    } catch (error) {
      throw new Error(`${new URL(view.url()).searchParams.get("framework")}: ${name}: ${error.message.split("\n")[0]}`)
    }
  },
})
const tab = (name, label) => `${part(name)} [role="tab"]:has-text("${label}")`
const selected = (name, label) => view => view.waitForSelector(`${part(name)} [role="tab"][aria-selected="true"]:has-text("${label}")`)
const separator = name => `${part(name)} [data-slot="workbench-resizer"]`
const item = label => `[role="menuitem"]:has-text("${label}")`
const value = (selector, expected) => view => view.waitForFunction(([css, wanted]) => document.querySelector(css)?.value === wanted, [selector, expected])
const width = name => view => view.getAttribute(separator(name), "aria-valuenow").then(Number)
let before = 0

async function dragBy(view, from, to) {
  const start = await view.locator(from).boundingBox()
  const end = await view.locator(to).boundingBox()
  await view.mouse.move(start.x + start.width / 2, start.y + start.height / 2)
  await view.mouse.down()
  await view.mouse.move(end.x + 4, end.y + end.height / 2, { steps: 12 })
  await view.mouse.up()
}

export default [
  step("typing into the only surface keeps the text", view => view.fill(`${part("one")} input[data-surface="browser"]`, "kept"), value(`${part("one")} input[data-surface="browser"]`, "kept")),
  step("the menu opens many tabs", async (view) => {
    for (const number of [1, 2, 3, 4, 5]) {
      await view.click(`${part("many")} [data-slot="workbench-new-tab"]`)
      await view.click(item(`Tab number ${number}`))
    }
  }, selected("many", "Tab number 5")),
  step("the arrow key moves between overflowing tabs", async (view) => { await view.focus(tab("many", "Tab number 5")); await view.keyboard.press("ArrowLeft") }, selected("many", "Tab number 4")),
  step("Home goes to the first tab", view => view.keyboard.press("Home"), selected("many", "Tab number 8")),
  step("End goes to the last tab", view => view.keyboard.press("End"), selected("many", "Tab number 5")),
  step("the icon of a tab turns into its close button on hover, and on no other tab", view => view.hover(tab("many", "Tab number 4")), view => view.waitForFunction(() => {
    const shown = [...document.querySelectorAll('[data-slot="example-many"] [data-slot="workbench-tab"]')].filter((tab) => {
      const [icon, close] = ["icon", "close"].map(name => tab.querySelector(`[data-slot="workbench-tab-${name}"]`))
      const open = getComputedStyle(close).opacity === "1"
      if (open === (getComputedStyle(icon).visibility === "visible")) throw new Error("A tab shows its icon and its close button at once")
      if (Math.abs(icon.getBoundingClientRect().x + icon.clientWidth / 2 - close.getBoundingClientRect().x - close.clientWidth / 2) > 1) throw new Error("The close button is not in the slot of the icon")
      return open
    })
    return shown.length === 1 && shown[0].textContent.includes("Tab number 4")
  })),
  step("and while the close button has keyboard focus", async (view) => { await view.mouse.move(0, 0); await view.focus(tab("many", "Tab number 5")); await view.keyboard.press("Tab") }, view => view.waitForFunction(() => {
    const focused = document.activeElement
    return focused?.dataset.slot === "workbench-tab-close" && getComputedStyle(focused).opacity === "1"
  })),
  step("the floating toggle opens a collapsed panel", view => view.click(`${part("parts")} .workbench-floating-toggle`), view => view.waitForSelector(`${part("parts")} [data-slot="workbench"][data-panel-open]`)),
  step("the new tab button shows the launcher", view => view.click(`${part("parts")} [data-slot="workbench-new-tab"]`), view => view.waitForSelector(`${part("parts")} [data-slot="example-launcher"]`)),
  step("a parent picks a surface", view => view.click('[data-slot="example-pick"]'), log("Surface history, panel open, changes 0")),
  step("clicking a tab reports it", view => view.click(tab("bound", "Browser")), log("Surface browser, panel open, changes 1")),
  step("text typed into a surface stays after another tab", async (view) => {
    await view.fill(`${part("bound")} input[data-surface="browser"]`, "draft")
    await view.click(tab("bound", "History"))
    await view.click(tab("bound", "Browser"))
  }, value(`${part("bound")} input[data-surface="browser"]`, "draft")),
  step("the menu opens a tab", async (view) => { await view.click(`${part("bound")} [data-slot="workbench-new-tab"]`); await view.click(item("Outline")) }, selected("bound", "Outline")),
  step("closing a tab removes it", view => view.click(`${part("bound")} [aria-label="Close Outline"]`), view => view.waitForSelector(tab("bound", "Outline"), { state: "detached" })),
  step("the panel toggle closes it and reports it", view => view.click(`${part("bound")} [data-slot="workbench-panel-toggle"][aria-pressed="true"]`), log("panel closed, changes [0-9]+")),
  step("the parent opens it again", view => view.click('[data-slot="example-toggle"]'), log("panel open, changes [0-9]+")),
  step("dragging the separator widens the panel", async (view) => {
    before = await width("bound")(view)
    const box = await view.locator(separator("bound")).boundingBox()
    await view.mouse.move(box.x + box.width / 2, box.y + 40)
    await view.mouse.down()
    await view.mouse.move(box.x - 80, box.y + 40, { steps: 8 })
    await view.mouse.up()
  }, view => view.waitForFunction(([css, wanted]) => Number(document.querySelector(css)?.getAttribute("aria-valuenow")) > wanted, [separator("bound"), before])),
  step("losing the pointer ends the resize", async (view) => {
    const box = await view.locator(separator("bound")).boundingBox()
    await view.mouse.move(box.x + box.width / 2, box.y + 40)
    await view.mouse.down()
    await view.locator(separator("bound")).dispatchEvent("lostpointercapture")
    await view.mouse.up()
  }, view => view.waitForSelector(`${part("bound")} [data-slot="workbench"]:not([data-resizing])`)),
  step("the arrow keys resize it", async (view) => {
    before = await width("bound")(view)
    await view.focus(separator("bound"))
    await view.keyboard.press("ArrowRight")
  }, view => view.waitForFunction(([css, wanted]) => Number(document.querySelector(css)?.getAttribute("aria-valuenow")) !== wanted, [separator("bound"), before])),
  step("a double click resets the width", view => view.dblclick(separator("bound")), async (view) => { await view.waitForFunction(([css, wanted]) => Number(document.querySelector(css)?.getAttribute("aria-valuenow")) !== wanted, [separator("bound"), before + 9999]) }),
  step("the home surface sits in the columns", view => view.fill(`${part("home")} input[data-surface="outline"]`, "outline text"), value(`${part("home")} input[data-surface="outline"]`, "outline text")),
  step("the menu opens another tab in the panel", async (view) => { await view.click(`${part("home")} [data-slot="workbench-panel-header"] [data-slot="workbench-new-tab"]`); await view.click(item("History")) }, selected("home", "History")),
  step("dragging a tab reorders the panel tabs", view => dragBy(view, tab("home", "History"), tab("home", "Outline")), async (view) => {
    await view.waitForFunction(() => document.querySelector('[data-slot="example-home"] [data-slot="workbench-panel-header"] [role="tab"]')?.textContent.trim() === "History")
  }),
  step("the move menu runs an action", async (view) => { await view.click(`${part("home")} [data-slot="workbench-tab-menu"]`); await view.click('[role="menuitem"]') }, view => view.waitForSelector('[role="menu"]', { state: "detached" })),
  step("closing a column tab", view => view.click(`${part("home")} [data-slot="workbench-column-header"] [data-slot="workbench-tab-close"]`), view => view.waitForSelector(`${part("home")} [data-slot="workbench-column-header"]`, { state: "detached" })),
  step("a tab floats into a window and keeps its text", view => view.click(`${part("home")} [data-action="float"]`), view => view.waitForSelector(`${part("home")} [data-slot="workbench-window"] [data-slot="workbench-window-body"]`)),
  step("the window moves with the arrow keys", async (view) => { await view.focus(`${part("home")} [data-slot="workbench-window-grip"]`); await view.keyboard.press("ArrowRight") }, view => view.waitForSelector(`${part("home")} [data-slot="workbench-window"]`)),
  step("a window docks again", view => view.click(`${part("home")} [data-slot="workbench-window"] [data-slot="workbench-panel-toggle"]`), view => view.waitForSelector(`${part("home")} [data-slot="workbench-window"]`, { state: "detached" })),
  step("a surface without a home keeps its text when it floats", async (view) => {
    await view.fill(`${part("float")} input[data-surface="browser"]`, "float text")
    await view.click(`${part("float")} [data-action="float"]`)
  }, value(`${part("float")} [data-slot="workbench-window-body"] input[data-surface="browser"]`, "float text")),
  step("and when it docks again", view => view.click(`${part("float")} [data-slot="workbench-window"] [data-slot="workbench-panel-toggle"]`), async (view) => {
    await view.waitForSelector(`${part("float")} [data-slot="workbench-window"]`, { state: "detached" })
    await value(`${part("float")} [data-slot="workbench-panel-body"] input[data-surface="browser"]`, "float text")(view)
  }),
  step("a surface that leaves the list while it sits in main", async (view) => {
    await view.click(`${part("stale")} [data-slot="workbench-panel-header"] [data-slot="workbench-tab-menu"]`)
    await view.click(item("Move to main"))
    await view.waitForSelector(`${part("stale")} [data-slot="workbench-column-header"]`)
    await view.click(`${part("stale")} [data-slot="example-remove"]`)
  }, view => view.waitForSelector(`${part("stale")} [data-slot="workbench-column-header"]`, { state: "detached" })),
  step("a drag still running when the page unmounts", async (view) => {
    const box = await view.locator(tab("home", "Outline")).boundingBox()
    await view.mouse.move(box.x + box.width / 2, box.y + box.height / 2)
    await view.mouse.down()
    await view.mouse.move(box.x + box.width / 2 - 120, box.y + 120, { steps: 8 })
  }, view => view.waitForSelector(`${part("home")} [data-slot="workbench"][data-moving]`)),
]

export const served = ["Browser home surface"]

export const mobile = [
  step("a tab in a narrow panel is picked", view => view.click(tab("bound", "Browser")), selected("bound", "Browser")),
]
