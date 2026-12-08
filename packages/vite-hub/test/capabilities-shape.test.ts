import { inspectCapabilities } from "@vite-hub/runtime/capabilities"
import { describe, expect, it } from "vitest"
import { useChannel } from "vite-hub/channels/server"
import { email } from "vite-hub/email"
import { useQueue } from "vite-hub/queue"
import { useRealtime } from "vite-hub/realtime/server"
import { useWorkflow } from "vite-hub/workflow"
import { useWorkspace } from "vite-hub/workspace"

const channelName: string = "support"

const handles: Array<[string, () => object]> = [
  ["queue", () => Reflect.apply(useQueue, undefined, ["jobs"]).capabilities],
  ["workflow", () => useWorkflow("reminder").capabilities],
  ["realtime", () => useRealtime("docs").capabilities],
  ["email", () => email.capabilities],
  ["channels", () => useChannel(channelName).capabilities],
  ["workspace", () => useWorkspace("docs", { mode: "write" }).capabilities],
]

describe("capabilities on a handle with no driver configured", () => {
  it.each(handles)("%s reads without a throw and gives a reason for each false flag", (_name, read) => {
    const capabilities = read()
    const report = inspectCapabilities(capabilities)
    expect(report).toBeDefined()
    const missing = Object.entries(report?.flags ?? {}).filter(([key, value]) => value === false && !report?.reasons[key])
    expect(missing).toEqual([])
  })
})
