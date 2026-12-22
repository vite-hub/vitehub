import { quiet } from "./quiet.mjs"

const live = '[data-slot="sync-status"]:nth-of-type(6)'
const next = (status, label) => ({
  name: `the status changes to ${status}`,
  run: async (page) => {
    await page.click('[data-slot="example-sync-status"] > [data-slot="button"]')
    await page.waitForSelector(`${live}[data-status="${status}"] [data-slot="sync-status-indicator"][data-status="${status}"]`)
    await page.waitForFunction(([selector, text]) => document.querySelector(`${selector} [data-slot="sync-status-label"]`).textContent === text, [live, label])
  },
})

export default quiet([next("synchronized", "Saved"), next("error", "Not saved"), next("loading", "Loading"), next("synchronizing", "Saving")])
