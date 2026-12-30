const trigger = '[data-slot="dialog-trigger"]'
const announced = (page, text) => page.waitForFunction(expected => document.querySelector("[data-ui-sdk-announcer]")?.textContent === expected, text)
const typed = (name, text, result) => ({ name, run: async page => { await page.keyboard.type(text); await announced(page, result) } })

export default [
  { name: "Tab to the input", run: page => page.keyboard.press("Tab") },
  { name: "ArrowDown moves", run: page => page.keyboard.press("ArrowDown") },
  typed("typing filters", "lo", "2 results"),
  { name: "Enter runs the item", run: page => page.keyboard.press("Enter") },
  { name: "click opens the palette", run: page => page.click(trigger) },
  typed("typing filters the palette", "roll", "1 result"),
  { name: "Enter runs and closes", run: page => page.keyboard.press("Enter") },
  { name: "Enter on the trigger opens", run: async page => { await page.focus(trigger); await page.keyboard.press("Enter") } },
  { name: "ArrowDown in the palette", run: page => page.keyboard.press("ArrowDown") },
  { name: "Escape closes", run: page => page.keyboard.press("Escape") },
  { name: "click opens again", run: page => page.click(trigger) },
  { name: "outside click closes", run: page => page.mouse.click(5, 5) },
]
