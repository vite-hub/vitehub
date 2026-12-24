const trigger = '[data-slot="sheet-trigger"]'
const step = (name, run) => ({ name, run })

export default [
  step("Tab to the trigger", page => page.keyboard.press("Tab")),
  step("Enter opens", page => page.keyboard.press("Enter")),
  step("Tab inside", page => page.keyboard.press("Tab")),
  step("Escape closes", page => page.keyboard.press("Escape")),
  step("click opens", page => page.click(trigger)),
  step("outside click closes", page => page.mouse.click(5, 5)),
  step("Space opens", page => page.keyboard.press("Space")),
  step("close button closes", page => page.click('[data-slot="sheet-content"] > [data-slot="sheet-close"]')),
]
