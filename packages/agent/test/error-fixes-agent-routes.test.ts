import { expect, it } from "vitest"

import { isAgentTypeDiagnostic } from "../src/agent-diagnostics.ts"
import { agentHostRoutes } from "../src/host-routes-vite.ts"

import { runConversationsExportCli } from "../src/internal/conversations-cli.ts"

import { processAgentHost } from "../src/process-host-vite.ts"

import { createAgentConsoleDelivery } from "../src/server/console-delivery.ts"

import { agentTriggerTask } from "../src/trigger-runtime.ts"

it("reports Console delivery without a token with a code and a fix", () => {
  expect(() => createAgentConsoleDelivery({ url: "https://console.example" })).toThrow(expect.objectContaining({
    code: "AGENT_CONSOLE_DELIVERY_INCOMPLETE",
    message: "Console delivery requires both url and token.",
    fix: expect.stringContaining("createAgentConsoleDelivery({ url, token })"),
  }))
})

it("reports an undeclared trigger task with a code and a fix", () => {
  const error = (() => {
    try { agentTriggerTask({ id: "github.review", tasks: {} }, "fix") }
    catch (caught) { return caught }
  })()
  expect(error).toMatchObject({
    code: "AGENT_TRIGGER_TASK_UNKNOWN",
    message: "[vitehub] Task \"fix\" is not declared by trigger \"github.review\".",
    fix: expect.stringContaining("`tasks`"),
  })
  // A trigger error keeps the input-error status that the TypeError had.
  expect(isAgentTypeDiagnostic(error)).toBe(true)
})

it("reports a relative processAgentHost() drain route with a code and a fix", async () => {
  const plugin = processAgentHost({ entry: "server/host.ts", drainRoute: "api/drain" })
  await expect((plugin.config as (config: object) => Promise<unknown>)({ root: "/tmp/vitehub-process-host-check" })).rejects.toMatchObject({
    code: "AGENT_PROCESS_HOST_DRAIN_ROUTE_INVALID",
    fix: expect.stringContaining("processAgentHost({ drainRoute })"),
  })
})

it("reports an agentHostRoutes() export that is not an identifier with a code and a fix", async () => {
  const plugin = agentHostRoutes({ entry: "server/host.ts", health: "not-valid" })
  await expect((plugin.config as (config: object) => Promise<unknown>)({ root: "/tmp/vitehub-host-routes-check" })).rejects.toMatchObject({
    code: "AGENT_HOST_ROUTE_EXPORT_NAME_INVALID",
    fix: expect.stringContaining("agentHostRoutes("),
  })
})

it("prints the fix of a bad vitehub agent conversations export option", async () => {
  const stderr: string[] = []
  const code = await runConversationsExportCli(["support", "telegram", "telegram:456", "--format", "xml"], {
    cwd: "/tmp",
    env: {},
    rootDir: "/tmp",
    stderr: { write: chunk => stderr.push(String(chunk)) },
    stdout: { write: () => undefined },
  })
  expect(code).toBe(1)
  expect(stderr.join("")).toContain("--format must be markdown or json.\nFix: Pass the Agent, the Channel, and the thread to `vitehub agent conversations export")
})
