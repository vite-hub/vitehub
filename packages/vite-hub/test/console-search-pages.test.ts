import { readFileSync } from "node:fs"
import { describe, expect, it } from "vitest"

const runtime = new URL("../src/console/runtime/", import.meta.url)
const read = (path: string) => readFileSync(new URL(path, runtime), "utf8")

describe("Console search on every app page", () => {
  it("mounts the search palette in each app page of the router", () => {
    const pages = [...read("client/main.js").matchAll(/components\/(console-[a-z-]+)\.vue/g)]
      .map(match => match[1]!)
      .filter(name => !name.startsWith("console-account-") && name !== "console-mcp-client" && name !== "console-icon")
    expect(pages).toContain("console-app-settings")
    expect(pages.filter(name => !read(`components/${name}.vue`).includes("<ConsoleSearch"))).toEqual([])
  })
})
