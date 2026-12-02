import { describe, expect, it } from "vitest"

import { agentDiagnostics } from "../src/agent-diagnostics.ts"
import { defineAgent } from "../src/index.ts"
import { streamAgentInline } from "../src/internal/agent-run.ts"

type Prompt = Array<{ role: string }>

const usage = {
  inputTokens: { cacheRead: 0, cacheWrite: 0, noCache: 1, total: 1 },
  outputTokens: { reasoning: 0, text: 1, total: 1 },
}

function stream(parts: unknown[]) {
  return { stream: new ReadableStream({ start(controller) { for (const part of parts) controller.enqueue(part); controller.close() } }) }
}

const lookupThenAnswerModel = {
  async doStream(options: { prompt: Prompt }) {
    if (options.prompt.some(message => message.role === "tool")) {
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
      { input: "{}", toolCallId: "call-1", toolName: "lookup", type: "tool-call" },
      { finishReason: { raw: "tool_calls", unified: "tool-calls" }, type: "finish", usage },
    ])
  },
  modelId: "tool-error-test",
  provider: "test",
  specificationVersion: "v3",
  supportedUrls: {},
}

async function toolErrorText(error: Error): Promise<unknown> {
  const agent = defineAgent({
    capabilities: [{
      id: "lookup",
      tools: {
        lookup: {
          description: "Look something up.",
          execute: () => { throw error },
          inputSchema: { additionalProperties: false, properties: {}, type: "object" },
          name: "lookup",
        },
      },
    }],
    // SAFETY: This object implements the AI SDK LanguageModelV3 methods that the Driver calls.
    driver: { model: lookupThenAnswerModel as never },
    runtime: false,
  })
  // SAFETY: A ui-message-stream output is a ReadableStream of UI message chunks.
  const output = await streamAgentInline(agent, { memo: (_key, create) => create(), runtime: "unknown", waitUntil: () => {} }, { prompt: "Look it up." }, { output: "ui-message-stream" }) as ReadableStream<{ errorText?: unknown, type?: unknown }>
  const chunks = []
  for await (const chunk of output) chunks.push(chunk)
  return chunks.find(chunk => chunk.type === "tool-output-error")?.errorText
}

describe("tool errors in a UI message stream", { timeout: 30_000 }, () => {
  it("shows the code, message, and fix of a ViteHub diagnostic on the tool card", async () => {
    const diagnostic = agentDiagnostics.AGENT_R1016({ connection: "chatgpt", problem: "sign-in" })
    expect(diagnostic.fix).toBeTruthy()

    await expect(toolErrorText(diagnostic)).resolves.toBe(`AGENT_R1016: The ChatGPT Connection cannot provide plan access (sign-in).\nFix: ${diagnostic.fix}`)
  })

  it("shows only the code of a diagnostic whose message can quote provider text", async () => {
    const providerFailure = Object.assign(new Error("The provider rejected key sk-live-secret."), { code: "CONNECTIONS_PROVIDER_FAILED", fix: "Reconnect the Connection." })

    await expect(toolErrorText(providerFailure)).resolves.toBe("CONNECTIONS_PROVIDER_FAILED: The operation failed. The server error with this code has the message and fix.")
  })

  it("hides other tool errors, which can quote a secret", async () => {
    await expect(toolErrorText(new Error("fetch https://api.example.com/?key=sk-live-secret failed"))).resolves.toBe("An error occurred.")
  })

  it("hides a diagnostic that relays the text of another layer", async () => {
    await expect(toolErrorText(agentDiagnostics.AGENT_R0857({ message: "provider said sk-live-secret" }))).resolves.toBe("An error occurred.")
  })
})
