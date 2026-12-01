import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { pathToFileURL } from "node:url"

import { DefaultChatTransport, lastAssistantMessageIsCompleteWithApprovalResponses } from "ai"
import { optional, strictObject, string, unknown } from "valibot"
import { effectScope } from "vue"
import { afterAll, afterEach, describe, expect, it, vi } from "vitest"

import { defineChatCapability } from "../src/chat-trigger.ts"
import { defineAgent } from "../src/index.ts"
import { createDefaultAgentInvocations } from "../src/invocations/default-core.ts"
import { createChannelChatRouteHandler } from "../src/server/internal.ts"
import { useAgent, useChat } from "../src/vue.ts"

import type { UIMessage } from "ai"
import type { AgentInvocationsSetting } from "../src/invocations/app.ts"

type Prompt = Array<{ content: unknown, role: string }>

const api = "https://example.com/_vitehub/agents/support/chat"
const usage = { inputTokens: { cacheRead: 0, cacheWrite: 0, noCache: 1, total: 1 }, outputTokens: { reasoning: 0, text: 1, total: 1 } }
const directory = mkdtempSync(join(tmpdir(), "vitehub-resumable-actions-"))
let journals = 0

afterAll(() => rmSync(directory, { force: true, recursive: true }))
afterEach(() => vi.unstubAllGlobals())

function stream(parts: unknown[]) {
  return { stream: new ReadableStream({ start(controller) { for (const part of parts) controller.enqueue(part); controller.close() } }) }
}

function text(value: string) {
  return stream([
    { type: "stream-start", warnings: [] },
    { id: "text-1", type: "text-start" },
    { delta: value, id: "text-1", type: "text-delta" },
    { id: "text-1", type: "text-end" },
    { finishReason: { raw: "stop", unified: "stop" }, type: "finish", usage },
  ])
}

function toolCall(toolCallId: string, toolName: string) {
  return stream([
    { type: "stream-start", warnings: [] },
    { input: "{}", toolCallId, toolName, type: "tool-call" },
    { finishReason: { raw: "tool_calls", unified: "tool-calls" }, type: "finish", usage },
  ])
}

function toolResults(prompt: Prompt): string[] {
  return prompt.flatMap(message => message.role === "tool" && Array.isArray(message.content)
    ? message.content.flatMap(part => typeof part === "object" && part !== null && "toolCallId" in part && (part as { type?: string }).type === "tool-result" ? [String(part.toolCallId)] : [])
    : [])
}

function lastUserText(prompt: Prompt): string {
  const user = prompt.findLast(message => message.role === "user")
  return JSON.stringify(user?.content ?? "")
}

function scriptedModelWithTwoRefundApprovals() {
  const model = {
    calls: 0,
    failNext: false,
    async doStream(options: { prompt: Prompt }) {
      model.calls += 1
      if (model.failNext) {
        model.failNext = false
        throw new Error("The model is down.")
      }
      const results = toolResults(options.prompt)
      if (results.includes("call-notify")) return text("Done.")
      if (results.includes("call-refund")) return toolCall("call-notify", "notify")
      if (lastUserText(options.prompt).includes("refund")) return toolCall("call-refund", "refund")
      return text(`Answer ${model.calls}: ${lastUserText(options.prompt).includes("Italy") ? "Italy" : "France"}`)
    },
    modelId: "resumable-actions-test",
    provider: "test",
    specificationVersion: "v3",
    supportedUrls: {},
  }
  return model
}

function approvalTool(name: string, execute: () => Promise<unknown>) {
  return { description: `Run ${name}.`, execute, inputSchema: { properties: {}, type: "object" }, name, policy: "require-approval" }
}

function harness(scope: "off" | "process" | "shared") {
  const model = scriptedModelWithTwoRefundApprovals()
  const refund = vi.fn(async () => ({ refunded: true }))
  const notify = vi.fn(async () => ({ notified: true }))
  const invocations: AgentInvocationsSetting | undefined = scope === "shared"
    ? createDefaultAgentInvocations({
        databaseUrl: pathToFileURL(join(directory, `journal-${++journals}.sqlite`)).href,
        env: {},
        libsql: () => import("../src/invocations/default-libsql.ts"),
        projectRoot: directory,
      })
    : undefined
  const agent = defineAgent({
    capabilities: [
      defineChatCapability(),
      { id: "refunds", tools: { notify: approvalTool("notify", notify), refund: approvalTool("refund", refund) } },
    ],
    // SAFETY: This object implements the AI SDK LanguageModelV3 methods that the Driver calls.
    driver: { execution: { workspaceFallback: false }, model: model as never },
    invoker: { resolve: () => ({ id: "user-1", kind: "user" }) },
    ...(invocations ? { invocations } : {}),
    runtime: false,
  })
  const handler = createChannelChatRouteHandler(
    // SAFETY: The test passes only the route options that these chat actions read.
    agent as never,
    {
      admission: {
        authenticate: () => "user-1",
        ...(scope === "off" ? { body: strictObject({ id: string(), messageId: optional(string()), messages: unknown(), trigger: string() }) } : {}),
      },
      ...(scope === "off" ? {} : { resumable: { owner: () => "user-1", scope } }),
    },
  )
  const requests: Array<{ method: string, url: string, body?: Record<string, unknown> }> = []
  vi.stubGlobal("fetch", async (input: string | URL | Request, init?: RequestInit) => {
    const request = new Request(input, init)
    const body = request.method === "POST" ? await request.clone().json() as Record<string, unknown> : undefined
    requests.push({ method: request.method, url: request.url, ...(body ? { body } : {}) })
    return await handler(request, { agentName: "support" })
  })
  return { model, notify, refund, requests }
}

function answer(messages: UIMessage[]): string {
  return messages.at(-1)?.parts.flatMap(part => part.type === "text" ? [part.text] : []).join("") ?? ""
}

function openChat(id: string, sendAutomaticallyWhen?: typeof lastAssistantMessageIsCompleteWithApprovalResponses) {
  const scope = effectScope()
  const chat = scope.run(() => useChat(useAgent("support"), { api, id, ...(sendAutomaticallyWhen ? { sendAutomaticallyWhen } : {}) }))!
  return { chat, close: () => scope.stop() }
}

it("keeps a custom transport's request compatible with strict admission", async () => {
  harness("off")
  const scope = effectScope()
  const chat = scope.run(() => useChat(useAgent("support"), { transport: new DefaultChatTransport({ api }) }))!
  await chat.sendMessage({ text: "Hello" })
  expect(answer(chat.messages.value)).toBe("Answer 1: France")
  scope.stop()
})

describe.each(["off", "process", "shared"] as const)("web chat actions with resumable %s", (scope) => {
  it("regenerates an answer with a new model call", async () => {
    const { model } = harness(scope)
    const { chat, close } = openChat(`regenerate-${scope}`)

    await chat.sendMessage({ text: "What is the capital of France?" })
    expect(answer(chat.messages.value)).toBe("Answer 1: France")
    await chat.regenerate()

    expect(answer(chat.messages.value)).toBe("Answer 2: France")
    expect(model.calls).toBe(2)
    close()
  })

  it("answers an edited question", async () => {
    harness(scope)
    const { chat, close } = openChat(`edit-${scope}`)

    await chat.sendMessage({ text: "What is the capital of France?" })
    const question = chat.messages.value.find(message => message.role === "user")!
    await chat.sendMessage({ messageId: question.id, text: "What is the capital of Italy?" })

    expect(answer(chat.messages.value)).toBe("Answer 2: Italy")
    close()
  })

  it("runs a retry after an error", async () => {
    const { model } = harness(scope)
    const { chat, close } = openChat(`retry-${scope}`)
    model.failNext = true

    await chat.sendMessage({ text: "What is the capital of France?" })
    expect(answer(chat.messages.value)).not.toContain("Answer")
    await chat.regenerate()

    expect(answer(chat.messages.value)).toBe("Answer 2: France")
    expect(chat.error.value).toBeUndefined()
    close()
  })

  it("runs a second approved tool", async () => {
    const { notify, refund } = harness(scope)
    const { chat, close } = openChat(`approvals-${scope}`, lastAssistantMessageIsCompleteWithApprovalResponses)
    const approve = async (toolCallId: string) => {
      await vi.waitFor(() => expect(chat.status.value, String(chat.error.value)).toBe("ready"))
      const part = chat.messages.value.at(-1)!.parts.find(item => "toolCallId" in item && item.toolCallId === toolCallId && item.state === "approval-requested")
      expect(part, JSON.stringify(chat.messages.value.at(-1)?.parts)).toBeDefined()
      await chat.addToolApprovalResponse({ approved: true, id: (part as { approval: { id: string } }).approval.id })
    }

    await chat.sendMessage({ text: "Please refund my order." })
    await approve("call-refund")
    await vi.waitFor(() => expect(refund).toHaveBeenCalledOnce())
    await approve("call-notify")

    await vi.waitFor(() => expect(notify).toHaveBeenCalledOnce())
    await vi.waitFor(() => expect(answer(chat.messages.value)).toBe("Done."))
    close()
  })
})
