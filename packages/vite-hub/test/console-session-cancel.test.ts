// @vitest-environment happy-dom
import { enableAutoUnmount, mount } from "@vue/test-utils"
import { afterEach, describe, expect, it, vi } from "vitest"
import type { DefineComponent } from "vue"

import { operationRpcRequest, operationRpcResponse } from "../../internal/test-utils/operation-rpc.ts"
import Cancel from "../src/console/runtime/components/console-session-cancel.vue"

enableAutoUnmount(afterEach)
afterEach(() => vi.unstubAllGlobals())

describe("Console stale execution abort", () => {
  it.each([
    { delivery: "local", notEnforcedBy: "run", notice: "Local abort requested, not enforced by run" },
    { delivery: "local", notice: "Local abort requested; completion not confirmed" },
    { notice: "Journal is terminal; no local execution received an abort" },
  ])("keeps terminal abort usable after an earlier cancellation and reports $notice", async ({ notice, ...result }) => {
    const id = "team/stale"
    const calls: ReturnType<typeof operationRpcRequest>[] = []
    vi.stubGlobal("fetch", async (_url: string, init: RequestInit) => {
      calls.push(operationRpcRequest(init.body))
      return operationRpcResponse(init.body, { ok: true, value: { id, outcome: "terminal", status: "failed", ...result } })
    })
    const props = { apiBase: "/_vitehub/api/invocations", cancelRequested: true, id, terminal: false }
    const wrapper = mount<typeof Cancel, DefineComponent<typeof props>>(Cancel, {
      global: { stubs: { Icon: true, ConsoleTooltip: { template: "<slot />" } } },
      props,
    })
    const button = wrapper.get("button")
    expect(button.attributes("disabled")).toBeDefined()
    expect(button.attributes("aria-label")).toBe("Cancel requested")

    await wrapper.setProps({ terminal: true })
    expect(button.attributes("disabled")).toBeUndefined()
    expect(button.attributes("aria-label")).toBe("Abort stale execution")
    await button.trigger("click")
    expect(button.attributes("disabled")).toBeDefined()
    expect(button.attributes("aria-busy")).toBe("true")

    await vi.waitFor(() => expect(wrapper.emitted("cancelled")).toEqual([[id]]))
    expect(calls).toEqual([{ operation: "invocations.cancel", input: { id } }])
    expect(wrapper.get('[role="status"]').text()).toBe(notice)
    expect(button.attributes("disabled")).toBeUndefined()
  })
})
