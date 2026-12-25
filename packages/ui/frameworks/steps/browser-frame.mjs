const button = label => `[data-slot="browser-frame-button"][aria-label="${label}"]`
const frame = state => view => view.waitForSelector(`[data-slot="browser-frame"]${state}`)
const press = target => async (view) => {
  await view.click(target)
  await view.mouse.move(5, 690)
  await view.waitForSelector('[data-slot="tooltip-content"]:not([hidden])', { state: "detached" })
}
const step = (name, act, expect) => ({ name, run: async (view) => { await act(view); await expect(view) } })

const phone = step("the phone button sizes the page", press(button("Mobile")), async (view) => {
  await frame('[data-viewport="mobile"]')(view)
  await view.waitForFunction(() => document.querySelector('[data-slot="device-frame-page"]').style.width === "393px")
  await view.waitForSelector(`${button("Mobile")}[aria-pressed="true"]`)
})
const desktop = step("the desktop button gives the page the whole frame", press(button("Desktop")), async (view) => {
  await frame('[data-viewport="desktop"]')(view)
  await view.waitForSelector('[data-slot="device-frame"]:not([data-on])')
})

export default [
  step("Reload shows the spinner", press(button("Reload")), view => view.waitForSelector(`${button("Reload")}[aria-busy="true"] [data-slot="browser-frame-spinner"]`)),
  step("the page finishes loading", () => {}, view => view.waitForSelector(`${button("Reload")}:not([aria-busy])`)),
  step("Tab to the next button shows its name", async (view) => { await view.focus(button("Reload")); await view.keyboard.press("Tab") }, view => view.waitForSelector('[data-slot="tooltip-content"]:not([hidden]):has-text("Desktop")')),
  step("Escape hides the name", view => view.keyboard.press("Escape"), view => view.waitForSelector('[data-slot="tooltip-content"]:not([hidden])', { state: "detached" })),
  step("hover shows the name", view => view.hover(button("Mobile")), view => view.waitForSelector('[data-slot="tooltip-content"]:not([hidden]):has-text("Mobile")')),
  phone,
  step("Rulers hides the rulers", press(button("Rulers")), frame(":not([data-rulers])")),
  step("Rulers shows them again", press(button("Rulers")), view => view.waitForSelector('[data-slot="device-frame-ruler-readout"]:text-is("393 × 852")')),
  desktop,
]

export const mobile = [phone, desktop]
