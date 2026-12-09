import { defineBrowser } from "vite-hub/browser"

export default defineBrowser({
  run: async (input: { url: string }, { browser }) => {
    const [error, session] = await browser.open()
    if (error) throw error
    await session.page.goto(input.url)
    const image = await session.page.screenshot()
    return { image, title: input.url }
  },
})
