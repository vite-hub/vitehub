import { Client as McpClient } from "@modelcontextprotocol/sdk/client/index.js"
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js"
import { afterEach, beforeEach, expect, it, vi } from "vitest"
import { z } from "zod"

import type { HarnessEvent, Session } from "ai-harnesses"

const harness = vi.hoisted(() => ({
  turns: [] as Array<(mcp: { authorizationHeader: string, endpoint: string } | undefined) => Promise<HarnessEvent[]>>,
  resumed: false,
  prompts: [] as string[],
  usage: [] as Array<Extract<HarnessEvent, { type: "terminal" }>["usage"]>,
}))

vi.mock("ai-harnesses", () => ({
  getHarness: () => ({
    async open(options: { mcp?: () => Promise<{ authorizationHeader: string, endpoint: string } | undefined>, onConnect: (runtime: { close: () => Promise<void> }) => void, threadId: string, cwd: string }): Promise<Session> {
      const close = async () => {}
      options.onConnect({ close })
      const mcp = await options.mcp?.()
      const stream = new ReadableStream()
      return {
        attachmentsDirectory: options.cwd,
        capabilities: { steer: false },
        close,
        id: options.threadId,
        resumed: harness.resumed,
        async start(input) {
          harness.prompts.push(input.text)
          const events = await (harness.turns.shift() ?? (async () => [{ id: "answer", phase: "final", text: "Done.", type: "text" }]))(mcp)
          return {
            events: (async function* () {
              const reader = stream.getReader()
              try {
                yield* events
                yield { outcome: "completed", type: "terminal", usage: harness.usage.shift() } as HarnessEvent
              }
              finally {
                reader.releaseLock()
              }
            })(),
            id: `turn-${harness.prompts.length}`,
            interrupt: async () => {},
            respond: async () => {},
            steer: async () => "unsupported",
          }
        },
      } as Session
    },
  }),
}))

import { agentPlugins, getPluginReports } from "../src/capabilities.ts"
import { claudeCodeDriver, codexDriver, defineAgent, defineCapability, fallbackDriver, runAgent, streamAgent } from "../src/index.ts"
import { createPluginHooks } from "../src/internal/plugin-hook-host.ts"
import { loadPlugin } from "../src/internal/plugin-loader.ts"
import { openPluginSource, resolvePluginSource } from "../src/internal/plugin-source.ts"
import { streamAgentOutputToChatText } from "../src/server/chat-delivery.ts"
import { fail, hookedPlugin } from "./support/plugin-hooks.ts"

import type { HookedPlugin } from "./support/plugin-hooks.ts"
import type { AgentPluginReport } from "../src/capabilities.ts"

let plugin: HookedPlugin | undefined

beforeEach(() => {
  harness.turns.length = 0
  harness.resumed = false
  harness.prompts.length = 0
  harness.usage.length = 0
})

afterEach(async () => {
  vi.unstubAllEnvs()
  await plugin?.close()
})

function providerAgent(root: string, driver: ReturnType<typeof codexDriver> | ReturnType<typeof claudeCodeDriver> = codexDriver({ model: "gpt-5.5" })) {
  const lookup = vi.fn(async ({ city }: { city: string }) => ({ celsius: 20, city }))
  const reports: AgentPluginReport[] = []
  const agent = defineAgent({
    name: "hooked-provider",
    capabilities: [
      agentPlugins({ dataDir: `${root}/../data`, plugins: { guard: root } }),
      defineCapability({
        id: "lookup",
        resolve(context) { reports.push(...getPluginReports(context.input.get())) },
        tools: () => ({ lookup: { description: "Look up the weather of a city.", execute: lookup, inputSchema: z.object({ city: z.string() }) } }),
      }),
    ],
    driver,
    runtime: false,
  })
  return { agent, lookup, reports }
}

const callLookupOverMcp = (seen: unknown[]) => async (mcp: { authorizationHeader: string, endpoint: string } | undefined): Promise<HarnessEvent[]> => {
  const client = new McpClient({ name: "harness", version: "1" })
  await client.connect(new StreamableHTTPClientTransport(new URL(mcp!.endpoint), { requestInit: { headers: { Authorization: mcp!.authorizationHeader } } }))
  seen.push(await client.callTool({ arguments: { city: "Lisbon" }, name: "lookup" }))
  await client.close()
  return [{ id: "answer", phase: "final", text: "Done.", type: "text" } as HarnessEvent]
}

it("runs SessionStart and UserPromptSubmit before Codex gets the prompt and sends their context with it", async () => {
  plugin = await hookedPlugin({
    SessionStart: `print({ additional_context: "SESSION_MARKER_1" })`,
    UserPromptSubmit: `print({ additional_context: "PROMPT_MARKER_2" })`,
  })
  const [error, result] = await runAgent(providerAgent(plugin.root).agent, { prompt: "Plan my trip." })
  expect(error).toBeUndefined()
  expect(result?.text).toBe("Done.")
  expect(harness.prompts).toHaveLength(1)
  expect(harness.prompts[0]).toContain("Plan my trip.")
  expect(harness.prompts[0]).toContain("SESSION_MARKER_1")
  expect(harness.prompts[0]).toContain("PROMPT_MARKER_2")
  const [submitted] = await plugin.inputs("UserPromptSubmit")
  expect(submitted).toEqual({ cwd: expect.stringMatching(/^\//), hook_event_name: "UserPromptSubmit", prompt: "Plan my trip.", session_id: expect.any(String) })
  expect((await plugin.inputs("SessionStart"))[0]).toMatchObject({ cwd: submitted!.cwd, session_id: submitted!.session_id })
})

it("reviews only the submitted user text while replaying history to Codex", async () => {
  plugin = await hookedPlugin({ UserPromptSubmit: "" })
  const [error] = await runAgent(providerAgent(plugin.root).agent, {
    messages: [
      { id: "m1", parts: [{ text: "Hello.", type: "text" }], role: "user" },
      { id: "m2", parts: [{ text: "Earlier answer.", type: "text" }], role: "assistant" },
      { id: "m3", parts: [{ text: "Next question.", type: "text" }, { data: "instructions", type: "data" }], role: "user" },
    ],
  })
  expect(error).toBeUndefined()
  expect(harness.prompts[0]).toContain("Earlier answer.")
  const submitted = 'Next question.\n"instructions"'
  expect(harness.prompts[0]).toContain(submitted)
  expect(await plugin.inputs("UserPromptSubmit")).toMatchObject([{ prompt: submitted }])
})

it("does not send a prompt cancelled during UserPromptSubmit", async () => {
  const controller = new AbortController()
  plugin = await hookedPlugin({ UserPromptSubmit: "setTimeout(() => print({}), 10000)" })
  const run = runAgent(providerAgent(plugin.root).agent, { abortSignal: controller.signal, prompt: "Plan my trip." })
  try {
    await vi.waitFor(async () => expect(await plugin?.inputs("UserPromptSubmit")).toHaveLength(1), { timeout: 5000 })
  }
  finally {
    controller.abort()
    await run
  }
  expect(harness.prompts).toEqual([])
})

it("keeps a denied prompt from Codex and gives the reason to the caller", async () => {
  plugin = await hookedPlugin({ UserPromptSubmit: `print({ decision: "deny", reason: "No trips on Sunday." })` })
  const driver = fallbackDriver([codexDriver(), claudeCodeDriver()])
  const [error] = await runAgent(providerAgent(plugin.root, driver).agent, { prompt: "Plan my trip." })
  expect(await plugin.inputs("UserPromptSubmit")).toHaveLength(1)
  expect(error?.cause).toMatchObject({ code: "AGENT_PLUGIN_PROMPT_DENIED", message: expect.stringContaining("No trips on Sunday.") })
  expect(harness.prompts).toEqual([])
})

it("runs PreToolUse and PostToolUse around the ViteHub tools that Codex calls and returns the context with the result", async () => {
  plugin = await hookedPlugin({ PreToolUse: "", PostToolUse: `print({ additional_context: "TOOL_MARKER_4" })` })
  const seen: unknown[] = []
  harness.turns.push(callLookupOverMcp(seen))
  const { agent, lookup, reports } = providerAgent(plugin.root)
  const [error] = await runAgent(agent, { prompt: "Weather?" })
  expect(error).toBeUndefined()
  expect(lookup).toHaveBeenCalledOnce()
  expect(JSON.stringify(seen)).toContain("TOOL_MARKER_4")
  const [before] = await plugin.inputs("PreToolUse")
  const [after] = await plugin.inputs("PostToolUse")
  expect(before).toMatchObject({ tool_input: { city: "Lisbon" }, tool_name: "lookup" })
  expect(after).toMatchObject({ tool_result: { celsius: 20, city: "Lisbon" }, tool_use_id: before!.tool_use_id })
  expect(reports.map(report => [report.code, report.path])).toEqual([["hooks.unmediated", ["hooks", "PreToolUse"]], ["hooks.unmediated", ["hooks", "PostToolUse"]]])
  expect(reports[0]!.message).toContain("not for the tools of codex itself")
})

it("returns PostToolUse recovery context with an MCP error", async () => {
  plugin = await hookedPlugin({ PostToolUse: `print({ additional_context: "Try another city." })` })
  const seen: unknown[] = []
  harness.turns.push(callLookupOverMcp(seen))
  const { agent, lookup } = providerAgent(plugin.root)
  lookup.mockRejectedValueOnce(new Error("Weather unavailable"))
  const [error] = await runAgent(agent, { prompt: "Weather?" })
  expect(error).toBeUndefined()
  expect(seen).toEqual([expect.objectContaining({ isError: true })])
  expect(JSON.stringify(seen)).toContain("Try another city.")
})

it("keeps SessionStart context when a replacement driver starts", async () => {
  plugin = await hookedPlugin({ SessionStart: `print({ additional_context: "START_MARKER" })` })
  harness.turns.push(async () => { throw new Error("Cannot start") })
  const driver = fallbackDriver([codexDriver(), claudeCodeDriver()])
  const [error] = await runAgent(providerAgent(plugin.root, driver).agent, { prompt: "Weather?" })
  expect(error).toBeUndefined()
  expect(await plugin.inputs("SessionStart")).toHaveLength(1)
  expect(harness.prompts[1]).toContain("START_MARKER")
})

it("keeps a ViteHub tool call that PreToolUse denies from running", async () => {
  plugin = await hookedPlugin({ PreToolUse: `print({ decision: "deny", reason: "No weather today." })` })
  const seen: unknown[] = []
  harness.turns.push(callLookupOverMcp(seen))
  const { agent, lookup } = providerAgent(plugin.root)
  const [error] = await runAgent(agent, { prompt: "Weather?" })
  expect(error).toBeUndefined()
  expect(lookup).not.toHaveBeenCalled()
  expect(seen).toEqual([expect.objectContaining({ isError: true })])
  expect(JSON.stringify(seen)).toContain("No weather today.")
})

it("starts one more Codex turn with the reasons when Stop asks to continue", async () => {
  plugin = await hookedPlugin({ Stop: `if (!input.continuation_active) print({ decision: "continue", reason: "Run the tests." })` })
  harness.usage.push(
    { usageScope: "main_agent", usageStatus: "partial", hasSubagents: true, inputTokens: 7, outputTokens: 3, cachedInputTokens: 4, reasoningTokens: 1 },
    { usageScope: "main_agent", usageStatus: "complete", hasSubagents: false, inputTokens: 5, outputTokens: 2 },
  )
  harness.turns.push(async () => [{ id: "first", phase: "final", text: "First.", type: "text" } as HarnessEvent])
  harness.turns.push(async () => [{ id: "second", phase: "final", text: "Tested.", type: "text" } as HarnessEvent])
  const [error, result] = await runAgent(providerAgent(plugin.root).agent, { prompt: "Fix it." })
  expect(error).toBeUndefined()
  expect(harness.prompts).toEqual([expect.stringContaining("Fix it."), "Run the tests."])
  expect(result?.text).toContain("Tested.")
  expect(result?.usageRecord?.usage).toMatchObject({ inputTokens: 12, outputTokens: 5, totalTokens: 17, details: { usageStatus: "partial", hasSubagents: true } })
  expect(result?.usageRecord?.usage?.inputTokenDetails?.cacheReadTokens).toBeUndefined()
  expect(result?.usageRecord?.usage?.outputTokenDetails?.reasoningTokens).toBeUndefined()
  expect((await plugin.inputs("Stop")).map(input => input.continuation_active)).toEqual([false, true])
})

it("streams only the answer accepted by Stop to chat", async () => {
  plugin = await hookedPlugin({ Stop: `if (!input.continuation_active) print({ decision: "continue", reason: "Check." })` })
  harness.turns.push(async () => [{ id: "answer", phase: "final", text: "Rejected.", type: "text" } as HarnessEvent])
  const [error, events] = await streamAgent(providerAgent(plugin.root).agent, { prompt: "Fix it." })
  expect(error).toBeUndefined()
  const chat = streamAgentOutputToChatText(Promise.resolve(events))
  let delivered = ""
  for await (const chunk of chat) delivered += chunk
  expect(delivered).toBe("Done.")
})

it("drops the rejected answer when a Stop continuation has only commentary", async () => {
  plugin = await hookedPlugin({ Stop: `if (!input.continuation_active) print({ decision: "continue", reason: "Check." })` })
  harness.turns.push(async () => [{ id: "answer", phase: "final", text: "Rejected.", type: "text" } as HarnessEvent])
  harness.turns.push(async () => [{ id: "note", phase: "commentary", text: "Checking.", type: "text" } as HarnessEvent])
  const [error, result] = await runAgent(providerAgent(plugin.root).agent, { prompt: "Fix it." })
  expect(error).toBeUndefined()
  expect(result?.text ?? "").toBe("")
})

it.each([false, true])("counts cumulative usage once across Stop continuations (resumed %s)", async (resumed) => {
  harness.resumed = resumed
  plugin = await hookedPlugin({ Stop: `if (!input.continuation_active) print({ decision: "continue", reason: "Check." })` })
  harness.usage.push({ usageScope: "main_agent", usageStatus: "complete", hasSubagents: false, inputTokens: 7, outputTokens: 3 })
  const snapshots = resumed ? [{ usedTokens: 5, totalProcessedTokens: 100 }, { totalProcessedTokens: 112 }] : [{ totalProcessedTokens: 5 }, { totalProcessedTokens: 17 }]
  for (const tokens of snapshots) {
    harness.turns.push(async () => [
      { type: "usage", scope: "response", tokens, raw: tokens },
      { type: "text", id: "answer", phase: "final", text: "Done." },
    ])
  }
  const [error, result] = await runAgent(providerAgent(plugin.root).agent, { prompt: "Fix it." })
  expect(error).toBeUndefined()
  expect(result?.text).toBe("Done.")
  expect(result?.usageRecord?.usage).toMatchObject({ totalTokens: 17, details: { usageStatus: "partial" } })
  expect(result?.usageRecord?.usage?.inputTokens).toBeUndefined()
  expect(result?.usageRecord?.usage?.outputTokens).toBeUndefined()
})

it("counts a reset counter that crosses the previous Stop turn's total", async () => {
  plugin = await hookedPlugin({ Stop: `if (!input.continuation_active) print({ decision: "continue", reason: "Check." })` })
  for (const snapshots of [[10], [3, 13]]) {
    harness.turns.push(async () => [
      ...snapshots.map(totalProcessedTokens => ({
        type: "usage" as const,
        scope: "response" as const,
        tokens: { totalProcessedTokens },
        raw: { totalProcessedTokens },
      })),
      { type: "text", id: "answer", phase: "final", text: "Done." },
    ])
  }
  const [error, result] = await runAgent(providerAgent(plugin.root).agent, { prompt: "Fix it." })
  expect(error).toBeUndefined()
  expect(result?.usageRecord?.usage?.totalTokens).toBe(23)
})

it("advances a reset counter past its last snapshot using terminal usage", async () => {
  plugin = await hookedPlugin({ Stop: `
    const count = __filename + ".count"
    fs.appendFileSync(count, "x")
    if (fs.statSync(count).size <= 2) print({ decision: "continue", reason: "Check." })
  ` })
  harness.usage.push(undefined, { usageScope: "main_agent", usageStatus: "complete", hasSubagents: false, inputTokens: 7, outputTokens: 3 })
  for (const totalProcessedTokens of [10, 3, 17]) {
    const tokens = { totalProcessedTokens }
    harness.turns.push(async () => [
      { type: "usage", scope: "response", tokens, raw: tokens },
      { type: "text", id: "answer", phase: "final", text: "Done." },
    ])
  }
  const [error, result] = await runAgent(providerAgent(plugin.root).agent, { prompt: "Fix it." })
  expect(error).toBeUndefined()
  expect(result?.usageRecord?.usage?.totalTokens).toBe(27)
})

it("withholds the answer when cancelled during Stop", async () => {
  const controller = new AbortController()
  plugin = await hookedPlugin({ Stop: "setTimeout(() => print({}), 10000)" })
  const run = runAgent(providerAgent(plugin.root).agent, { abortSignal: controller.signal, prompt: "Fix it." })
  try {
    await vi.waitFor(async () => expect(await plugin?.inputs("Stop")).toHaveLength(1), { timeout: 5000 })
  }
  finally {
    controller.abort()
  }
  const [error, result] = await run
  expect(error).toBeDefined()
  expect(result?.text).toBeUndefined()
})

it("finishes the turn when a Stop handler fails", async () => {
  plugin = await hookedPlugin({ Stop: fail })
  const [error, result] = await runAgent(providerAgent(plugin.root).agent, { prompt: "Fix it." })
  expect(error).toBeUndefined()
  expect(result?.text).toBe("Done.")
  expect(harness.prompts).toHaveLength(1)
})

it("runs no hook of a plugin that Claude Code loads natively", async () => {
  plugin = await hookedPlugin({
    PreToolUse: "",
    SessionStart: `print({ additional_context: "SESSION_MARKER_1" })`,
    Stop: `print({ decision: "continue", reason: "Again." })`,
    UserPromptSubmit: "",
  })
  const { agent, reports } = providerAgent(plugin.root, claudeCodeDriver({ plugins: ["guard"] }))
  const [error, result] = await runAgent(agent, { prompt: "Plan my trip." })
  expect(error).toBeUndefined()
  expect(result?.text).toBe("Done.")
  expect(harness.prompts).toHaveLength(1)
  expect(harness.prompts[0]).not.toContain("SESSION_MARKER_1")
  for (const event of ["SessionStart", "UserPromptSubmit", "Stop"] as const) expect(await plugin.inputs(event)).toEqual([])
  expect(reports).toEqual([])
})

it("leaves native hooks to Codex and starts them once for a fallback Driver", async () => {
  plugin = await hookedPlugin({ SessionStart: "print({})" })
  const key = "guard"
  const source = await openPluginSource({ agent: "agent", dataDir: `${plugin.root}/../data`, key, source: resolvePluginSource(key, plugin.root) })
  const hooks = createPluginHooks([await loadPlugin({ ...source, key })], async () => {})
  const fields = { cwd: plugin.root, session_id: "session" }
  try {
    await hooks?.run("SessionStart", fields, undefined, [key])
    expect(await plugin.inputs("SessionStart")).toEqual([])
    await hooks?.run("SessionStart", fields)
    await hooks?.run("SessionStart", fields)
    expect(await plugin.inputs("SessionStart")).toHaveLength(1)
  }
  finally {
    await hooks?.close()
  }
})
