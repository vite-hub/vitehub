import { describe, expect, it, vi } from "vitest"
import { runRuleFixture } from "vite-doctor/testkit"

import { noRemovedApis } from "../../src/doctor/rules/integrations.ts"
import { doctorTestTimeout, lines } from "../doctor-helpers.ts"

vi.setConfig({ testTimeout: doctorTestTimeout })

describe("vitehub/no-removed-apis: browser", () => {
  it("reports the Browser rename table", async () => {
    const files = {
      "server/browsers/page.ts": lines(
        "import { defineBrowser, runBrowserAction } from \"vite-hub/browser\"",
        "export default defineBrowser({",
        "  handler: async (input, { browser }) => browser.run(\"screenshot\", input),",
        "})",
        "export const old = () => runBrowserAction(\"pdf\", \"https://example.com\")",
      ),
      "server/api/other.ts": "export const go = (browser: { run(): void }) => browser.run()\n",
      "server/api/unrelated.ts": lines(
        "import { useBrowser } from \"vite-hub/browser\"",
        "export const go = (browser: { run(): void }) => browser.run()",
        "export const shot = () => useBrowser().screenshot(\"https://example.com\")",
      ),
      "server/browsers/alias.ts": lines(
        "import { defineBrowser } from \"vite-hub/browser\"",
        "export default defineBrowser({",
        "  handler: async (input, { browser: tab }) => tab.run(\"pdf\", input),",
        "})",
      ),
      "server/browsers/context.ts": lines(
        "import { defineBrowser } from \"vite-hub/browser\"",
        "export default defineBrowser({",
        "  async handler(input, context) {",
        "    return await context.browser.run(\"pdf\", input)",
        "  },",
        "})",
      ),
      "server/browsers/renamed.ts": lines(
        "import { defineBrowser } from \"vite-hub/browser\"",
        "export default defineBrowser({",
        "  run: async (input, { browser }) => browser.run(\"pdf\", input),",
        "})",
      ),
      "server/api/run.ts": lines(
        "import { createBrowser, runBrowser } from \"vite-hub/browser\"",
        "import { localBrowser } from \"vite-hub/browser/drivers/local\"",
        "export const a = () => runBrowser(\"page\", {})",
        "export const a = async () => {",
        "  const browser = createBrowser({ driver: localBrowser() })",
        "  const opened = await browser.open()",
        "  const [, session] = await browser.open()",
        "  if (await session.handoff({ audience: \"worker\" })) return null",
        "  return [opened, session]",
        "}",
      ),
      "server/api/driver.ts": lines(
        "import { cloudflareBrowser } from \"vite-hub/browser/drivers/cloudflare\"",
        "export const driver = cloudflareBrowser({ engine: \"chromium\" })",
      ),
      "server/api/legacy.ts": lines(
        "import { createBrowser } from \"vite-hub/browser\"",
        "import { localBrowser } from \"vite-hub/browser/providers/local\"",
        "export const client = createBrowser({ provider: localBrowser() })",
      ),
      "server/api/durations.ts": lines(
        "import { createBrowser } from \"vite-hub/browser\"",
        "import { localBrowser } from \"vite-hub/browser/drivers/local\"",
        "const browser = createBrowser({ driver: localBrowser({ startupTimeout: 15000 }) })",
        "export const share = async () => {",
        "  const session = await browser.open()",
        "  return await session.handoff({ audience: \"worker\", mode: \"live\", ttl: 60000 })",
        "}",
      ),
    }
    const result = await runRuleFixture({ rule: noRemovedApis, framework: "vite", files })
    const text = JSON.stringify(result.diagnostics)
    expect(text).toContain("`runBrowserAction()` no longer exists in `vite-hub/browser`")
    expect(text).toContain("`browser.run()` no longer exists in `vite-hub/browser`")
    expect(text).toContain("useBrowser().screenshot(url)")
    expect(text).toContain("require: [\\\"liveHandoff\\\"]")
    expect(text).toContain("`localBrowser()` no longer exists in `vite-hub/browser/providers/local`")
    expect(text).toContain("`vite-hub/browser/drivers/local`")
    expect(text).toContain("`createBrowser()` no longer reads `provider`")
    expect(text).toContain("Write `\\\"15s\\\"` instead of `15000`")
    expect(text).toContain("Write `\\\"1m\\\"` instead of `60000`")
    const removedRun = result.diagnostics.map(diagnostic => JSON.stringify(diagnostic)).filter(message => message.includes("`browser.run()` no longer exists"))
    expect(removedRun.some(message => message.includes("other.ts") || message.includes("unrelated.ts"))).toBe(false)
    expect(text).toContain("`runBrowser()` no longer exists in `vite-hub/browser`")
    expect(text).toContain("useBrowser(name).run(input)")
    expect(text).toContain("`browser.open()` of `vite-hub/browser` returns `[error, data]`")
    expect(text).toContain("`session.handoff()` of `vite-hub/browser` returns `[error, data]`")
    expect(["page.ts", "alias.ts", "context.ts", "renamed.ts"].every(file => removedRun.some(message => message.includes(file)))).toBe(true)
  })

  it("reports a number idleTimeout on a Browser driver call", async () => {
    const files = {
      "server/api/open.ts": lines(
        "import { createBrowser } from \"vite-hub/browser\"",
        "export const a = (driver: { open(options: object): unknown }) => driver.open({ idleTimeout: 120000 })",
      ),
    }
    const text = JSON.stringify((await runRuleFixture({ rule: noRemovedApis, framework: "vite", files })).diagnostics)
    expect(text).toContain("`driver.open()` no longer takes the number 120000")
  })
})
