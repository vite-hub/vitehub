import { quiet } from "./quiet.mjs"

const copy = "[data-slot=\"code-block\"] [data-slot=\"copy-button\"]"

export default quiet([
  { name: "Tab 1", run: page => page.keyboard.press("Tab") },
  { name: "a click copies the code", run: async (page) => {
    await page.context().grantPermissions(["clipboard-write"])
    await (await page.context().newCDPSession(page)).send("Emulation.setFocusEmulationEnabled", { enabled: true })
    await page.evaluate(() => {
      const write = navigator.clipboard.writeText.bind(navigator.clipboard)
      navigator.clipboard.writeText = async (text) => {
        await write(text)
        window.written = text
      }
    })
    await page.locator(copy).first().click()
    await page.waitForSelector(`${copy}[data-copied]`)
    await page.waitForFunction(() => [...document.querySelectorAll("[data-slot=\"swap-icon\"]")].every(icon => icon.children.length === 1))
    if (!(await page.evaluate(() => window.written))) throw new Error("the clipboard got no code")
  } },
])
