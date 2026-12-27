const toast = '[data-slot="toast"]'

export default [
  { name: "Tab to the button", run: page => page.keyboard.press("Tab") },
  { name: "Enter shows a toast", run: async page => { await page.keyboard.press("Enter"); await page.waitForSelector(toast, { state: "visible" }) } },
  { name: "close removes it", run: async page => { await page.click('[data-slot="toast-close"]'); await page.waitForSelector(toast, { state: "detached" }) } },
  { name: "click shows a toast", run: async page => { await page.click('[data-slot="example-toast"] > button'); await page.waitForSelector(toast, { state: "visible" }) } },
  { name: "the action removes it", run: async page => { await page.click('[data-slot="toast-action"]'); await page.waitForSelector(toast, { state: "detached" }) } },
]
