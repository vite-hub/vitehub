const trigger = '[data-slot="sidebar-trigger"]'
const sheet = '[data-slot="sidebar-sheet"]'
const narrow = page => page.setViewportSize({ height: 700, width: 390 })
const wide = page => page.setViewportSize({ height: 700, width: 1000 })
const sheetOpen = page => page.waitForSelector(sheet, { state: "visible" })
const sheetClosed = page => page.waitForSelector(sheet, { state: "detached" })
const collapsed = page => page.waitForSelector(`[data-slot="sidebar"][data-collapsed] ~ * ${trigger}[aria-expanded="false"]`)
const open = page => page.waitForSelector(`[data-slot="sidebar"]:not([data-collapsed]) ~ * ${trigger}[aria-expanded="true"]`)
const step = (name, act, expect) => ({ name, run: async (page) => { await act(page); await expect(page) } })

const asSheet = [
  step("the trigger opens the sheet", page => page.click(trigger), sheetOpen),
  step("Tab inside the sheet", page => page.keyboard.press("Tab"), page => page.waitForSelector(`${sheet} :focus`)),
  step("Escape closes the sheet and focus returns to the trigger", page => page.keyboard.press("Escape"), async (page) => { await sheetClosed(page); await page.waitForSelector(`${trigger}:focus`) }),
  step("Control+B opens the sheet", page => page.keyboard.press("Control+B"), sheetOpen),
  step("a click outside closes the sheet", page => page.mouse.click(380, 600), sheetClosed),
]

export default [
  step("Tab to the first button", page => page.keyboard.press("Tab"), page => page.waitForSelector('[data-slot="sidebar-menu-button"]:focus')),
  step("Control+B collapses to icons", page => page.keyboard.press("Control+B"), collapsed),
  step("a held Control+B opens once", async (page) => {
    for (const key of ["Control", "b", "b", "b"]) await page.keyboard.down(key)
    for (const key of ["b", "Control"]) await page.keyboard.up(key)
  }, open),
  step("Meta+B collapses", page => page.keyboard.press("Meta+B"), collapsed),
  step("Control+Shift+B does nothing", page => page.keyboard.press("Control+Shift+B"), collapsed),
  step("the trigger opens", page => page.click(trigger), open),
  step("the trigger collapses", page => page.click(trigger), collapsed),
  step("a narrow window makes it a closed sheet", narrow, async (page) => { await page.waitForSelector('[data-slot="sidebar"]', { state: "detached" }); await sheetClosed(page) }),
  ...asSheet,
  step("a wide window brings the collapsed sidebar back", wide, collapsed),
]

export const mobile = [
  ...asSheet,
  step("a wide window shows the sidebar", wide, open),
  step("Control+B collapses to icons", async (page) => { await page.focus(trigger); await page.keyboard.press("Control+B") }, collapsed),
]
