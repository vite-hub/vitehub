import { quiet } from "./quiet.mjs"

const toggle = '[data-slot="example-motion-toggle"]'
const settled = (page, text, count) => page.waitForFunction(([expected, items]) => {
  const root = document.querySelector('[data-slot="example-motion"]')
  return root.querySelector('[data-slot="morph-text"]').textContent === expected
    && root.querySelector('[data-slot="swap-icon"]').children.length === 1
    && root.querySelectorAll('[data-slot="motion-list"] > li').length === items
    && document.getAnimations().length === 0
}, [text, count])

export default quiet([
  { name: "Tab to the toggle", run: page => page.keyboard.press("Tab") },
  { name: "Enter saves with reduced motion", run: async page => { await page.keyboard.press("Enter"); await settled(page, "Saved to your list", 3) } },
  { name: "a click removes it with reduced motion", run: async page => { await page.click(toggle); await settled(page, "Not saved", 2) } },
  { name: "a click saves with motion", run: async page => { await page.emulateMedia({ reducedMotion: "no-preference" }); await page.click(toggle); await settled(page, "Saved to your list", 3) } },
  { name: "a click removes it with motion", run: async page => { await page.click(toggle); await settled(page, "Not saved", 2) } },
])
