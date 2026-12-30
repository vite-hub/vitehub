import { quiet } from "./quiet.mjs"

const first = '[data-slot="example-relative-time-row"]:first-child time'
const open = '[data-slot="tooltip-content"]:not([hidden])'

export default quiet([
  {
    name: "the words count from the browser clock",
    run: async (page) => {
      await page.waitForFunction(selector => document.querySelector(selector).dataset.mode === "relative", first)
      await page.waitForFunction(() => [...document.querySelectorAll('[data-slot="relative-time"]')].every(time => time.hasAttribute("aria-describedby")))
    },
  },
  { name: "hover shows the full date", run: async (page) => { await page.hover(first); await page.waitForSelector(open, { state: "visible" }) } },
  { name: "leaving hides it", run: async (page) => { await page.mouse.move(5, 600); await page.waitForSelector(open, { state: "detached" }) } },
])
