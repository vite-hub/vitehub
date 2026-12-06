import { describe, expect, it } from "vitest"

import { workspaceErrorDiagnostics } from "../src/error-diagnostics.ts"

describe("WORKSPACE_R0026 fix", () => {
  const { fix } = workspaceErrorDiagnostics.WORKSPACE_R0026({ message: "rebase is not supported" })

  it("names the Store ids that support rebase", () => {
    expect(fix).toContain("`github` or `cloudflare`")
  })

  it("does not name the old Store id", () => {
    expect(fix).not.toContain("cloudflare-artifacts")
  })
})
