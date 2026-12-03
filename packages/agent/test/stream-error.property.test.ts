import fc from "fast-check"
import { describe, expect, it } from "vitest"

import { propertyRuns } from "../../internal/test-utils/property.ts"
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

describe("tool error text properties", { timeout: 120_000 }, () => {
  const secret = fc.stringMatching(/^sk-[a-z0-9]{6,12}$/)

  it("shows a tool error only as its code, or in full for a public diagnostic, and never quotes other error text (#5753)", async () => {
    const kind = fc.constantFrom("plain", "public", "other-diagnostic", "no-fix", "bad-code")
    await fc.assert(fc.asyncProperty(kind, secret, fc.constantFrom("CONNECTIONS_PROVIDER_FAILED", "AGENT_R0001", "MY_CODE"), async (shape, text, code) => {
      const message = `provider said ${text}`
      const diagnostic = agentDiagnostics.AGENT_R1016({ connection: "chatgpt", problem: text })
      const error = shape === "public"
        ? diagnostic
        : shape === "plain"
        ? new Error(message)
        : shape === "no-fix"
          ? Object.assign(new Error(message), { code })
          : shape === "bad-code"
            ? Object.assign(new Error(message), { code: `lower ${code}`, fix: "Fix it." })
            : Object.assign(new Error(message), { code, fix: "Fix it." })
      const shown = String(await toolErrorText(error))
      if (shape === "public") {
        expect(shown).toBe(`AGENT_R1016: The ChatGPT Connection cannot provide plan access (${text}).\nFix: ${diagnostic.fix}`)
      }
      else {
        expect(shown).not.toContain(text)
        expect(shown).not.toContain("Fix it.")
      }
    }), propertyRuns())
  })
})
