import { quiet } from "./quiet.mjs"

const root = '[data-slot="filter-search"]'
const input = '[data-slot="filter-search-input"]'
const shown = (page, text) => page.waitForFunction(value => document.querySelector('[data-slot="example-filter-search-shown"]').textContent === value, text)
const status = (page, text) => page.waitForFunction(value => document.querySelector('[data-slot="filter-search-status"]').textContent === value, text)

const hold = page => page.evaluate(() => {
  const { clearTimeout: clear, setTimeout: wait } = window
  const held = new Map()
  window.setTimeout = (run, delay, ...rest) => {
    if (delay !== 800) return wait(run, delay, ...rest)
    const id = wait(() => {}, 0)
    held.set(id, run)
    return id
  }
  window.clearTimeout = (id) => {
    held.delete(id)
    clear(id)
  }
  window.answer = () => {
    const runs = [...held.values()]
    held.clear()
    for (const run of runs) run()
  }
})
const answer = page => page.evaluate(() => window.answer())

export default quiet([
  { name: "Tab moves focus to the input", run: async (page) => { await hold(page); await page.keyboard.press("Tab") } },
  { name: "typing shows the clear button", run: async (page) => { await page.keyboard.type("suppliers except vak"); await page.waitForSelector('[data-slot="filter-search-clear"]') } },
  { name: "Enter starts the search", run: async (page) => { await page.keyboard.press("Enter"); await page.waitForSelector(`${root}[data-loading] ${input}[aria-busy="true"]`); await status(page, "Thinking") } },
  { name: "the result arrives", run: async (page) => { await answer(page); await status(page, "Ready"); await shown(page, "Acme, Nordic Parts") } },
  { name: "Tab moves focus to the clear button", run: page => page.keyboard.press("Tab") },
  { name: "Enter on the clear button clears the search", run: async (page) => { await page.keyboard.press("Enter"); await page.waitForSelector(`${root}[data-empty]`); await shown(page, "Acme, Nordic Parts, Vakuum AG") } },
  { name: "a search that fails shows the error and Retry", run: async (page) => { await page.focus(input); await page.keyboard.type("error"); await page.keyboard.press("Enter"); await status(page, "Thinking"); await answer(page); await page.waitForSelector(`${input}[aria-invalid="true"][aria-describedby]`); await status(page, "The gateway timed out. Try again.") } },
  { name: "Retry by keyboard searches again and moves focus to the input", run: async (page) => { await page.keyboard.press("Tab"); await page.keyboard.press("Tab"); await page.keyboard.press("Enter"); await page.waitForSelector(`${root}[data-loading]`); await page.waitForFunction(selector => document.activeElement === document.querySelector(selector), input) } },
  { name: "typing during a search stops it", run: async (page) => { await page.keyboard.type("s"); await page.waitForSelector(`${root}:not([data-loading])`); await status(page, "") } },
  { name: "Escape clears the text", run: async (page) => { await page.keyboard.press("Escape"); await page.waitForSelector(`${root}[data-empty]`) } },
])
