import { describe, expect, it } from "vitest"

import { runCodemod } from "../../src/index.ts"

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
      "server/api/unrelated.ts": "import { useBrowser } from \"vite-hub/browser\"\nexport const go = (browser: { run(): void }) => browser.run()\nexport const shot = () => useBrowser().pdf(\"https://example.com\")\n",
    })
    const run = await runCodemod("primitives", { cwd, dryRun: true })
    const messages = run.result.followUps.map(followUp => followUp.message).join("\n")
    expect(messages).toContain("`runBrowserAction` no longer exists in `vite-hub/browser`")
    expect(run.result.followUps.filter(followUp => followUp.message.includes("`browser.run()` no longer exists in `vite-hub/browser`")).map(followUp => followUp.file).sort()).toEqual(["server/browsers/alias.ts", "server/browsers/page.ts"])
  })
})
