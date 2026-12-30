import { rendered } from "./pierre.mjs"

export const ready = rendered("file-tree", "[role=\"tree\"]")

const tree = page => page.locator("[data-slot=\"file-tree\"]")
const shows = (page, path) => page.waitForFunction(text => document.querySelector("[data-slot=\"example-file-tree-selection\"]").textContent === text, path, { timeout: 5000 })

export default [
  { name: "focus the tree", run: page => tree(page).locator("[role=\"treeitem\"]").first().focus() },
  { name: "ArrowDown", run: page => page.keyboard.press("ArrowDown") },
  { name: "End", run: page => page.keyboard.press("End") },
  { name: "Enter selects the focused file", run: async (page) => {
    await page.keyboard.press("Enter")
    await shows(page, "README.md")
  } },
  { name: "search", run: async (page) => {
    await tree(page).locator("[data-file-tree-search-input]").fill("chat")
    await page.waitForFunction(() => document.querySelector("[data-slot=\"file-tree\"]").shadowRoot.querySelectorAll("[role=\"treeitem\"]").length < 7, undefined, { timeout: 5000 })
  } },
  { name: "click a file", run: async (page) => {
    await tree(page).locator("[role=\"treeitem\"]").last().click()
    await shows(page, "server/api/chat.post.ts")
  } },
]
