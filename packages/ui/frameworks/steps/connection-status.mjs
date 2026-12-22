import { quiet } from "./quiet.mjs"

const live = '[data-slot="connection-status"]:nth-of-type(4)'
const toggle = '[data-slot="example-connection-status"] > [data-slot="button"]'
const shows = (page, state, label) => page.waitForFunction(([selector, expected, text]) => {
  const root = document.querySelector(selector)
  return root.dataset.status === expected && root.querySelector('[data-slot="connection-status-label"]').textContent === text
}, [live, state, label])

export default quiet([
  { name: "a lost connection still shows connected", run: async (page) => { await page.click(toggle); await page.waitForTimeout(500); await shows(page, "connected", "Connected") } },
  { name: "after the delay it shows reconnecting", run: page => shows(page, "reconnecting", "Reconnecting") },
  { name: "a new connection shows connected", run: async (page) => { await page.click(toggle); await shows(page, "connected", "Connected") } },
  { name: "a short loss shows nothing", run: async (page) => { await page.click(toggle); await page.waitForTimeout(300); await page.click(toggle); await page.waitForTimeout(1_700); await shows(page, "connected", "Connected") } },
])
