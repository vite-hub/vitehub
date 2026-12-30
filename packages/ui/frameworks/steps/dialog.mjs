const trigger = '[data-slot="dialog-trigger"]'

export default [
  { name: "Tab to the trigger", run: page => page.keyboard.press("Tab") },
  { name: "Enter opens", run: page => page.keyboard.press("Enter") },
  { name: "Tab inside", run: page => page.keyboard.press("Tab") },
  { name: "type in the field", run: page => page.keyboard.type("-2") },
  { name: "Escape closes", run: page => page.keyboard.press("Escape") },
  { name: "click opens", run: page => page.click(trigger) },
  { name: "outside click closes", run: page => page.mouse.click(5, 5) },
  { name: "Space opens", run: page => page.keyboard.press("Space") },
  { name: "close button closes", run: page => page.click('[data-slot="dialog-footer"] [data-slot="dialog-close"]') },
]
