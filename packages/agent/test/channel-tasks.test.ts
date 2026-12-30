import { afterEach, describe, expect, it, onTestFinished, vi } from "vitest"

import { channelAdapter, defineChannelTrigger } from "../src/channels.ts"
import { ignored } from "@vite-hub/channels"
import { agentInvocationId, defineAgent, resolveAgentTriggerInvocation, runAgentTrigger, streamAgentTrigger } from "../src/index.ts"
import { markDiscoveredAgentName, withDiscoveredAgentName } from "../src/internal/discovered-agent-name.ts"
import { setWorkflowJournalName } from "../src/internal/workflow-journal-name.ts"
import { createMemoryAgentInvocationStore, defineAgentInvocations } from "../src/invocations.ts"
import { createAgentRuntimeContext } from "../src/runtime/context.ts"
import { createChannelWebhookRouteHandler } from "../src/server/internal.ts"
import { tempState } from "./support/temp-state.ts"
import type { AgentTriggerAcceptedInvocation, AgentTriggerFailedEvent, AgentTriggerPrepareResult, AgentTriggerRunInvokeResult } from "../src/types.ts"

const hostedConsoleLink = (project: string, path: string): string => `https://console.vitehub.dev/open?project=${encodeURIComponent(project)}&path=${encodeURIComponent(path)}`

afterEach(async () => {
  vi.unstubAllGlobals()
})

type Ticket = { id: string, kind: "triage" | "mirror" | "plain" }

function ticketsAgent(options: {
  invoke?: (ticket: Ticket) => void
  prepare?: (invocation: AgentTriggerAcceptedInvocation) => AgentTriggerPrepareResult
  taskPrepare?: (input: { prompt?: unknown, data?: unknown }, invocation: AgentTriggerAcceptedInvocation) => unknown
  delayMs?: number
  inline?: boolean
  lazyTarget?: "definition" | "module"
  triageName?: "file" | "none"
  failed?: (event: AgentTriggerFailedEvent) => void
  taskFailed?: (event: AgentTriggerFailedEvent) => void
  hostThrows?: boolean
  origin?: string
} = {}) {
  const host = vi.fn(() => {
    if (options.hostThrows) throw new Error("host failed")
    return "host"
  })
  const triage = vi.fn((context: { input: { data?: unknown, prompt?: unknown }, run?: { runId?: string } }) => ({ data: context.input.data, prompt: context.input.prompt, runId: context.run?.runId }))
  const mirror = vi.fn((input: { data?: unknown }) => input.data)
  const unnamedTriage = defineAgent({ driver: { run: triage }, runtime: false })
  const triageAgent = options.triageName === "file" ? withDiscoveredAgentName(unnamedTriage, "triage")
    : options.triageName === "none" ? unnamedTriage
      : defineAgent({ name: "triage", driver: { run: triage }, runtime: false })
  const agent = defineAgent({
    name: "support",
    channels: {
      tickets: channelAdapter("tickets", {
        messages: false,
        triggers: {
          opened: defineChannelTrigger<{ payload: Ticket }>({
            prepare: options.prepare ? (_context, invocation) => options.prepare!(invocation) : undefined,
            ...(options.failed ? { failed: options.failed } : {}),
            tasks: {
              triage: {
                agent: options.lazyTarget === "module" ? async () => ({ default: triageAgent })
                  : options.lazyTarget === "definition" ? () => triageAgent : triageAgent,
                ...(options.taskFailed ? { failed: options.taskFailed } : {}),
                prepare: options.taskPrepare
                  ? (_context, invocation) => options.taskPrepare!(invocation.input, invocation) as undefined
                  : undefined,
              },
              mirror: { run: (_context, { input }) => { mirror(input) } },
            },
            invoke(_context, { payload: ticket }): AgentTriggerRunInvokeResult {
              options.invoke?.(ticket)
              return {
                ...(ticket.kind === "plain" ? {} : { task: ticket.kind }),
                input: { data: { id: ticket.id }, prompt: `ticket ${ticket.id}` },
                ...(options.origin ? { run: { origin: options.origin, runId: `ticket-${ticket.id}` } } : {}),
                webhook: options.inline
                  ? { deliveryId: `ticket-${ticket.id}` }
                  : {
                      deliveryId: `ticket-${ticket.id}`,
                      serialize: `ticket:${ticket.id}`,
                      ...(options.delayMs ? { debounce: { delayMs: options.delayMs, key: ticket.id } } : {}),
                    },
              }
            },
          }),
        },
        webhooks: { secret: false },
      }),
    },
    driver: { run: host },
    runtime: false,
  })
  return { agent, host, mirror, triage }
}

function stateFile() {
  return tempState("vitehub-channel-tasks-")
}

function serve(agent: ReturnType<typeof ticketsAgent>["agent"], state: Awaited<ReturnType<typeof stateFile>>) {
  const handler = createChannelWebhookRouteHandler(agent as never)
  const options = { agentName: "support", webhookState: state }
  const stop = handler.resume(options)
  onTestFinished(stop)
  const send = (ticket: Ticket) => handler(new Request("https://example.com/_vitehub/agents/support/webhooks/tickets", {
    body: JSON.stringify(ticket),
    headers: { "content-type": "application/json" },
    method: "POST",
  }), "tickets", options)
  return { send, stop }
}

describe("Channel trigger tasks", () => {
  it.each([undefined, "module"] as const)("stores the task, its Agent and the accepted input before prepare runs (lazy: %s)", async (lazyTarget) => {
    const state = await stateFile()
    let release!: () => void
    const released = new Promise<void>(resolve => (release = resolve))
    const stored: unknown[] = []
    const taskPrepare = vi.fn(async () => {
      const [scope] = await state.webhookDeliveryScopes()
      stored.push(...(await state.webhookDeliveries(scope ?? "")).map(delivery => delivery.invocation))
      await released
    })
    const { agent, host, triage } = ticketsAgent({ taskPrepare, lazyTarget })
    const { send } = serve(agent, state)

    const response = await send({ id: "1", kind: "triage" })
    expect(await response.json()).toMatchObject({ accepted: true, queued: true })
    await vi.waitFor(() => expect(taskPrepare).toHaveBeenCalledOnce())
    expect(stored).toEqual([expect.objectContaining({
      agentName: "triage",
      input: expect.objectContaining({ data: { id: "1" }, prompt: "ticket 1" }),
      task: "triage",
    })])
    expect(triage).not.toHaveBeenCalled()
    release()
    await vi.waitFor(() => expect(triage).toHaveBeenCalledOnce())
    expect(triage.mock.results[0]?.value).toMatchObject({ data: { id: "1" }, prompt: "ticket 1", runId: "ticket-1" })
    expect(host).not.toHaveBeenCalled()
  })

  it("runs the stored task after a restart without calling invoke again", async () => {
    const state = await stateFile()
    const firstInvoke = vi.fn()
    const first = ticketsAgent({ delayMs: 1_000, invoke: firstInvoke })
    const firstServer = serve(first.agent, state)

    await firstServer.send({ id: "2", kind: "triage" })
    expect(firstInvoke).toHaveBeenCalledOnce()
    await firstServer.stop()
    expect(first.triage).not.toHaveBeenCalled()

    const invoke = vi.fn()

    const second = ticketsAgent({ invoke })
    serve(second.agent, state)
    await vi.waitFor(() => expect(second.triage).toHaveBeenCalledOnce(), { timeout: 5_000 })
    expect(invoke).not.toHaveBeenCalled()
    expect(second.host).not.toHaveBeenCalled()
  })

  it("runs a task's run function without an Agent Invocation", async () => {
    const state = await stateFile()
    const { agent, host, mirror, triage } = ticketsAgent()
    const { send } = serve(agent, state)

    await send({ id: "3", kind: "mirror" })
    await vi.waitFor(() => expect(mirror).toHaveBeenCalledOnce())
    expect(mirror).toHaveBeenCalledWith(expect.objectContaining({ data: { id: "3" } }))
    expect(host).not.toHaveBeenCalled()
    expect(triage).not.toHaveBeenCalled()
  })

  it("uses the task's prepare instead of the trigger's prepare", async () => {
    const state = await stateFile()
    const prepare = vi.fn()
    const taskPrepare = vi.fn(() => ignored("superseded"))
    const { agent, host, triage } = ticketsAgent({ prepare, taskPrepare })
    const { send } = serve(agent, state)
    const complete = vi.spyOn(state, "completeWebhookDelivery")

    await send({ id: "4", kind: "triage" })
    await vi.waitFor(() => expect(complete).toHaveBeenCalledWith(expect.any(String), "ticket-4", expect.any(String)))
    expect(taskPrepare).toHaveBeenCalledOnce()
    expect(prepare).not.toHaveBeenCalled()
    expect(triage).not.toHaveBeenCalled()
    expect(host).not.toHaveBeenCalled()
  })

  it("runs the trigger's prepare in the queue and starts the owning Agent with its input", async () => {
    const state = await stateFile()
    const prepare = vi.fn(({ input }: AgentTriggerAcceptedInvocation) => ({ ...input, prompt: "prepared" }))
    const { agent, host } = ticketsAgent({ prepare })
    const { send } = serve(agent, state)

    await send({ id: "5", kind: "plain" })
    await vi.waitFor(() => expect(host).toHaveBeenCalledOnce())
    expect(prepare).toHaveBeenCalledOnce()
    expect(host).toHaveBeenCalledWith(expect.objectContaining({ input: expect.objectContaining({ prompt: "prepared" }) }))
  })

  it("gives prepare the reference of the Invocation that the accepted input starts", async () => {
    vi.stubGlobal("__VITEHUB_PUBLIC_URL__", { agents: { support: "https://agents.example.test" } })
    const state = await stateFile()
    const prepare = vi.fn((_invocation: AgentTriggerAcceptedInvocation) => undefined)
    const taskPrepare = vi.fn((_input: unknown, _invocation: AgentTriggerAcceptedInvocation) => undefined)
    const { agent, host, triage } = ticketsAgent({ prepare, taskPrepare })
    const { send } = serve(agent, state)

    await send({ id: "15", kind: "plain" })
    await send({ id: "16", kind: "triage" })
    await vi.waitFor(() => {
      expect(host).toHaveBeenCalledOnce()
      expect(triage).toHaveBeenCalledOnce()
    })
    const id = await agentInvocationId("ticket-15", "support")
    expect(prepare.mock.calls[0]?.[0].invocation).toEqual({ consoleUrl: hostedConsoleLink("https://agents.example.test", `/agents/support/invocations/${encodeURIComponent(id)}`), id })
    expect(taskPrepare.mock.calls[0]?.[1].invocation).toEqual({ id: await agentInvocationId("ticket-16", "triage") })
  })

  it("gives a task's run the Invocation reference only when the delivery has a run ID", async () => {
    const runtime = { ...createAgentRuntimeContext({ runtime: "unknown", waitUntil: vi.fn() }), capabilities: {} }
    const run = vi.fn((_invocation: AgentTriggerAcceptedInvocation) => undefined)
    const prepare = vi.fn((_invocation: AgentTriggerAcceptedInvocation) => undefined)
    const agent = defineAgent({
      name: "support",
      channels: { tickets: channelAdapter("tickets", { messages: false, triggers: { opened: defineChannelTrigger<{ runId?: string, task?: string }>({
        prepare: (_context, invocation) => prepare(invocation),
        tasks: { mirror: { run: (_context, invocation) => run(invocation) } },
        invoke: (_context, { runId, task }) => ({ input: { prompt: "x" }, ...(runId ? { run: { runId } } : {}), ...(task ? { task } : {}) }),
      }) } }) },
      driver: { run: () => "ok" },
      runtime: false,
    })

    await runAgentTrigger(agent, runtime, "tickets.opened", { runId: "run-1", task: "mirror" })
    await runAgentTrigger(agent, runtime, "tickets.opened", { task: "mirror" })
    await runAgentTrigger(agent, runtime, "tickets.opened", {})
    expect(run.mock.calls[0]?.[0].invocation).toEqual({ id: await agentInvocationId("run-1", "support") })
    expect(run.mock.calls[1]?.[0]).not.toHaveProperty("invocation")
    expect(prepare).toHaveBeenCalledOnce()
    expect(prepare.mock.calls[0]?.[0]).not.toHaveProperty("invocation")
  })

  describe.each(["run", "stream"] as const)("%s trigger preparation", (mode) => {
    it.each(["discovery", "workflow journal"])("matches the started Invocation using the %s name", async (source) => {
      vi.stubGlobal("__VITEHUB_PUBLIC_URL__", { agents: { support: "https://agents.example.test" } })
      const prepare = vi.fn((_invocation: AgentTriggerAcceptedInvocation) => undefined)
      const invocations = defineAgentInvocations({ store: createMemoryAgentInvocationStore() })
      const agent = defineAgent({
        channels: { tickets: channelAdapter("tickets", { messages: false, triggers: { opened: defineChannelTrigger({
          prepare: (_context, invocation) => prepare(invocation),
          invoke: () => ({ input: { prompt: "hello" }, run: { runId: "named-run" } }),
        }) } }) },
        driver: mode === "run"
          ? { run: () => "done" }
          : { async *run() { yield { id: "reply", text: "done", type: "text-delta" as const } } },
        invocations,
        runtime: false,
      })
      const runtime = createAgentRuntimeContext({ runtime: "unknown", waitUntil: vi.fn() })
      if (source === "discovery") markDiscoveredAgentName(agent, "support")
      else setWorkflowJournalName(runtime, agent, "support")

      if (mode === "run") await runAgentTrigger(agent, runtime, "tickets.opened", {})
      else {
        const stream = await streamAgentTrigger(agent, runtime, "tickets.opened", {}, { output: "events" })
        expect(stream).not.toBeInstanceOf(Response)
        for await (const _event of stream as AsyncIterable<unknown>) {}
      }

      const id = await agentInvocationId("named-run", "support")
      expect(await invocations.getByRunId("named-run", "support")).toMatchObject({ id, status: "completed" })
      expect(prepare).toHaveBeenCalledOnce()
      expect(prepare.mock.calls[0]?.[0].invocation).toEqual({ consoleUrl: hostedConsoleLink("https://agents.example.test", `/agents/support/invocations/${encodeURIComponent(id)}`), id })
    })
  })

  it("retries a delivery whose prepare answers with a 5xx Response", async () => {
    const state = await stateFile()
    let attempts = 0
    const prepare = vi.fn(() => (++attempts === 1 ? Response.json({ accepted: false, ok: false, reason: "not_ready" }, { status: 503 }) : undefined))
    const { agent, host } = ticketsAgent({ prepare })
    const retry = vi.spyOn(state, "retryWebhookDelivery")
    const { send } = serve(agent, state)

    await send({ id: "6", kind: "plain" })
    await vi.waitFor(() => expect(host).toHaveBeenCalledOnce(), { timeout: 10_000 })
    expect(retry).toHaveBeenCalledOnce()
    expect(prepare).toHaveBeenCalledTimes(2)
  })

  it("answers an inline webhook with the handled Response of prepare", async () => {
    const state = await stateFile()
    const taskPrepare = vi.fn(() => ignored("superseded"))
    const { agent, triage } = ticketsAgent({ inline: true, taskPrepare })
    const { send } = serve(agent, state)

    const response = await send({ id: "8", kind: "triage" })
    expect(await response.json()).toEqual({ accepted: false, ok: true, reason: "superseded" })
    expect(taskPrepare).toHaveBeenCalledOnce()
    expect(triage).not.toHaveBeenCalled()
  })

  it.each([undefined, "definition", "module"] as const)("runs the selected task when a trigger runs directly (lazy: %s)", async (lazyTarget) => {
    const { agent, host, triage } = ticketsAgent({ lazyTarget })
    const runtime = { ...createAgentRuntimeContext({ runtime: "unknown", waitUntil: vi.fn() }), capabilities: {} }

    await runAgentTrigger(agent, runtime, "tickets.opened", { payload: { id: "7", kind: "triage" } })
    expect(triage).toHaveBeenCalledOnce()
    expect(host).not.toHaveBeenCalled()
  })

  it("names a lazy task Agent after its discovered file", async () => {
    const state = await stateFile()
    const stored: unknown[] = []
    const taskPrepare = vi.fn(async () => {
      const [scope] = await state.webhookDeliveryScopes()
      stored.push(...(await state.webhookDeliveries(scope ?? "")).map(delivery => delivery.invocation?.agentName))
    })
    const { agent, host, triage } = ticketsAgent({ lazyTarget: "module", taskPrepare, triageName: "file" })
    const { send } = serve(agent, state)

    expect(await (await send({ id: "20", kind: "triage" })).json()).toMatchObject({ accepted: true, queued: true })
    await vi.waitFor(() => expect(triage).toHaveBeenCalledOnce(), { timeout: 10_000 })
    expect(stored).toEqual(["triage"])
    expect(host).not.toHaveBeenCalled()
  })

  it("reports a task Agent without a name when the task is selected, and keeps the other routes", async () => {
    const { agent, host, triage } = ticketsAgent({ lazyTarget: "module", triageName: "none" })
    const runtime = { ...createAgentRuntimeContext({ runtime: "unknown", waitUntil: vi.fn() }), capabilities: {} }
    const matches = await createChannelWebhookRouteHandler(agent as never).declaredPathMatcher(new Request("https://example.com/hello"))

    expect(matches("/hello")).toBe(false)
    await runAgentTrigger(agent, runtime, "tickets.opened", { payload: { id: "21", kind: "plain" } })
    expect(host).toHaveBeenCalledOnce()
    await expect(runAgentTrigger(agent, runtime, "tickets.opened", { payload: { id: "22", kind: "triage" } }))
      .rejects.toThrow('Task "triage" of trigger "tickets.opened" needs an Agent with a stable non-empty name.')
    expect(triage).not.toHaveBeenCalled()
  })

  it("rejects a task that is not declared or declares both agent and run", async () => {
    const runtime = { ...createAgentRuntimeContext({ runtime: "unknown", waitUntil: vi.fn() }), capabilities: {} }
    const channelAgent = (trigger: Parameters<typeof defineChannelTrigger>[0]) => defineAgent({
      channels: { tickets: channelAdapter("tickets", { messages: false, triggers: { opened: defineChannelTrigger(trigger) } }) },
      driver: { run: () => "ok" },
      runtime: false,
    })
    await expect(runAgentTrigger(channelAgent({ invoke: () => ({ input: { prompt: "x" }, task: "missing" }) }), runtime, "tickets.opened", {}))
      .rejects.toThrow('Task "missing" is not declared by trigger "tickets.opened".')
    await expect(runAgentTrigger(channelAgent({
      tasks: { both: { agent: defineAgent({ name: "other", driver: { run: () => "ok" } }), run: () => undefined } },
      invoke: () => ({ input: { prompt: "x" }, task: "both" }),
    }), runtime, "tickets.opened", {})).rejects.toThrow('Task "both" of trigger "tickets.opened" must declare exactly one of agent or run.')
  })

  it("calls the task's failed instead of the trigger's when the queue stops retrying", { timeout: 20_000 }, async () => {
    const state = await stateFile()
    const failed = vi.fn()
    const taskFailed = vi.fn()
    const { agent, triage } = ticketsAgent({ failed, taskFailed, taskPrepare: () => { throw new Error("not ready") } })
    const { send } = serve(agent, state)

    await send({ id: "9", kind: "triage" })
    await vi.waitFor(() => expect(taskFailed).toHaveBeenCalledOnce(), { timeout: 15_000 })
    expect(taskFailed).toHaveBeenCalledWith(expect.objectContaining({ attempts: 3, deliveryId: "ticket-9" }))
    expect(failed).not.toHaveBeenCalled()
    expect(triage).not.toHaveBeenCalled()
  })

  it("finds the task of a row without a task key through run.origin", { timeout: 20_000 }, async () => {
    const state = await stateFile()
    const failed = vi.fn()
    const taskFailed = vi.fn()
    const { agent, host } = ticketsAgent({ failed, hostThrows: true, origin: "triage", taskFailed })
    const { send } = serve(agent, state)

    await send({ id: "10", kind: "plain" })
    await vi.waitFor(() => expect(taskFailed).toHaveBeenCalledOnce(), { timeout: 15_000 })
    expect(host).toHaveBeenCalledTimes(3)
    expect(taskFailed).toHaveBeenCalledWith(expect.objectContaining({ run: expect.objectContaining({ origin: "triage" }) }))
    expect(failed).not.toHaveBeenCalled()
  })

  it("defaults run.origin to the task key for Agent tasks", async () => {
    const runtime = { ...createAgentRuntimeContext({ runtime: "unknown", waitUntil: vi.fn() }), capabilities: {} }
    const resolve = (agent: ReturnType<typeof ticketsAgent>["agent"], ticket: Ticket) =>
      resolveAgentTriggerInvocation(agent, runtime, "tickets.opened", { payload: ticket })

    await expect(resolve(ticketsAgent().agent, { id: "11", kind: "triage" })).resolves.toMatchObject({ run: { origin: "triage", runId: "ticket-11" } })
    await expect(resolve(ticketsAgent({ origin: "custom" }).agent, { id: "12", kind: "triage" })).resolves.toMatchObject({ run: { origin: "custom" } })
    await expect(resolve(ticketsAgent().agent, { id: "13", kind: "mirror" })).resolves.not.toHaveProperty("run.origin")
    await expect(resolve(ticketsAgent().agent, { id: "14", kind: "plain" })).resolves.not.toHaveProperty("run.origin")
  })
})
