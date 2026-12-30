import { describe, expect, it, vi } from "vitest"

import { defineChatCapability } from "../src/chat-trigger.ts"
import { defineAgent } from "../src/index.ts"
import { createChannelChatRouteHandler } from "../src/server/internal.ts"

type Prompt = Array<{ content: unknown, role: string }>
type Chunk = Record<string, unknown> & { type: string }

const usage = {
  inputTokens: { cacheRead: 0, cacheWrite: 0, noCache: 1, total: 1 },
  outputTokens: { reasoning: 0, text: 1, total: 1 },
}

function stream(parts: unknown[]) {
  return { stream: new ReadableStream({ start(controller) { for (const part of parts) controller.enqueue(part); controller.close() } }) }
}

function scriptedModel(prompts: Prompt[], refundCalls: number) {
  return {
    async doStream(options: { prompt: Prompt }) {
      prompts.push(options.prompt)
      const last = options.prompt.at(-1)
      const asksForRefund = last?.role === "user" && JSON.stringify(last.content).includes("Refund")
      if (options.prompt.some(message => message.role === "tool") || !asksForRefund) {
        return stream([
          { type: "stream-start", warnings: [] },
          { id: "text-1", type: "text-start" },
          { delta: "Done.", id: "text-1", type: "text-delta" },
          { id: "text-1", type: "text-end" },
          { finishReason: { raw: "stop", unified: "stop" }, type: "finish", usage },
        ])
      }
      return stream([
        { type: "stream-start", warnings: [] },
        ...Array.from({ length: refundCalls }, (_, index) => ({
          input: JSON.stringify({ amount: 100 }), toolCallId: `call-${index + 1}`, toolName: "refund", type: "tool-call",
        })),
        { finishReason: { raw: "tool_calls", unified: "tool-calls" }, type: "finish", usage },
      ])
    },
    modelId: "tool-policy-approval-test",
    provider: "test",
    specificationVersion: "v3",
    supportedUrls: {},
  }
}

function harness(chat: Parameters<typeof defineChatCapability>[0] = {}, refundCalls = 1) {
  const prompts: Prompt[] = []
  const refund = vi.fn(async (input: { amount: number }) => ({ refunded: input.amount }))
  const agent = defineAgent({
    capabilities: [
      defineChatCapability(chat),
      {
        id: "refunds",
        tools: {
          refund: {
            description: "Refund an order.",
            execute: refund,
            inputSchema: { additionalProperties: false, properties: { amount: { type: "number" } }, required: ["amount"], type: "object" },
            name: "refund",
            policy: "require-approval",
          },
        },
      },
    ],
    driver: { model: scriptedModel(prompts, refundCalls) as never },
    invoker: { resolve: () => ({ id: "user-1", kind: "user" }) },
    runtime: false,
  })
  const handler = createChannelChatRouteHandler(agent as never, { admission: { authenticate: () => true } })
  return { handler, prompts, refund }
}

const user = { id: "user-message-1", parts: [{ text: "Refund my order.", type: "text" }], role: "user" }

async function send(handler: ReturnType<typeof createChannelChatRouteHandler>, messages: unknown[]): Promise<Chunk[]> {
  const response = await handler(new Request("https://example.com/_vitehub/agents/support/chat", {
    body: JSON.stringify({ id: "thread-1", messages }),
    headers: { "content-type": "application/json" },
    method: "POST",
  }), { agentName: "support" })
  const text = await response.text()
  expect(response.status, text).toBe(200)
  return text.split(/\n\n/)
    .map(event => event.replace(/^data: /, "").trim())
    .filter(data => data && data !== "[DONE]")
    .map(data => JSON.parse(data) as Chunk)
}

async function askForApproval(handler: ReturnType<typeof createChannelChatRouteHandler>) {
  const chunks = await send(handler, [user])
  const request = chunks.find(chunk => chunk.type === "tool-approval-request")
  expect(chunks.filter(chunk => chunk.type === "tool-output-error")).toEqual([])
  expect(request).toMatchObject({ approvalId: expect.any(String), toolCallId: "call-1" })
  return String(request!.approvalId)
}

function answered(approvalId: string, approved: boolean) {
  return [user, {
    id: "assistant-1",
    parts: [{
      approval: { approved, id: approvalId },
      input: { amount: 100 },
      state: "approval-responded",
      toolCallId: "call-1",
      type: "tool-refund",
    }],
    role: "assistant",
  }]
}

describe("web chat approval for a require-approval tool policy", () => {
  it("asks the person, then runs the tool once they accept", async () => {
    const { handler, refund } = harness()
    const approvalId = await askForApproval(handler)
    expect(refund).not.toHaveBeenCalled()

    const chunks = await send(handler, answered(approvalId, true))

    expect(chunks).toContainEqual(expect.objectContaining({ output: { refunded: 100 }, toolCallId: "call-1", type: "tool-output-available" }))
    expect(refund).toHaveBeenCalledOnce()
    expect(refund).toHaveBeenCalledWith({ amount: 100 }, expect.anything())
  })

  it("ends in output-denied when the person refuses", async () => {
    const { handler, refund } = harness()
    const approvalId = await askForApproval(handler)

    const chunks = await send(handler, answered(approvalId, false))

    expect(chunks).toContainEqual(expect.objectContaining({ toolCallId: "call-1", type: "tool-output-denied" }))
    expect(refund).not.toHaveBeenCalled()
  })
})

describe("two approvals in one model step", () => {
  async function askForTwo(handler: ReturnType<typeof createChannelChatRouteHandler>) {
    const requests = (await send(handler, [user])).filter(chunk => chunk.type === "tool-approval-request")
    return new Map(requests.map(chunk => [String(chunk.toolCallId), String(chunk.approvalId)]))
  }

  function answer(approvals: Map<string, string>, toolCallId: string, approved?: boolean) {
    return {
      approval: { id: approvals.get(toolCallId), ...(approved === undefined ? {} : { approved }) },
      input: { amount: 100 },
      state: approved === undefined ? "approval-requested" : "approval-responded",
      toolCallId,
      type: "tool-refund",
    }
  }

  it("runs both tools when the person accepts both", async () => {
    const { handler, prompts, refund } = harness({}, 2)
    const approvals = await askForTwo(handler)

    const chunks = await send(handler, [user, {
      id: "assistant-1",
      parts: [{ type: "step-start" }, answer(approvals, "call-1", true), { text: "And the second one.", type: "text" }, answer(approvals, "call-2", true)],
      role: "assistant",
    }])

    expect(chunks.filter(chunk => chunk.type === "error")).toEqual([])
    expect(refund).toHaveBeenCalledTimes(2)
    expect(prompts.at(-1)?.filter(message => message.role === "tool")).toHaveLength(1)
  })

  it("runs the accepted tool and refuses the other", async () => {
    const { handler, refund } = harness({}, 2)
    const approvals = await askForTwo(handler)

    const chunks = await send(handler, [user, {
      id: "assistant-1",
      parts: [answer(approvals, "call-1", false), answer(approvals, "call-2", true)],
      role: "assistant",
    }])

    expect(chunks.filter(chunk => chunk.type === "error")).toEqual([])
    expect(chunks).toContainEqual(expect.objectContaining({ toolCallId: "call-1", type: "tool-output-denied" }))
    expect(refund).toHaveBeenCalledOnce()
  })

  it("rejects a message with one open approval and still accepts the full answer", async () => {
    const { handler, refund } = harness({}, 2)
    const approvals = await askForTwo(handler)

    const response = await handler(new Request("https://example.com/_vitehub/agents/support/chat", {
      body: JSON.stringify({
        id: "thread-1",
        messages: [user, { id: "assistant-1", parts: [answer(approvals, "call-1", true), answer(approvals, "call-2")], role: "assistant" }],
      }),
      headers: { "content-type": "application/json" },
      method: "POST",
    }), { agentName: "support" })
    expect(response.status).toBe(400)
    expect(refund).not.toHaveBeenCalled()

    await send(handler, [user, { id: "assistant-1", parts: [answer(approvals, "call-1", true), answer(approvals, "call-2", true)], role: "assistant" }])
    expect(refund).toHaveBeenCalledTimes(2)
  })
})

function pending(approvalId: string, toolCallId = "call-1") {
  return {
    id: "assistant-1",
    parts: [{
      approval: { id: approvalId },
      input: { amount: 100 },
      state: "approval-requested",
      toolCallId,
      type: "tool-refund",
    }],
    role: "assistant",
  }
}

function userText(id: string, text: string) {
  return { id, parts: [{ text, type: "text" }], role: "user" }
}

describe("an approved tool call whose result never reached the chat", () => {
  it("answers the next message and tells the model that the tool may have run", async () => {
    const { handler, prompts, refund } = harness({ triggerHistory: { maxMessages: 20, source: "thread" } })
    const approvalId = await askForApproval(handler)
    await send(handler, answered(approvalId, true))
    expect(refund).toHaveBeenCalledOnce()

    const chunks = await send(handler, [...answered(approvalId, true), userText("user-message-2", "hello?")])

    expect(chunks.filter(chunk => chunk.type === "error")).toEqual([])
    expect(chunks).toContainEqual(expect.objectContaining({ delta: "Done.", type: "text-delta" }))
    expect(JSON.stringify(prompts.at(-1))).toContain("The tool may have run.")
    expect(refund).toHaveBeenCalledOnce()
  })
})

describe("a new web chat message while an approval is pending", () => {
  it("denies the pending approval, answers the new message, and never runs the tool", async () => {
    const { handler, prompts, refund } = harness({ triggerHistory: { maxMessages: 20, source: "thread" } })
    const approvalId = await askForApproval(handler)
    const history = [user, pending(approvalId), userText("user-message-2", "actually, hello?")]

    const chunks = await send(handler, history)

    expect(chunks.filter(chunk => chunk.type === "error")).toEqual([])
    expect(chunks).toContainEqual(expect.objectContaining({ delta: "Done.", type: "text-delta" }))
    expect(refund).not.toHaveBeenCalled()

    const next = await send(handler, [...history, { id: "assistant-2", parts: [{ text: "Done.", type: "text" }], role: "assistant" }, userText("user-message-3", "hello again?")])

    expect(next.filter(chunk => chunk.type === "error")).toEqual([])
    expect(next).toContainEqual(expect.objectContaining({ delta: "Done.", type: "text-delta" }))
    expect(refund).not.toHaveBeenCalled()
    expect(JSON.stringify(prompts.at(-1))).toContain("The person sent a new message instead of answering this approval.")
  })

  it("refuses a later approval of the denied request", async () => {
    const { handler, refund } = harness({ triggerHistory: { maxMessages: 20, source: "thread" } })
    const approvalId = await askForApproval(handler)
    await send(handler, [user, pending(approvalId), userText("user-message-2", "actually, hello?")])

    const response = await handler(new Request("https://example.com/_vitehub/agents/support/chat", {
      body: JSON.stringify({ id: "thread-1", messages: answered(approvalId, true) }),
      headers: { "content-type": "application/json" },
      method: "POST",
    }), { agentName: "support" })

    expect(response.status).toBe(400)
    expect(refund).not.toHaveBeenCalled()
  })

  it("keeps the stored denial when a stale button changes the history to approval-responded", async () => {
    const { handler, prompts, refund } = harness({ triggerHistory: { maxMessages: 20, source: "thread" } })
    const approvalId = await askForApproval(handler)
    const newMessage = userText("user-message-2", "actually, hello?")
    await send(handler, [user, pending(approvalId), newMessage])

    const chunks = await send(handler, [
      ...answered(approvalId, true),
      newMessage,
      { id: "assistant-2", parts: [{ text: "Done.", type: "text" }], role: "assistant" },
      userText("user-message-3", "hello again?"),
    ])

    expect(chunks.filter(chunk => chunk.type === "error")).toEqual([])
    expect(chunks).toContainEqual(expect.objectContaining({ delta: "Done.", type: "text-delta" }))
    expect(JSON.stringify(prompts.at(-1))).toContain("The person sent a new message instead of answering this approval.")
    expect(refund).not.toHaveBeenCalled()
  })

  it("denies both approvals without granting the tool when a new message supersedes a local decision", async () => {
    const { handler, prompts, refund } = harness({ triggerHistory: { maxMessages: 20, source: "thread" } }, 2)
    const requests = (await send(handler, [user]))
      .filter(chunk => chunk.type === "tool-approval-request")
      .sort((left, right) => String(left.toolCallId).localeCompare(String(right.toolCallId)))
    expect(requests.map(chunk => chunk.toolCallId)).toEqual(["call-1", "call-2"])
    const assistant = {
      id: "assistant-1",
      parts: [
        answered(String(requests[0]!.approvalId), true)[1]!.parts[0],
        pending(String(requests[1]!.approvalId), "call-2").parts[0],
      ],
      role: "assistant",
    }

    const chunks = await send(handler, [user, assistant, userText("user-message-2", "actually, hello?")])

    expect(chunks.filter(chunk => chunk.type === "error")).toEqual([])
    expect(chunks).toContainEqual(expect.objectContaining({ delta: "Done.", type: "text-delta" }))
    const results = prompts.at(-1)?.flatMap(message => message.role === "tool" && Array.isArray(message.content) ? message.content : [])
    expect(results).toEqual(["call-1", "call-2"].map(toolCallId => expect.objectContaining({
      output: { type: "error-text", value: "The person sent a new message instead of answering this approval." },
      toolCallId,
      type: "tool-result",
    })))
    await askForApproval(handler)
    expect(refund).not.toHaveBeenCalled()
  })
})
