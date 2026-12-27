import { createClient } from "@libsql/client"
import { afterEach, describe, expect, it, vi } from "vitest"
import * as v from "valibot"

import { defineCollection } from "../../source/src/index.ts"
import { channelAdapter, defineChannelTrigger } from "../src/channels.ts"
import { agentInvocationId, defineAgent } from "../src/index.ts"
import { markDiscoveredAgentName } from "../src/internal/discovered-agent-name.ts"
import { setWorkflowJournalName } from "../src/internal/workflow-journal-name.ts"
import { createMemoryAgentInvocationStore, defineAgentInvocations, pendingAgentInvocationAnnotation, workflowDispatchAttemptedAnnotation } from "../src/invocations.ts"
import { createLibsqlAgentInvocationStore } from "../src/invocations/sqlite.ts"
import { channelMessageRunId, dispatchChannelItems, replayChannel } from "../src/channel-replay.ts"
import type { AgentTriggerAcceptedInvocation } from "../src/types.ts"

const metadata = { annotations: { trigger: "history" }, channelId: "mailbox", origin: "history-trigger", threadId: "message-thread" }

afterEach(() => vi.unstubAllGlobals())

function channel() {
  return channelAdapter("mailbox", {
    history: {
      collection: defineCollection(async () => [{ id: "m1" }], { route: false, cursor: item => item.id, cursorSchema: v.string() }),
      key: item => item.id,
    },
    triggers: {
      received: defineChannelTrigger({
        input: v.object({ id: v.string() }),
        invoke: () => ({ input: { prompt: "hello" }, run: { ...metadata, runId: "trigger-run" } }),
      }),
    },
  })
}

describe.each(["replay", "forced replay", "dispatch"])("%s Invocation references", (mode) => {
  it.each([
    { source: "explicit", task: false },
    { source: "explicit", task: true },
    { source: "discovery", task: false },
    { source: "discovery", task: true },
    { source: "workflow journal", task: false },
    { source: "workflow journal", task: true },
  ])("uses the item run ID and $source name before callbacks (task: $task)", async ({ source, task }) => {
    vi.stubGlobal("__VITEHUB_PUBLIC_URL__", { agents: { support: "https://agents.example.test" } })
    const prepare = vi.fn((_invocation: AgentTriggerAcceptedInvocation) => undefined)
    const taskRun = vi.fn((_invocation: AgentTriggerAcceptedInvocation) => undefined)
    const invocations = defineAgentInvocations({ store: createMemoryAgentInvocationStore() })
    const agent = defineAgent({
      ...(source === "explicit" ? { name: "support" } : {}), runtime: false, invocations, driver: { run: () => "done" },
      channels: { mailbox: channelAdapter("mailbox", {
        messages: false,
        history: { collection: defineCollection(async () => [{ id: "m1" }], { route: false, cursor: item => item.id, cursorSchema: v.string() }), key: item => item.id },
        triggers: { received: defineChannelTrigger({
          prepare: (_context, invocation) => prepare(invocation),
          tasks: { mirror: { prepare: (_context, invocation) => prepare(invocation), run: (_context, invocation) => taskRun(invocation) } },
          invoke: () => ({ input: { prompt: "hello" }, run: { ...metadata, runId: "trigger-run" }, ...(task ? { task: "mirror" } : {}) }),
        }) },
      }) },
    })
    const runtime = { runtime: "unknown" as const, memo: <T>(_key: string, create: () => T) => create(), waitUntil: () => {} }
    if (source === "discovery") markDiscoveredAgentName(agent, "support")
    else if (source === "workflow journal") setWorkflowJournalName(runtime, agent, "support")
    const execute = () => mode === "dispatch"
      ? dispatchChannelItems(agent, runtime, "mailbox", [{ key: "m1", input: { id: "m1" } }], { trigger: "received" })
      : replayChannel(agent, "mailbox", { force: mode === "forced replay", runtime })
    const result = await execute()
    expect(result).toMatchObject({ failed: 0, ...(task ? { skipped: 1 } : { processed: 1 }) })
    const runId = result.items[0]!.id
    expect(runId).not.toBe("trigger-run")
    const id = await agentInvocationId(runId, "support")
    const invocation = { consoleUrl: `https://console.vitehub.dev/open?project=${encodeURIComponent("https://agents.example.test")}&path=${encodeURIComponent(`/agents/support/invocations/${encodeURIComponent(id)}`)}`, id }
    const accepted = { invocation, run: { ...metadata, runId } }
    expect(prepare).toHaveBeenCalledOnce()
    expect(prepare.mock.calls[0]?.[0]).toMatchObject(accepted)
    if (task) {
      expect(taskRun).toHaveBeenCalledOnce()
      expect(taskRun.mock.calls[0]?.[0]).toMatchObject(accepted)
    }
    else expect(await invocations.getByRunId(runId, "support")).toMatchObject({ id: invocation.id, status: "completed" })
    if (mode !== "forced replay") {
      expect(await execute()).toMatchObject({ failed: 0, processed: 0, skipped: 1, items: [{ id: runId, reason: "existing" }] })
      expect(prepare).toHaveBeenCalledOnce()
    }
  })
})

it.each(["memory", "libsql"])("persists trigger metadata before executing replay with %s", async (adapter) => {
  const client = createClient({ url: ":memory:" })
  try {
    const store = adapter === "memory" ? createMemoryAgentInvocationStore() : createLibsqlAgentInvocationStore({ client })
    const invocations = defineAgentInvocations({ store })
    const runId = channelMessageRunId("mailbox", "m1")
    const run = vi.fn(async () => {
      expect(await invocations.getByRunId(runId, "metadata-replay")).toMatchObject(metadata)
      return "done"
    })
    const agent = defineAgent({ channels: { mailbox: channel() }, driver: { run }, invocations, name: "metadata-replay", runtime: false })
    const result = await replayChannel(agent, "mailbox", {
      runtime: { memo: (_key, create) => create(), run: { annotations: { host: true }, channelId: "host-channel", origin: "dev", runId: "host-run", threadId: "host-thread" }, runtime: "unknown", waitUntil: () => {} },
    })
    expect(result).toMatchObject({ failed: 0, processed: 1 })
    expect(run).toHaveBeenCalledOnce()
    expect(await invocations.getByRunId(runId, "metadata-replay")).toMatchObject({ ...metadata, status: "completed" })
    expect((await invocations.getByRunId(runId, "metadata-replay"))?.annotations).toEqual({ ...metadata.annotations, "vitehub.channel.key": "m1", [pendingAgentInvocationAnnotation]: false, [workflowDispatchAttemptedAnnotation]: false })
    expect((await invocations.list()).invocations[0]).toMatchObject(metadata)
    expect(await replayChannel(agent, "mailbox")).toMatchObject({ processed: 0, skipped: 1 })
  }
  finally { client.close() }
})

it("does not execute replay when claimed trigger metadata cannot be persisted", async () => {
  const store = createMemoryAgentInvocationStore()
  const update = store.update
  store.update = (id, input, owner) => input.channelId ? undefined : update(id, input, owner)
  const invocations = defineAgentInvocations({ store })
  const run = vi.fn(() => "done")
  const agent = defineAgent({ channels: { mailbox: channel() }, driver: { run }, invocations, name: "metadata-failure", runtime: false })
  expect(await replayChannel(agent, "mailbox")).toMatchObject({ failed: 1, processed: 0 })
  expect(run).not.toHaveBeenCalled()
  store.update = update
  expect(await replayChannel(agent, "mailbox")).toMatchObject({ failed: 0, processed: 1 })
  expect(run).toHaveBeenCalledOnce()
})

it("keeps origin undefined for non-Gmail triggers that omit origin", async () => {
  const invocations = defineAgentInvocations({ store: createMemoryAgentInvocationStore() })
  const noOriginChannel = channelAdapter("mailbox", {
    history: {
      collection: defineCollection(async () => [{ id: "m1" }], { route: false, cursor: item => item.id, cursorSchema: v.string() }),
      key: item => item.id,
    },
    triggers: {
      received: defineChannelTrigger({
        input: v.object({ id: v.string() }),
        invoke: () => ({ input: { prompt: "hello" }, run: { channelId: "mailbox", runId: "trigger-run" } }),
      }),
    },
  })
  const agent = defineAgent({ channels: { mailbox: noOriginChannel }, driver: { run: () => "done" }, invocations, name: "no-origin", runtime: false })
  const runtime = { memo: <T>(_key: string, create: () => T) => create(), runtime: "unknown" as const, waitUntil: () => {} }
  expect(await dispatchChannelItems(agent, runtime, "mailbox", [{ input: { id: "m1" }, key: "m1" }], { trigger: "received" })).toMatchObject({ failed: 0, processed: 1 })
  const stored = await invocations.getByRunId(channelMessageRunId("mailbox", "m1"), "no-origin")
  expect(stored?.origin).toBeUndefined()
})

it("handles AGENT_INVOCATION_CLAIM_CONFLICT safely when dispatchChannelItems runs with prechecked: true", async () => {
  const backing = createMemoryAgentInvocationStore()
  const getSummary = vi.fn(backing.getSummary.bind(backing))
  const invocations = defineAgentInvocations({ store: { ...backing, getSummary } })
  let releaseFirst!: () => void
  const firstHold = new Promise<void>(resolve => { releaseFirst = resolve })
  let firstStarted!: () => void
  const started = new Promise<void>(resolve => { firstStarted = resolve })
  const run = vi.fn(async () => {
    firstStarted()
    await firstHold
    return "done"
  })
  const agent = defineAgent({ channels: { mailbox: channel() }, driver: { run }, invocations, name: "prechecked-race", runtime: false })
  const runtime = { memo: <T>(_key: string, create: () => T) => create(), runtime: "unknown" as const, waitUntil: () => {} }
  const first = dispatchChannelItems(agent, runtime, "mailbox", [{ input: { id: "m1" }, key: "m1" }], { prechecked: true, trigger: "received" })
  await started
  const second = await dispatchChannelItems(agent, runtime, "mailbox", [{ input: { id: "m1" }, key: "m1" }], { prechecked: true, trigger: "received" })
  releaseFirst()
  const firstResult = await first
  expect(firstResult).toMatchObject({ failed: 0, processed: 1, skipped: 0 })
  expect(second).toMatchObject({ failed: 0, processed: 0, skipped: 1, items: [{ key: "m1", reason: "existing", status: "skipped" }] })
  expect(run).toHaveBeenCalledOnce()
})
