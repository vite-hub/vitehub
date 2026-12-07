import { describe, expect, it } from "vitest"

import { browserErrorDiagnostics } from "../src/error-diagnostics.ts"

describe("BROWSER_ATTACH_TIMEOUT fix", () => {
  const diagnostic = browserErrorDiagnostics.BROWSER_ATTACH_TIMEOUT({ timeoutMs: 30_000 })

  it("names the Chrome sandbox failure and says that a retry does not fix it", () => {
    expect(diagnostic.fix).toContain("No usable sandbox!")
    expect(diagnostic.fix).toContain("retrying does not fix the sandbox failure")
  })

  it("offers the sandbox-off run only for trusted pages and hosted Browser Run for untrusted ones", () => {
    expect(diagnostic.fix).toContain("`browser: { remote: true }` to use hosted Browser Run for untrusted pages")
    expect(diagnostic.fix).toMatch(/Only for trusted test pages in a trusted local setup, run `CI=1 wrangler dev`/)
  })

  it("keeps the first download advice for a Wrangler that only prints the download line", () => {
    expect(diagnostic.fix).toContain("If Wrangler only prints `Downloading browser...`, retry after `downloaded browser`")
  })
})
