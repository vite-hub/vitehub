import { describe, expect, it } from "vitest"

import { agentInvocationSnapshotFromWorkflow } from "../src/invocation/workflow-binding.ts"

describe("agentInvocationSnapshotFromWorkflow", () => {
  it.each([
    ["queued", "pending"],
    ["running", "running"],
    ["waiting", "running"],
    ["paused", "running"],
    ["completed", "completed"],
    ["failed", "failed"],
    ["cancelled", "cancelled"],
  ] as const)("maps the run status %s to %s", (status, expected) => {
    expect(agentInvocationSnapshotFromWorkflow({ driver: "inline", id: "run-1", status })?.status).toBe(expected)
  })

  it("returns no snapshot for an unknown run status", () => {
    expect(agentInvocationSnapshotFromWorkflow({ driver: "inline", id: "run-1", status: "unknown" })).toBeUndefined()
  })
})
