import { defineBrowser } from "vite-hub/browser"

export default defineBrowser({
  run: async (input: { url: string }, { browser }) => {
    const [error, image] = await browser.screenshot(input.url)
    if (error) throw error
    return { image, title: input.url }
  },
})
