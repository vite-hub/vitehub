const page = '[data-slot="device-frame-page"]'
const fit = '[data-slot="device-frame-button"]:text-is("Fit")'
const handle = edge => `[data-slot="device-frame-handle"][data-edge="${edge}"]`
const sized = (width, height) => view => view.waitForFunction(([selector, w, h]) => {
  const { style } = document.querySelector(selector)
  return style.width === `${w}px` && style.height === `${h}px`
}, [page, width, height])
const all = (...checks) => async (view) => { for (const check of checks) await check(view) }
const step = (name, act, expect) => ({ name, run: async (view) => { await act(view); await expect(view) } })
const type = (label, value) => async (view) => {
  await view.fill(`[aria-label="${label}"]`, value)
  await view.keyboard.press("Tab")
}

const hold = step("a held corner shows the size", async (view) => {
  const box = await view.locator(handle("xy")).boundingBox()
  await view.mouse.move(box.x + box.width / 2, box.y + box.height / 2)
  await view.mouse.down()
  await view.mouse.move(box.x + box.width / 2 + 20, box.y + box.height / 2 - 30, { steps: 4 })
}, view => view.waitForSelector('[data-slot="device-frame"][data-dragging] [data-slot="device-frame-readout"]'))
const drop = step("the released corner keeps the size", view => view.mouse.up(), view => view.waitForSelector('[data-slot="device-frame"]:not([data-dragging]) select:has(option[value="custom"])', { state: "attached" }))
const preset = step("the laptop preset", view => view.selectOption("select", "laptop"), sized(1280, 800))
const rotate = step("Rotate turns it", view => view.click('[data-slot="device-frame-button"]:has-text("Rotate")'), sized(800, 1280))

export default [
  hold,
  drop,
  preset,
  rotate,
  step("a preset picked while turned stays turned", view => view.selectOption("select", "ipad"), sized(1180, 820)),
  step("a typed width", type("Width", "500"), sized(500, 820)),
  step("a typed width above the limit is clamped", type("Width", "9000"), all(sized(3840, 820), view => view.waitForFunction(() => document.querySelector('[aria-label="Width"]').value === "3840"))),
  step("a breakpoint sets the width", view => view.click('[aria-label="Tablet, 768 pixels wide"]'), all(sized(768, 820), view => view.waitForSelector('[aria-label="Tablet, 768 pixels wide"][aria-pressed="true"][data-within]'))),
  step("a typed zoom", type("Zoom, in percent", "50"), view => view.waitForSelector(`${fit}[aria-pressed="false"]`)),
  step("Fit clears the zoom", view => view.click(fit), view => view.waitForSelector(`${fit}[aria-pressed="true"]`)),
  step("ArrowRight on the width handle", async (view) => { await view.focus(handle("x")); await view.keyboard.press("ArrowRight") }, sized(778, 820)),
  step("Shift+ArrowUp on the height handle", async (view) => { await view.focus(handle("y")); await view.keyboard.press("Shift+ArrowUp") }, sized(778, 770)),
  step("ArrowLeft on the height handle does nothing", view => view.keyboard.press("ArrowLeft"), sized(778, 770)),
  step("leave device mode", view => view.click('[aria-label="Leave device mode"]'), view => view.waitForSelector('[data-slot="device-frame-toolbar"]', { state: "detached" })),
  step("device mode again", view => view.click('[data-slot="example-device-frame-on"]'), all(sized(778, 770), view => view.waitForSelector('[data-slot="device-frame"][data-on]'))),
]

export const mobile = [preset, rotate, hold, drop]
