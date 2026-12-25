import { quiet } from "./quiet.mjs"
import { untilQuiet } from "./markdown-quiet.mjs"

const next = "[data-slot=\"example-next\"]"
const count = 7

export const ready = async (page) => {
  await page.waitForSelector("[data-slot=\"example-stream\"]")
  await untilQuiet(page)
}

export default quiet([
  ...Array.from({ length: count }, (_, index) => ({
    name: `chunk ${index + 1}`,
    run: async (page) => {
      await page.click(next)
      await page.waitForSelector(`[data-slot="example-count"]:text-is("Chunk ${index + 1} of ${count}")`)
      await untilQuiet(page)
    },
  })),
  { name: "the same text, not streamed", run: async (page) => {
    await page.click("[data-slot=\"example-whole\"]")
    await page.waitForSelector("[data-slot=\"example-final\"]")
    await untilQuiet(page)
  } },
])
