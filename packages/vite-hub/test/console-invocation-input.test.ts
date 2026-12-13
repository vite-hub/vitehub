import { afterEach, describe, expect, it, vi } from "vitest"
import { effectScope, reactive } from "vue"
import { cancelConsoleInvocation, deleteConsoleInvocation, startConsoleAgentInvocation, useConsoleInvocationTarget } from "../src/console/runtime/client/invocation.ts"
import * as client from "../src/console/runtime/client/request.ts"
import { stubConsoleRpc } from "./support/console-fetch.ts"

afterEach(() => vi.restoreAllMocks())

describe("Console invocation input", () => {
  it("keeps the Agent, route, and profile selected when image uploads begin", async () => {
    let complete: (value: unknown) => void = () => {}
    const uploaded = new Promise<unknown>(resolve => { complete = resolve })
    const request = vi.spyOn(client, "requestConsole")
    const calls = stubConsoleRpc({ ok: true, value: uploaded })
    const target = { agent: "first", base: "/first/_vitehub/api/agents", invokerProfileId: "reader" }
    const started = startConsoleAgentInvocation(target, { text: "Explain this image", files: [{ type: "file", mediaType: "image/png", url: "data:image/png;base64,aQ==" }] })
    target.agent = "second"
    target.base = "/second/_vitehub/api/agents"
    target.invokerProfileId = "administrator"
    complete({ id: "invocation" })
    expect(await started).toEqual({ agent: "first", id: "invocation" })
    expect(request.mock.calls[0]?.[0]).toBe("/first/_vitehub/api/agents/first/invocations")
    expect(calls).toEqual([{ operation: "agents.invoke", input: {
      agent: "first", agentRoute: "encoded", files: [{ url: "data:image/png;base64,aQ==", filename: "image" }], invokerProfileId: "reader", prompt: "Explain this image",
    } }])
  })

  it.each([
    [".", "~002e"],
    ["..", "~002e002e"],
    ["team/support", "~007400650061006d002f0073007500700070006f00720074"],
  ])("starts Agent %j through one canonical route segment", async (agent, segment) => {
    const calls = stubConsoleRpc({ ok: true, value: { id: "invocation" } })
    await expect(startConsoleAgentInvocation({ agent, base: "/_vitehub/api/agents" }, { text: "Review" }))
      .resolves.toEqual({ agent, id: "invocation" })
    const path = `/_vitehub/api/agents/${segment}/invocations`
    expect(calls).toEqual([{ operation: "agents.invoke", input: { agent: segment, agentRoute: "encoded", prompt: "Review" } }])
    expect(new URL(path, "https://console.test").pathname).toBe(path)
  })

  it.each(["agent", "base", "invokerProfileId"] as const)("invalidates a pending result when %s changes away and back", (field) => {
    const scope = effectScope()
    try {
      scope.run(() => {
        const target = reactive({ agent: "first", base: "/agents", invokerProfileId: "reader" })
        const capture = useConsoleInvocationTarget(() => target)
        const pending = capture()
        expect(pending.isCurrent()).toBe(true)
        const initial = target[field]
        target[field] = "other"
        target[field] = initial
        expect(pending.isCurrent()).toBe(false)
        expect(capture().isCurrent()).toBe(true)
      })
    } finally {
      scope.stop()
    }
  })

  it.each([
    { outcome: "requested", delivery: "journal", status: "running" },
    { outcome: "terminal", delivery: "local", status: "failed", notEnforcedBy: "run" },
    { outcome: "terminal", status: "completed" },
  ])("preserves cancellation delivery and terminal state for $outcome", async result => {
    const calls = stubConsoleRpc({ ok: true, value: { id: "team/run", ...result } })
    await expect(cancelConsoleInvocation("/_vitehub/api/invocations", "team/run")).resolves.toEqual(result)
    expect(calls).toEqual([{ operation: "invocations.cancel", input: { id: "team/run" } }])
  })

  it("deletes an invocation through the invocation operation", async () => {
    const calls = stubConsoleRpc({ ok: true, value: { id: "team/run", outcome: "deleted" } })
    await deleteConsoleInvocation("/_vitehub/api/invocations", "team/run")
    expect(calls).toEqual([{ operation: "invocations.delete", input: { id: "team/run" } }])
  })

  it("does not start an invocation when an upload fails", async () => {
    const calls = stubConsoleRpc({ ok: false, code: "STORAGE_ERROR", message: "Storage unavailable", status: 500 })
    await expect(startConsoleAgentInvocation({ agent: "first", base: "/_vitehub/api/agents" }, { text: "", files: [{ type: "file", mediaType: "image/png", url: "data:image/png;base64,aQ==" }] })).rejects.toThrow("Storage unavailable")
    expect(calls).toHaveLength(1)
  })
})
