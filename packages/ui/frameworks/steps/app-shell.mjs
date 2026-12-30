const trigger = '[data-slot="sidebar-trigger"]'
const group = '[data-slot="app-shell-group"]'
const settings = `${group} > [data-slot="sidebar-menu-button"]`
const sheet = '[data-slot="sidebar-sheet"]'
const step = (name, act, expect) => ({ name, run: async (view) => { await act(view); await expect(view) } })
const opened = view => view.waitForSelector(`${group}[data-open] [data-slot="sidebar-menu-sub-button"]:has-text("Domains")`)

export default [
  step("the group opens", view => view.click(settings), opened),
  step("the group closes", view => view.click(settings), view => view.waitForSelector(`${group}:not([data-open])`)),
  step("Control+B collapses to icons", view => view.keyboard.press("Control+B"), view => view.waitForSelector('[data-slot="sidebar"][data-collapsed]')),
  step("a group clicked while collapsed opens the sidebar and the group", view => view.click(settings), async (view) => { await view.waitForSelector('[data-slot="sidebar"]:not([data-collapsed])'); await opened(view) }),
  step("the trigger collapses", view => view.click(trigger), view => view.waitForSelector('[data-slot="sidebar"][data-collapsed]')),
]

export const mobile = [
  step("the trigger opens the sheet", view => view.click(trigger), view => view.waitForSelector(sheet, { state: "visible" })),
  step("the group opens inside the sheet", view => view.click(settings), opened),
  step("a link closes the sheet", view => view.click(`${sheet} [data-slot="sidebar-menu-sub-button"]:has-text("Domains")`), view => view.waitForSelector(sheet, { state: "detached" })),
  step("the sheet opens with the group still open", view => view.click(trigger), opened),
  step("Escape closes it and focus returns", view => view.keyboard.press("Escape"), async (view) => { await view.waitForSelector(sheet, { state: "detached" }); await view.waitForSelector(`${trigger}:focus`) }),
]
