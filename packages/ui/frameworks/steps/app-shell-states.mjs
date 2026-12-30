const part = name => `[data-slot="example-${name}"]`
const sidebar = (name, state) => view => view.waitForSelector(`${part(name)} [data-slot="sidebar"]${state}`)
const settings = name => `${part(name)} [data-slot="app-shell-group"] > [data-slot="sidebar-menu-button"]`
const trigger = name => `${part(name)} [data-slot="sidebar-trigger"]`
const sheet = '[data-slot="sidebar-sheet"]'
const parent = text => view => view.waitForSelector(`[data-slot="example-parent"]:text-is("Parent: ${text}")`)
const asked = count => view => view.waitForSelector(`[data-slot="example-asked"]:text-is("Asked ${count}")`)
const all = (...checks) => async (view) => { for (const check of checks) await check(view) }
const step = (name, act, expect) => ({ name, run: async (view) => { await act(view); await expect(view) } })

export default [
  step("a group clicked while collapsed opens the parent's value", view => view.click(settings("bound")), all(parent("open"), sidebar("bound", ":not([data-collapsed])"))),
  step("the parent collapses it", view => view.click('[data-slot="example-parent"]'), sidebar("bound", "[data-collapsed]")),
  step("the trigger opens the parent's value", view => view.click(trigger("bound")), parent("open")),
  step("a new current page marks its link", view => view.click('[data-slot="example-go"]'), view => view.waitForSelector(`${part("bound")} [data-slot="sidebar-menu-sub-button"][aria-current="page"]:has-text("Domains")`)),
  step("a parent that refuses stays collapsed after the trigger", view => view.click(trigger("refused")), all(asked(1), sidebar("refused", "[data-collapsed]"))),
  step("a parent that refuses stays collapsed after a group", view => view.click(settings("refused")), all(asked(2), sidebar("refused", "[data-collapsed]"))),
  step("the trigger opens a shell with no parent value", view => view.click(trigger("linked")), all(sidebar("linked", ":not([data-collapsed])"), view => view.waitForSelector(`${part("linked")} a[data-link][aria-current="page"]`))),
]

export const mobile = [
  step("the trigger opens the bound sheet", view => view.click(trigger("bound")), view => view.waitForSelector(sheet, { state: "visible" })),
  step("a new current page closes the sheet", view => view.locator('[data-slot="example-go"]').dispatchEvent("click"), view => view.waitForSelector(sheet, { state: "detached" })),
  step("the trigger opens the linked sheet", view => view.click(trigger("linked")), view => view.waitForSelector(`${sheet} a[data-link]`)),
  step("a link of the app's own router leaves the sheet open", view => view.click(`${sheet} a[data-link]:has-text("Deploys")`), view => view.waitForSelector(sheet, { state: "visible" })),
  step("Escape closes it", view => view.keyboard.press("Escape"), view => view.waitForSelector(sheet, { state: "detached" })),
]
