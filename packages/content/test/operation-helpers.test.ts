import { describe, expect, it } from "vitest"

import { operationInputJsonSchema } from "@vite-hub/internal/operations"
import * as v from "valibot"

import { defineContentOperation, metadata, text, trusted } from "../src/operation-helpers.ts"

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

describe("defineContentOperation", () => {
  const operation = defineContentOperation({
    description: "Echo.",
    input: v.strictObject({ name: text }),
    kind: "read",
    name: "content.echo",
    run: input => input,
    section: "content",
  })

  it("adds an optional tenant to the input and keeps the input strict", () => {
    expect(Object.keys(operationInputJsonSchema(operation).properties as object)).toEqual(["name", "tenant"])
    expect(operation.input["~standard"].validate({ name: "a", tenant: "b" })).toMatchObject({ value: { name: "a", tenant: "b" } })
    expect(operation.input["~standard"].validate({ name: "a", other: 1 })).toHaveProperty("issues")
  })

  it("does not hand the tenant to the operation body", async () => {
    const run = Reflect.get(operation, "run") as (input: object, ctx: object) => Promise<unknown>
    expect(await run({ name: "a" }, { app: {}, caller: "http" })).toEqual({ name: "a" })
  })
})
