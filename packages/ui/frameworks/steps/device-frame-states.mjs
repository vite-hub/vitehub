const free = '[data-slot="example-free"]'
const refused = '[data-slot="example-refused"]'
const readout = (part, text) => view => view.waitForSelector(`${part} [data-slot="device-frame-ruler-readout"]:text-is("${text}")`)
const asked = count => async (view) => {
  await view.waitForSelector(`[data-slot="example-asked"]:text-is("Asked ${count}")`)
  await view.waitForFunction(selector => document.querySelector(selector).style.width === "820px", `${refused} [data-slot="device-frame-page"]`)
}
const all = (...checks) => async (view) => { for (const check of checks) await check(view) }
const step = (name, act, expect) => ({ name, run: async (view) => { await act(view); await expect(view) } })

const script = [
  step("rotate from outside", view => view.click('[data-slot="example-rotate"]'), readout(free, "852 × 393")),
  step("fit from outside", view => view.click('[data-slot="example-fit"]'), view => view.waitForSelector(`${free} [data-slot="device-frame-button"][aria-pressed="true"]`)),
  step("the page loads again with the stored size", async (view) => {
    await view.reload()
    await view.waitForFunction(() => window.frameworks?.ready)
  }, all(readout(free, "852 × 393"), view => view.waitForSelector(`${free} [data-slot="example-kind"]:text-is("phone")`))),
  step("a parent that refuses keeps its size after Rotate", view => view.click(`${refused} [data-slot="device-frame-button"]:has-text("Rotate")`), asked(1)),
  step("a parent that refuses keeps its size after a typed width", async (view) => {
    await view.fill(`${refused} [aria-label="Width"]`, "600")
    await view.keyboard.press("Tab")
  }, asked(2)),
  step("a parent that refuses stays in device mode", view => view.click(`${refused} [aria-label="Leave device mode"]`), all(asked(3), view => view.waitForSelector(`${refused} [data-slot="device-frame-toolbar"]`))),
  step("the own close button leaves device mode", view => view.click(`${free} [aria-label="Leave device mode"]`), view => view.waitForSelector(`${free} [data-slot="device-frame-toolbar"]`, { state: "detached" })),
]

export default script
export const mobile = script
