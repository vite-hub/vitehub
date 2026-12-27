const narrow = page => page.setViewportSize({ height: 700, width: 390 })
const trigger = label => `[data-slot="sidebar-trigger"][aria-label="Toggle ${label}"]`
const sidebar = (part, state) => page => page.waitForSelector(`[data-slot="example-${part}"] [data-slot="sidebar-wrapper"]${state}`)
const parent = text => page => page.waitForSelector(`[data-slot="example-parent"]:text-is("Parent: ${text}")`)
const all = (...checks) => async (page) => { for (const check of checks) await check(page) }
const step = (name, act, expect) => ({ name, run: async (page) => { await act(page); await expect(page) } })

const refused = (first, state) => {
  const asked = count => all(page => page.waitForSelector(`[data-slot="example-asked"]:text-is("Asked ${count}")`), sidebar("refused", state), page => page.waitForSelector('[data-slot="sidebar-sheet"]', { state: "detached" }))
  return [
    step("the trigger of a parent that refuses changes nothing", page => page.click(trigger("refused")), asked(first)),
    step("Control+B under a parent that refuses changes nothing", page => page.keyboard.press("Control+B"), asked(first + 1)),
  ]
}

export default [
  step("the trigger changes the parent's value", page => page.click(trigger("bound")), all(parent("collapsed"), sidebar("bound", "[data-collapsed]"))),
  step("the parent opens it again", page => page.click('[data-slot="example-parent"]'), all(parent("open"), sidebar("bound", ":not([data-collapsed])"))),
  step("the parent collapses it", page => page.click('[data-slot="example-parent"]'), sidebar("bound", "[data-collapsed]")),
  step("Control+B changes the parent's value", async (page) => { await page.focus(trigger("bound")); await page.keyboard.press("Control+B") }, all(parent("open"), sidebar("bound", ":not([data-collapsed])"))),
  ...refused(1, ":not([data-collapsed])"),
  step("the trigger opens a sidebar with no parent value", page => page.click(trigger("free")), all(sidebar("free", ":not([data-collapsed])"), page => page.waitForSelector('[data-slot="example-free"] nav:not([inert])'))),
  step("the trigger hides it off the canvas", page => page.click(trigger("free")), all(sidebar("free", "[data-collapsed]"), page => page.waitForSelector('[data-slot="example-free"] nav[inert]', { state: "attached" }))),
  step("a narrow window", narrow, page => page.waitForSelector('[data-slot="example-mobile"]:text-is("Mobile")')),
  ...refused(3, ":not([data-collapsed])"),
]

export const mobile = [
  ...refused(1, ":not([data-collapsed])"),
  step("the trigger opens the free sheet", page => page.click(trigger("free")), page => page.waitForSelector('[data-slot="sidebar-sheet"]', { state: "visible" })),
  step("Escape closes it and focus returns", page => page.keyboard.press("Escape"), all(page => page.waitForSelector('[data-slot="sidebar-sheet"]', { state: "detached" }), page => page.waitForSelector(`${trigger("free")}:focus`))),
]
