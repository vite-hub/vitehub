const open = '[data-slot="tooltip-content"]:not([hidden])'
const shown = page => page.waitForSelector(open, { state: "visible" })
const gone = page => page.waitForSelector(open, { state: "detached" })

export default [
  { name: "focus shows the label", run: async page => { await page.keyboard.press("Tab"); await shown(page) } },
  { name: "Escape hides it", run: async page => { await page.keyboard.press("Escape"); await gone(page) } },
  { name: "focus on the second trigger", run: async page => { await page.keyboard.press("Tab"); await shown(page) } },
  { name: "blur hides it", run: async page => { await page.keyboard.press("Tab"); await gone(page) } },
  { name: "hover shows it", run: async page => { await page.hover('[data-slot="tooltip-trigger"][aria-label="Settings"]'); await shown(page) } },
  { name: "leaving hides it", run: async page => { await page.mouse.move(5, 600); await gone(page) } },
  { name: "hover with the default delay", run: async page => { await page.hover('[data-slot="tooltip-trigger"]:not([aria-label])'); await shown(page) } },
]
