import { untilQuiet } from "./markdown-quiet.mjs"

export const ready = async (page) => {
  await page.waitForSelector("[data-slot=\"markdown\"] h2")
  await untilQuiet(page)
}

export default [1, 2].map(turn => ({ name: `Tab ${turn}`, run: page => page.keyboard.press("Tab") }))
