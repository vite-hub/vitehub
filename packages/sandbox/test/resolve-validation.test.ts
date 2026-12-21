import { describe, expect, it } from "vitest"

import { resolveSandbox } from "../src/internal/resolve.ts"
import { probeRuntime } from "./support/sandbox.ts"

const runtime = probeRuntime()

describe("Sandbox definition validation", () => {
  it("rejects requirement args that are not arrays", async () => {
    await expect(resolveSandbox({
      requires: [{ command: "echo", args: "oops" as never }],
      runtime,
    }, {})).rejects.toMatchObject({ code: "SANDBOX_R0059" })
  })

  it("validates a single snapshot of requirement args", async () => {
    let reads = 0
    const requirement = {
      command: "echo",
      get args() {
        reads++
        return reads === 1 ? ["ok"] : "oops"
      },
    }

    await expect(resolveSandbox({ requires: [requirement as never], runtime }, {})).resolves.toBeDefined()
    expect(reads).toBe(1)
  })
})
