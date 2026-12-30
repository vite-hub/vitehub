const part = name => `[data-slot="example-${name}"]`
const button = (name, label) => `${part(name)} [data-slot="browser-frame-button"][aria-label="${label}"]`
const frame = (name, state) => view => view.waitForSelector(`${part(name)} [data-slot="browser-frame"]${state}`)
const asked = count => async (view) => {
  await view.waitForSelector(`[data-slot="example-asked"]:text-is("Asked ${count}")`)
  await frame("refused", '[data-viewport="desktop"]:not([data-rulers])')(view)
}
const press = target => async (view) => {
  await view.click(target)
  await view.mouse.move(5, 690)
  await view.waitForSelector('[data-slot="tooltip-content"]:not([hidden])', { state: "detached" })
}
const step = (name, act, expect) => ({ name, run: async (view) => { await act(view); await expect(view) } })

const script = [
  step("a frame with no parent value leaves the phone", press(button("free", "Desktop")), frame("free", '[data-viewport="desktop"][data-rulers]')),
  step("its own rulers button hides the rulers", press(button("free", "Measure")), frame("free", ":not([data-rulers])")),
  step("a parent that refuses keeps the desktop", press(button("refused", "Mobile")), asked(1)),
  step("a parent that refuses keeps the rulers off", press(button("refused", "Rulers")), asked(2)),
]

export default script
export const mobile = script
