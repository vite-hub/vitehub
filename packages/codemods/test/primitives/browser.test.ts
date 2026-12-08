import { describe, expect, it } from "vitest"

import { runCodemod } from "../../src/index.ts"
import { planRenames } from "../../src/primitives/index.ts"

import { renames } from "@vite-hub/internal/renames"

import { scratchApps } from "./helpers.ts"

const createApp = scratchApps("browser")

describe("primitives: browser", () => {
  it("reports the Browser table", async () => {
    const cwd = await createApp({
      "server/browsers/page.ts": [
        "import { defineBrowser, runBrowserAction } from \"vite-hub/browser\"",
        "export default defineBrowser({ handler: async (input, { browser }) => browser.run(\"pdf\", input) })",
        "export const old = () => runBrowserAction(\"pdf\", \"https://example.com\")",
        "",
      ].join("\n"),
      "server/browsers/alias.ts": "import { defineBrowser } from \"vite-hub/browser\"\nexport default defineBrowser({ async handler(input, context) { return await context.browser.run(\"pdf\", input) } })\n",
      "server/browsers/renamed.ts": "import { defineBrowser } from \"vite-hub/browser\"\nexport default defineBrowser({ run: async (input, { browser }) => browser.run(\"pdf\", input) })\n",
      "server/api/run.ts": "import { runBrowser, runBrowserContent } from \"vite-hub/browser\"\nexport const a = () => runBrowser(\"page\", {})\nexport const b = () => runBrowserContent(\"https://example.com\")\n",
      "server/api/unrelated.ts": "import { useBrowser } from \"vite-hub/browser\"\nexport const go = (browser: { run(): void }) => browser.run()\nexport const shot = () => useBrowser().pdf(\"https://example.com\")\n",
    })
    const run = await runCodemod("primitives", { cwd, dryRun: true })
    const messages = run.result.followUps.map(followUp => followUp.message).join("\n")
    expect(messages).toContain("`runBrowserAction` no longer exists in `vite-hub/browser`")
    expect(messages).toContain("useBrowser(name).run(input)")
    expect(messages).toContain("useBrowser().content(url)")
    expect(run.result.followUps.filter(followUp => followUp.message.includes("`browser.run()` no longer exists in `vite-hub/browser`")).map(followUp => followUp.file).sort()).toEqual(["server/browsers/alias.ts", "server/browsers/page.ts", "server/browsers/renamed.ts"])
  })

  it("renames handler to run in Browser Definitions", () => {
    const code = [
      "import { defineBrowser } from \"vite-hub/browser\"",
      "export const a = defineBrowser({ async handler(input) { return input } })",
      "export const b = defineBrowser({ handler: async input => input })",
      "",
    ].join("\n")
    expect(planRenames("a.ts", code, renames)?.after).toBe([
      "import { defineBrowser } from \"vite-hub/browser\"",
      "export const a = defineBrowser({ async run(input) { return input } })",
      "export const b = defineBrowser({ run: async input => input })",
      "",
    ].join("\n"))
  })

  it("rewrites a number idleTimeout in a Browser driver call", () => {
    const code = [
      "import { createBrowser } from \"vite-hub/browser\"",
      "export const open = (driver) => driver.open({ idleTimeout: 120000 })",
      "",
    ].join("\n")
    expect(planRenames("a.ts", code, renames)?.after).toBe([
      "import { createBrowser } from \"vite-hub/browser\"",
      "export const open = (driver) => driver.open({ idleTimeout: \"2m\" })",
      "",
    ].join("\n"))
  })

  it("lists the provider to driver rename of the session info", () => {
    expect(renames).toContainEqual(expect.objectContaining({ kind: "renamed-result-field", module: "browser", from: "provider", to: "driver" }))
  })
})
