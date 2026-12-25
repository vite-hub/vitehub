import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest"

import { runAgent } from "../src/index.ts"
import { runInAgentInvocationScope } from "../src/internal/invocation-scope.ts"
import { openPluginHookTurn } from "../src/internal/plugin-hooks.ts"
import { emulateModels } from "../src/test/emulate-models.ts"
import { fail, hookedAgent, hookedPlugin } from "./support/plugin-hooks.ts"

import type { EmulatedModels } from "../src/test/emulate-models.ts"
import type { PluginHooks } from "../src/internal/plugin-hooks.ts"
import type { HookedPlugin } from "./support/plugin-hooks.ts"

let ai: EmulatedModels
let plugin: HookedPlugin | undefined

beforeAll(async () => {
  ai = await emulateModels({ rules: [{ id: "answer", match: {}, reply: [{ type: "text", text: "Done." }] }] })
})

afterAll(async () => {
  await ai.close()
})

afterEach(async () => {
  await plugin?.close()
  await ai.reset()
})

it("runs SessionStart once before the first model request, with the common fields, and sends its context", async () => {
  plugin = await hookedPlugin({ SessionStart: `print({ additional_context: "SESSION_MARKER_7" })` })
  const [error, result] = await runAgent(hookedAgent(plugin.root).agent, { prompt: "Hello there." })
  expect(error).toBeUndefined()
  expect(result?.text).toBe("Done.")
  const inputs = await plugin.inputs("SessionStart")
  expect(inputs).toEqual([{ cwd: "/workspace", hook_event_name: "SessionStart", session_id: expect.any(String) }])
  const calls = await ai.calls()
  expect(calls).toHaveLength(1)
  expect(JSON.stringify(calls[0])).toContain("SESSION_MARKER_7")
})

it("does not block the turn when SessionStart fails", async () => {
  plugin = await hookedPlugin({ SessionStart: fail })
  const [error, result] = await runAgent(hookedAgent(plugin.root).agent, { prompt: "Hello there." })
  expect(error).toBeUndefined()
  expect(result?.text).toBe("Done.")
  expect(await plugin.inputs("SessionStart")).toHaveLength(1)
})

it("does not run SessionStart for a session that has a model answer already", async () => {
  plugin = await hookedPlugin({ SessionStart: `print({ additional_context: "SESSION_MARKER_7" })` })
  const [error] = await runAgent(hookedAgent(plugin.root).agent, {
    messages: [
      { id: "m1", parts: [{ text: "Hello there.", type: "text" }], role: "user" },
      { id: "m2", parts: [{ text: "Hi.", type: "text" }], role: "assistant" },
      { id: "m3", parts: [{ text: "Again.", type: "text" }], role: "user" },
    ],
  })
  expect(error).toBeUndefined()
  expect(await plugin.inputs("SessionStart")).toEqual([])
  expect(JSON.stringify(await ai.calls())).not.toContain("SESSION_MARKER_7")
})

it("runs neither SessionStart nor Stop for a child Invocation, such as a subagent", async () => {
  plugin = await hookedPlugin({ SessionStart: `print({ additional_context: "SESSION_MARKER_7" })`, Stop: "", UserPromptSubmit: "" })
  const parent = { agentName: "parent", trace: async () => {} }
  const [error] = await runInAgentInvocationScope(parent, () => runAgent(hookedAgent(plugin!.root).agent, { prompt: "Hello there." }))
  expect(error).toBeUndefined()
  expect(await plugin.inputs("SessionStart")).toEqual([])
  expect(await plugin.inputs("Stop")).toEqual([])
  expect(await plugin.inputs("UserPromptSubmit")).toHaveLength(1)
})

describe("openPluginHookTurn", () => {
  function fakeHooks(root = true, deny = false) {
    const run = vi.fn(async (event: string) => {
      if (event === "SessionStart") return { handlers: [], result: ["started"] }
      if (event === "UserPromptSubmit") return { handlers: [], result: deny ? { decision: "deny", reasons: ["No."] } : { decision: "proceed", additionalContext: [] } }
      return { handlers: [], result: { decision: "continue", reasons: ["Again."] } }
    })
    return { hooks: { close: async () => {}, report: vi.fn(), root, run, sessionScope: "default" } as unknown as PluginHooks, run }
  }
  const events = (run: ReturnType<typeof fakeHooks>["run"]) => run.mock.calls.map(([event]) => event)

  it("does not run SessionStart for a session that the provider resumed", async () => {
    const { hooks, run } = fakeHooks()
    await expect(openPluginHookTurn(hooks, { cwd: "/w", newSession: true, sessionId: crypto.randomUUID() }).submit("Hi.", true)).resolves.toEqual([])
    expect(events(run)).toEqual(["UserPromptSubmit"])
  })

  it("runs SessionStart once for a session whose first prompt was denied, and gives its context to the next prompt", async () => {
    const sessionId = crypto.randomUUID()
    const denied = fakeHooks(true, true)
    await expect(openPluginHookTurn(denied.hooks, { cwd: "/w", newSession: true, sessionId }).submit("Hi.")).rejects.toMatchObject({ code: "AGENT_PLUGIN_PROMPT_DENIED" })
    const accepted = fakeHooks()
    accepted.hooks.sessionContext = () => []
    await expect(openPluginHookTurn(accepted.hooks, { cwd: "/w", newSession: true, sessionId }).submit("Hi again.")).resolves.toEqual(["started"])
    await expect(openPluginHookTurn(accepted.hooks, { cwd: "/w", newSession: true, sessionId }).submit("Fallback.")).resolves.toEqual(["started"])
    const later = fakeHooks()
    await expect(openPluginHookTurn(later.hooks, { cwd: "/w", newSession: true, sessionId }).submit("Third.")).resolves.toEqual([])
    expect([events(denied.run), events(accepted.run), events(later.run)]).toEqual([["SessionStart", "UserPromptSubmit"], ["UserPromptSubmit", "UserPromptSubmit"], ["UserPromptSubmit"]])
  })

  it("releases startup context for retry when the first request never starts", async () => {
    const options = { cwd: "/w", newSession: true, sessionId: crypto.randomUUID() }
    const first = fakeHooks()
    await openPluginHookTurn(first.hooks, options).submit("Hi.")
    first.hooks.releaseStartup?.()
    const retry = fakeHooks()
    const turn = openPluginHookTurn(retry.hooks, options)
    await expect(turn.submit("Retry.")).resolves.toEqual(["started"])
    turn.confirmStartup?.()
    retry.hooks.releaseStartup?.()
    expect(events(retry.run)).toEqual(["UserPromptSubmit"])
    await expect(openPluginHookTurn(fakeHooks().hooks, options).submit("Later.")).resolves.toEqual([])
  })

  it("delivers startup context once per caller even when prompts overlap", async () => {
    const options = { cwd: "/w", newSession: true, sessionId: crypto.randomUUID() }
    const { hooks } = fakeHooks()
    const submit = () => openPluginHookTurn(hooks, options).submit("Hi.")
    expect((await Promise.all([submit(), submit()])).flat()).toEqual(["started"])
    const other = { ...hooks, sessionScope: "other" }
    await expect(openPluginHookTurn(other, options).submit("Hi.")).resolves.toEqual(["started"])
  })

  it("runs neither SessionStart nor Stop outside the root Invocation", async () => {
    const { hooks, run } = fakeHooks(false)
    const turn = openPluginHookTurn(hooks, { cwd: "/w", newSession: true, sessionId: crypto.randomUUID() })
    await turn.submit("Hi.")
    await expect(turn.stop()).resolves.toBeUndefined()
    expect(events(run)).toEqual(["UserPromptSubmit"])
  })
})
