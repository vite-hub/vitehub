const trigger = '[data-slot="example-popover"] > button'

export default [
  { name: "Tab to the trigger", run: page => page.keyboard.press("Tab") },
  { name: "Enter opens", run: page => page.keyboard.press("Enter") },
  { name: "Tab inside", run: page => page.keyboard.press("Tab") },
  { name: "Escape closes", run: page => page.keyboard.press("Escape") },
  { name: "click opens", run: page => page.click(trigger) },
  { name: "outside click closes", run: page => page.mouse.click(5, 600) },
  { name: "Space opens", run: page => page.keyboard.press("Space") },
  { name: "Done closes", run: page => page.click("text=Done") },
]
