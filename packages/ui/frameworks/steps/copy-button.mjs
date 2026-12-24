import { quiet } from "./quiet.mjs"

const button = position => `[data-slot="copy-button"]:nth-of-type(${position})`
const said = (page, text) => page.waitForFunction(expected => document.querySelector('[data-slot="live-announcer"]')?.textContent === expected, text)
const swapped = page => page.waitForFunction(() => [...document.querySelectorAll('[data-slot="swap-icon"]')].every(icon => icon.children.length === 1))
const clipboard = async (page, expected) => {
  const text = await page.evaluate(() => window.written)
  if (text !== expected) throw new Error(`the clipboard got "${text}", not "${expected}"`)
}
const prepare = async (page) => {
  await page.context().grantPermissions(["clipboard-write"])
  await (await page.context().newCDPSession(page)).send("Emulation.setFocusEmulationEnabled", { enabled: true })
  await page.evaluate(() => {
    const write = navigator.clipboard.writeText.bind(navigator.clipboard)
    navigator.clipboard.writeText = async (text) => {
      await write(text)
      window.written = text
    }
  })
}

export default quiet([
  { name: "Tab to the first button", run: async page => { await prepare(page); await page.keyboard.press("Tab") } },
  { name: "Enter copies the value", run: async page => { await page.keyboard.press("Enter"); await page.waitForSelector(`${button(1)}[data-copied]`); await said(page, "Copied"); await swapped(page); await clipboard(page, "pnpm add @vite-hub/ui") } },
  { name: "the copied state ends", run: async page => { await page.waitForSelector(`${button(1)}:not([data-copied])`); await said(page, ""); await swapped(page) } },
  { name: "a click copies and changes the label", run: async page => { await page.click(button(3)); await page.waitForSelector(`${button(3)}[data-copied]`); await said(page, "Copied"); await page.waitForFunction(selector => document.querySelector(selector).textContent.includes("Copied"), button(3)); await swapped(page); await clipboard(page, "vitehub deploy") } },
  { name: "a refused copy says it failed", run: async page => {
    await page.evaluate(() => {
      navigator.clipboard.writeText = () => Promise.reject(new Error("refused"))
      document.execCommand = () => false
    })
    await page.click(button(2))
    await said(page, "Copy failed")
    await swapped(page)
    await clipboard(page, "vitehub deploy")
  } },
  { name: "the failed message ends", run: async page => { await said(page, ""); await page.waitForSelector('[data-slot="copy-button"][data-copied]', { state: "detached" }) } },
])
