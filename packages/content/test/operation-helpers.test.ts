import { describe, expect, it } from "vitest"

import { metadata, trusted } from "../src/operation-helpers.ts"

import type { OperationRunContext } from "@vite-hub/internal/operations"

function context(caller: OperationRunContext["caller"], surface?: "cli" | "console" | "mcp"): OperationRunContext {
  return { app: { access: { mode: "local" }, development: true, ...(surface ? { surface } : {}) }, caller } as unknown as OperationRunContext
}

describe("content operation helpers", () => {
  it.each([
    ["http", "cli", "cli"],
    ["ui", "console", "console"],
    ["mcp", "mcp", "mcp"],
    ["agent", undefined, "agent"],
  ] as const)("records the %s caller on the %s surface as %s", (caller, surface, source) => {
    expect(metadata(context(caller, surface))).toMatchObject({ source })
  })

  it("trusts only a CLI call in local development", () => {
    expect(trusted(context("http", "cli"))).toBe(true)
    expect(trusted(context("http", "console"))).toBe(false)
    expect(trusted(context("http"))).toBe(false)
  })
})
