const trigger = '[data-slot="dropdown-menu-trigger"]'

export default [
  { name: "Tab to the trigger", run: page => page.keyboard.press("Tab") },
  { name: "Enter opens", run: page => page.keyboard.press("Enter") },
  { name: "ArrowDown moves", run: page => page.keyboard.press("ArrowDown") },
  { name: "typeahead finds Delete", run: page => page.keyboard.press("d") },
  { name: "End goes last", run: page => page.keyboard.press("End") },
  { name: "ArrowUp to the submenu trigger", run: page => page.keyboard.press("ArrowUp") },
  { name: "ArrowRight opens the submenu", run: page => page.keyboard.press("ArrowRight") },
  { name: "ArrowLeft closes the submenu", run: page => page.keyboard.press("ArrowLeft") },
  { name: "Escape closes", run: page => page.keyboard.press("Escape") },
  { name: "click opens", run: page => page.click(trigger) },
  { name: "the checkbox item toggles", run: page => page.click('[data-slot="dropdown-menu-checkbox-item"]') },
  { name: "click opens again", run: async page => { if (!(await page.$('[data-slot="dropdown-menu-content"]'))) await page.click(trigger) } },
  { name: "a radio item selects", run: page => page.click("text=Europe") },
  { name: "Space opens", run: async page => { await page.focus(trigger); if (!(await page.$('[data-slot="dropdown-menu-content"]'))) await page.keyboard.press("Space") } },
  { name: "outside click closes", run: page => page.mouse.click(600, 600) },
]
