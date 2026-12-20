import { readFileSync } from "node:fs"
import { describe, expect, it } from "vitest"

const runtime = new URL("../src/console/runtime/", import.meta.url)
const read = (path: string) => readFileSync(new URL(path, runtime), "utf8")

describe("Console search on every app page", () => {
  it("mounts the search palette in each app page of the router", () => {
    // The Usage route also preloads a child view. Only the page loaders own the search palette.
    const pages = [...read("client/main.js").matchAll(/const Console\w+\s*=\s*\(\)\s*=>\s*import\(["']\.\.\/components\/(console-[a-z-]+)\.vue/g)]
      .map(match => match[1]!)
    expect(pages).toContain("console-app")
    expect(pages).toContain("console-app-settings")
    expect(pages.filter(name => !read(`components/${name}.vue`).includes("<ConsoleSearch"))).toEqual([])
  })
})
