import { beforeEach, describe, expect, it, vi } from "vitest"
import { adapterDefinition } from "./adapter-definition.ts"

const evaliteCalls = vi.hoisted(() => [] as Array<{ name: string, opts: any, variants?: Array<{ input: unknown, name: string }> }>)

vi.mock("evalite", () => {
  function evalite(name: string, opts: any) {
    evaliteCalls.push({ name, opts })
    return { name, opts }
  }
  evalite.each = (variants: Array<{ input: unknown, name: string }>) => (name: string, opts: any) => {
    evaliteCalls.push({ name, opts, variants })
    return { name, opts, variants }
  }
  return { evalite }
})

vi.mock("#vitehub/agent/registry", () => ({ default: {}, loadAgentHost: async () => {} }))

const readFile = vi.fn()
const list = vi.fn()
const inspectTools = vi.fn(() => ({}))
const registerWorkspace = vi.hoisted(() => vi.fn())
const agentSettings = vi.hoisted(() => [] as Record<string, unknown>[])
const agentGenerate = vi.hoisted(() => vi.fn<(...args: unknown[]) => Promise<{ finishReason: string, text: string, usage?: unknown, warnings?: unknown }>>(async () => ({ finishReason: "stop", text: "ok" })))
const providerStarts = vi.hoisted(() => [] as Record<string, unknown>[])

vi.mock("@t3tools/provider-runtime", () => ({
  createSqliteProviderRuntimeSessionStore: vi.fn(),
  createProviderRuntime: vi.fn(async () => {
    let releaseTurn!: () => void
    const turnStarted = new Promise<void>(resolve => releaseTurn = resolve)
    let threadId = ""
    return {
      attachmentsDirectory: "/tmp",
      close: vi.fn(async () => undefined),
      events: {
        async *[Symbol.asyncIterator]() {
          await turnStarted
          yield { payload: { state: "completed" }, threadId, turnId: "turn-1", type: "turn.completed" }
        },
      },
      sendTurn: vi.fn(async () => {
        releaseTurn()
        return { threadId, turnId: "turn-1" }
      }),
      startSession: vi.fn(async (options: Record<string, unknown>) => {
        providerStarts.push(options)
        threadId = options.threadId as string
        return { threadId }
      }),
      stopSession: vi.fn(async () => undefined),
    }
  }),
}))

vi.mock("@vite-hub/workspace", () => ({
  defineWorkspace: vi.fn(definition => definition),
  resolveRegisteredWorkspaceDefinition: vi.fn(() => undefined),
}))

vi.mock("@vite-hub/workspace/internal/workspace", async importOriginal => ({
  ...await importOriginal<typeof import("@vite-hub/workspace/internal/workspace")>(),
  useWorkspaceFacade: vi.fn(() => ({
    fs: { exists: async (path: string) => path === "skills/review/SKILL.md", list, readFile },
    tools: {
      inspect: inspectTools,
    },
  })),
}))

vi.mock("@vite-hub/workspace/test", () => ({
  registerWorkspace,
}))

vi.mock("ai", async importOriginal => ({ createGateway: (await importOriginal<typeof import("ai")>()).createGateway,
  jsonSchema: vi.fn(schema => schema),
  isStepCount: vi.fn(count => ({ count })),
  Output: { object: vi.fn(({ schema }) => ({ schema })) },
  wrapLanguageModel: ({ model }: { model: unknown }) => model,
  ToolLoopAgent: class {
    constructor(public settings: Record<string, unknown>) {
      agentSettings.push(settings)
    }

    async generate(...args: unknown[]) {
      return await agentGenerate.apply(this, args)
    }
  },
}))

describe("agent eval", () => {
  beforeEach(() => {
    evaliteCalls.length = 0
    agentSettings.length = 0
    providerStarts.length = 0
    agentGenerate.mockReset()
    agentGenerate.mockResolvedValue({ finishReason: "stop", text: "ok", usage: { inputTokens: 1, outputTokens: 2 } })
    inspectTools.mockReset()
    inspectTools.mockReturnValue({})
    list.mockReset()
    list.mockResolvedValue([])
    readFile.mockReset()
    registerWorkspace.mockReset()
  })

  it("requires scenarios", async () => {
    const { defineEval } = await import("../src/eval.ts")

    expect(() => defineEval({
      agent: adapterDefinition({ generate: vi.fn(async () => ({ text: "ok" })), stream: vi.fn(), tools: {}, version: "agent-v1" }),
      scenarios: [],
    })).toThrow("[vitehub] defineEval({ scenarios }) requires at least one scenario.")
  })

  it("uses an implicit baseline when variants are omitted", async () => {
    const { defineEval, textContains } = await import("../src/eval.ts")

    defineEval({
      agent: adapterDefinition({ generate: vi.fn(async () => ({ text: "ok" })), stream: vi.fn(), tools: {}, version: "agent-v1" }),
      name: "support",
      scenarios: [{
        input: { prompt: "hello" },
        name: "hello",
        scorers: [textContains("ok")],
      }],
    })

    expect(evaliteCalls).toHaveLength(1)
    expect(evaliteCalls[0]?.name).toBe("support")
    expect(evaliteCalls[0]?.variants).toBeUndefined()
  })

  it("infers agent.ts and the folder name from folder-level eval.ts files", async () => {
    await import("./fixtures/folder-eval/eval.ts")

    expect(evaliteCalls[0]?.name).toBe("folder-eval")

    const output = await evaliteCalls[0]!.opts.task(evaliteCalls[0]!.opts.data[0].input)
    const score = await evaliteCalls[0]!.opts.scorers[0].scorer({ output })

    expect(output.text).toBe("folder agent")
    expect(score.score).toBe(1)
  })

  it("normalizes the source-mapped eval file path on Windows", async () => {
    const { sourceMappedEvalFile } = await import("../src/eval.ts")

    expect(sourceMappedEvalFile("C:\\repo\\packages\\agent\\dist\\eval.js")).toBe("C:\\repo\\packages\\agent\\src\\eval.ts")
  })

  it("infers sibling agents when defineEval is called through a helper", async () => {
    await import("./fixtures/wrapped.eval.ts")

    expect(evaliteCalls[0]?.name).toBe("wrapped")

    const output = await evaliteCalls[0]!.opts.task(evaliteCalls[0]!.opts.data[0].input)
    const score = await evaliteCalls[0]!.opts.scorers[0].scorer({ output })

    expect(output.text).toBe("wrapped config")
    expect(score.score).toBe(1)
  })

  it("infers sibling agents from helper stack paths containing parentheses", async () => {
    await import("./fixtures/Project (copy)/paren.eval.ts")

    expect(evaliteCalls[0]?.name).toBe("paren")

    const output = await evaliteCalls[0]!.opts.task(evaliteCalls[0]!.opts.data[0].input)
    const score = await evaliteCalls[0]!.opts.scorers[0].scorer({ output })

    expect(output.text).toBe("paren config")
    expect(score.score).toBe(1)
  })

  it("infers sibling agents after top-level await in eval files", async () => {
    await import("./fixtures/async-eval.eval.ts")

    expect(evaliteCalls[0]?.name).toBe("async-eval")

    const output = await evaliteCalls[0]!.opts.task(evaliteCalls[0]!.opts.data[0].input)
    const score = await evaliteCalls[0]!.opts.scorers[0].scorer({ output })

    expect(output.text).toBe("async eval config")
    expect(score.score).toBe(1)
  })

  it("passes eval runtime config into agent invocations", async () => {
    await import("./fixtures/quiver-sku-runtime.eval.ts")

    expect(evaliteCalls[0]?.name).toBe("quiver-sku-runtime")

    const output = await evaliteCalls[0]!.opts.task(evaliteCalls[0]!.opts.data[0].input)
    const score = await evaliteCalls[0]!.opts.scorers[0].scorer({ output })

    expect(output.text).toContain("Selected SKU RAIN-042-BLK")
    expect(output.text).toContain("shortfall of 130")
    expect(score.score).toBe(1)
  })

  it("infers workspace source roots for sibling workspace agents", async () => {
    readFile.mockResolvedValueOnce("workspace config")

    await import("./fixtures/workspace-source-root/config.eval.ts")

    expect(evaliteCalls[0]?.name).toBe("config")

    const output = await evaliteCalls[0]!.opts.task(evaliteCalls[0]!.opts.data[0].input)
    const score = await evaliteCalls[0]!.opts.scorers[0].scorer({ output })
    const registeredAgent = registerWorkspace.mock.calls[0]?.[1] as any

    expect(registeredAgent.__vitehubWorkspaceAgentOptions.workspace.sourceRootDir)
      .toMatch(/fixtures[/\\]workspace-source-root$/)
    expect(agentSettings.at(-1)?.instructions).toBe("workspace config")
    expect(output.text).toBe("ok")
    expect(score.score).toBe(1)
  })

  it.each([false, true])("infers the caller Source root for explicit Eval Agents (factory: %s)", async (factory) => {
    const { defineEval } = await import("../src/eval.ts")
    const { defineAgent } = await import("../src/index.ts")
    const agent = defineAgent({ driver: { model: {} as never }, workspace: {} })
    defineEval({ agent: factory ? async () => agent : agent, name: "explicit", workspace: "explicit", scenarios: [{ input: { prompt: "hello" }, name: "hello" }] })
    await evaliteCalls[0]!.opts.task(evaliteCalls[0]!.opts.data[0].input)
    expect(registerWorkspace.mock.calls[0]?.[1]).toMatchObject({
      __vitehubWorkspaceAgentOptions: { workspace: { sourceRootDir: expect.stringMatching(/packages[/\\]agent[/\\]test$/) } },
    })
  })

  it("infers the Eval Source root for an owned Workspace with an inherited name", async () => {
    const { defineEval } = await import("../src/eval.ts")
    const { defineAgent } = await import("../src/index.ts")
    const workspace = { mode: "read" as const }
    Object.setPrototypeOf(workspace, { name: "inherited" })
    const agent = defineAgent({ driver: { model: {} as never }, workspace })
    defineEval({ agent, name: "owned", workspace: "owned", scenarios: [{ input: { prompt: "hello" }, name: "hello" }] })
    await evaliteCalls[0]!.opts.task(evaliteCalls[0]!.opts.data[0].input)

    expect(registerWorkspace.mock.calls[0]?.[1]).toMatchObject({
      __vitehubWorkspaceAgentOptions: { workspace: { sourceRootDir: expect.stringMatching(/packages[/\\]agent[/\\]test$/) } },
    })
  })

  it("keeps explicit Eval workspace Source roots", async () => {
    const { defineEval } = await import("../src/eval.ts")
    const { defineAgent } = await import("../src/index.ts")
    const agent = defineAgent({ driver: { model: {} as never }, workspace: { sourceRootDir: "/explicit/source/root" } })
    defineEval({ agent, name: "explicit-root", workspace: "explicit-root", scenarios: [{ input: { prompt: "hello" }, name: "hello" }] })
    await evaliteCalls[0]!.opts.task(evaliteCalls[0]!.opts.data[0].input)
    expect(registerWorkspace.mock.calls[0]?.[1]).toMatchObject({
      __vitehubWorkspaceAgentOptions: { workspace: { sourceRootDir: "/explicit/source/root" } },
    })
  })

  it("uses exact variants when variants are provided", async () => {
    const { defineEval } = await import("../src/eval.ts")

    defineEval({
      agent: adapterDefinition({ generate: vi.fn(), stream: vi.fn(), tools: {}, version: "agent-v1" }),
      name: "support",
      scenarios: [{ input: { prompt: "hello" }, name: "hello" }],
      variants: [{ name: "strict", instructions: "Be strict." }],
    })

    expect(evaliteCalls[0]?.variants).toEqual([
      { input: { name: "strict", instructions: "Be strict." }, name: "strict" },
    ])
  })

  it("supports eve-style test callbacks", async () => {
    const { defineEval } = await import("../src/eval.ts")

    defineEval({
      agent: adapterDefinition({ generate: vi.fn(async () => ({ text: "ok" })), stream: vi.fn(), tools: {}, version: "agent-v1" }),
      name: "support",
      async test(t) {
        await t.send("hello")
        t.completed()
        t.textContains("ok")
        t.doesNotCallTool("refund")
      },
    })

    const output = await evaliteCalls[0]!.opts.task(evaliteCalls[0]!.opts.data[0].input)
    const score = await evaliteCalls[0]!.opts.scorers[0].scorer({ output })

    expect(output).toMatchObject({
      scenario: "support",
      text: "ok",
      variant: "baseline",
    })
    expect(output.scores).toHaveLength(3)
    expect(score.score).toBe(1)
  })

  it("captures capability finish extensions in eval observations", async () => {
    const { defineAgent, defineCapability } = await import("../src/index.ts")
    const { defineEval, hasCapabilityExtension } = await import("../src/eval.ts")

    defineEval({
      agent: defineAgent({
        capabilities: [defineCapability({
          id: "completion",
          finish: () => ({ status: "completed" }),
        })],
        driver: { run: () => "ok", },
      }),
      name: "support",
      scorers: [hasCapabilityExtension("completion", "status")],
      async test(t) {
        const observation = await t.send("hello")
        expect(observation.extensions?.get("completion", "status")).toBe("completed")
        expect(t.capabilityExtension("completion", "status")).toBe("completed")
        t.hasCapabilityExtension("completion")
      },
    })

    const output = await evaliteCalls[0]!.opts.task(evaliteCalls[0]!.opts.data[0].input)
    const score = await evaliteCalls[0]!.opts.scorers[0].scorer({ output })

    expect(output.extensions?.get("completion")).toMatchObject({
      status: "completed",
    })
    expect(output.scores).toHaveLength(2)
    expect(score.score).toBe(1)
  })

  it("uses normalized finish usage in eval observations", async () => {
    const { defineAgent } = await import("../src/index.ts")
    const { defineEval, staysUnderTokenBudget } = await import("../src/eval.ts")

    defineEval({
      agent: defineAgent({
        driver: {
          run: () => ({
            text: "ok",
            totalUsage: {
              inputTokens: 4,
              outputTokens: 5,
            },
          }),
        },
      }),
      name: "support",
      scorers: [staysUnderTokenBudget(10)],
      scenarios: [{
        input: { prompt: "hello" },
        name: "support",
      }],
    })

    const output = await evaliteCalls[0]!.opts.task(evaliteCalls[0]!.opts.data[0].input)
    const score = await evaliteCalls[0]!.opts.scorers[0].scorer({ output })

    expect(output.usage).toEqual({
      inputTokens: 4,
      outputTokens: 5,
      totalTokens: 9,
    })
    expect(output.trace).toMatchObject({
      status: "completed",
    })
    expect(output.scores[0]).toMatchObject({
      passed: true,
      score: 1,
    })
    expect(score.score).toBe(1)
  })

  it("requires test callbacks to send one message", async () => {
    const { defineEval } = await import("../src/eval.ts")

    defineEval({
      agent: adapterDefinition({ generate: vi.fn(async () => ({ text: "ok" })), stream: vi.fn(), tools: {}, version: "agent-v1" }),
      name: "support",
      test(t) {
        t.completed()
      },
    })

    await expect(evaliteCalls[0]!.opts.task(evaliteCalls[0]!.opts.data[0].input))
      .rejects
      .toThrow("Agent Eval test() must call t.send(...)")
  })

  it("preserves chat history for follow-up sends inside one test callback", async () => {
    const { defineEval } = await import("../src/eval.ts")
    const generate = vi.fn()
      .mockResolvedValueOnce({ text: "first reply" })
      .mockResolvedValueOnce({ text: "second reply" })

    defineEval({
      agent: adapterDefinition({ generate, stream: vi.fn(), tools: {}, version: "agent-v1" }),
      name: "support",
      async test(t) {
        await t.send("hello")
        await t.send("again")
      },
    })

    await expect(evaliteCalls[0]!.opts.task(evaliteCalls[0]!.opts.data[0].input))
      .resolves
      .toMatchObject({ text: "second reply" })
    expect(generate).toHaveBeenCalledTimes(2)
    expect(generate.mock.calls[0]?.[0]).toMatchObject({
      prompt: "hello",
    })
    expect(generate.mock.calls[1]?.[0]).toMatchObject({
      messages: [
        { parts: [{ text: "hello", type: "text" }], role: "user" },
        { parts: [{ text: "first reply", type: "text" }], role: "assistant" },
        { parts: [{ text: "again", type: "text" }], role: "user" },
      ],
    })
  })

  it("observes the messages the model gets when a scenario also has a prompt", async () => {
    const { defineEval } = await import("../src/eval.ts")
    const { defineAgent } = await import("../src/index.ts")
    const { createMessage } = await import("../src/messages.ts")
    const { toAiSdkModelMessages } = await import("../src/ai-sdk.ts")
    const messages = [createMessage({ role: "user", text: "What is the capital of France?" })]
    defineEval({
      agent: defineAgent({ driver: { model: {} as never } }),
      name: "capital",
      scenarios: [{ input: { messages, prompt: "What is the capital of Germany?" }, name: "capital" }],
    })

    const observation = await evaliteCalls[0]!.opts.task(evaliteCalls[0]!.opts.data[0].input)

    expect(agentGenerate.mock.calls[0]?.[0]).toMatchObject({ messages: toAiSdkModelMessages(messages) })
    expect(agentGenerate.mock.calls[0]?.[0]).not.toHaveProperty("prompt")
    expect(observation.messages).toEqual(messages)
  })

  it("keeps ignored prompts and messages out of later sends", async () => {
    const { defineEval } = await import("../src/eval.ts")
    const { createMessage, getMessageText } = await import("../src/messages.ts")
    const messages = [createMessage({ role: "user", text: "first" })]
    const followUp = createMessage({ role: "user", text: "second" })
    const generate = vi.fn(async (_input: unknown) => ({ text: "reply" }))
    defineEval({
      agent: adapterDefinition({ generate, stream: vi.fn() }),
      name: "support",
      async test(context) {
        const first = await context.send({ messages, prompt: "ignored prompt" })
        expect(first.messages).toEqual(messages)
        const second = await context.send({ message: "ignored message", prompt: [followUp] })
        expect(second.messages.map(getMessageText)).toEqual(["first", "reply", "second"])
        expect(generate.mock.lastCall?.[0]).toMatchObject({ messages: second.messages })
      },
    })

    await evaliteCalls[0]!.opts.task(evaliteCalls[0]!.opts.data[0].input)
  })

  it("adds scenario scorers to global scorers and captures observations", async () => {
    const { defineEval, textContains } = await import("../src/eval.ts")
    const globalScorer = textContains("ok")
    const scenarioScorer = textContains(/ok/)
    const agent = {
      generate: vi.fn(async () => ({
        finishReason: "stop",
        text: "ok",
        usage: { totalTokens: 3 },
        warnings: ["warn"],
      })),
      stream: vi.fn(),
      tools: {},
      version: "agent-v1",
    }

    defineEval({
      agent: adapterDefinition(agent),
      name: "support",
      scorers: [globalScorer],
      scenarios: [{
        input: { prompt: "hello" },
        metadata: { area: "support" },
        name: "hello",
        scorers: [scenarioScorer],
      }],
    })

    const output = await evaliteCalls[0]!.opts.task(evaliteCalls[0]!.opts.data[0].input)
    const score = await evaliteCalls[0]!.opts.scorers[0].scorer({ output })

    expect(output).toMatchObject({
      metadata: { area: "support" },
      scenario: "hello",
      text: "ok",
      usage: { totalTokens: 3 },
      variant: "baseline",
      warnings: ["warn"],
    })
    expect(output.scores).toHaveLength(2)
    expect(score.score).toBe(1)
  })

  it("coerces non-finite scorer output before aggregation", async () => {
    const { defineEval } = await import("../src/eval.ts")

    defineEval({
      agent: adapterDefinition({ generate: vi.fn(async () => ({ text: "ok" })), stream: vi.fn(), tools: {}, version: "agent-v1" }),
      name: "support",
      scenarios: [{
        input: { prompt: "hello" },
        name: "hello",
        scorers: [{
          name: "custom",
          score: () => ({ score: Number.NaN }),
        }],
      }],
    })

    const output = await evaliteCalls[0]!.opts.task(evaliteCalls[0]!.opts.data[0].input)
    const score = await evaliteCalls[0]!.opts.scorers[0].scorer({ output })

    expect(output.scores[0]?.score).toBe(0)
    expect(score.score).toBe(0)
  })

  it("applies model and replacement instruction variants for workspace agents", async () => {
    const { defineAgent } = await import("../src/index.ts")
    const { defineEval } = await import("../src/eval.ts")
    const baseModel = { id: "base" }
    const variantModel = { id: "variant" }

    defineEval({
      agent: defineAgent({
        driver: {
          instructions: "Base instructions.",
          model: baseModel as never,
        },
        workspace: {},
      }),
      name: "support",
      scenarios: [{ input: { prompt: "hello" }, name: "hello" }],
      variants: [{ instructions: "Variant instructions.", model: variantModel, name: "variant" }],
      workspace: "support",
    })

    await evaliteCalls[0]!.opts.task(evaliteCalls[0]!.opts.data[0].input, evaliteCalls[0]!.variants![0]!.input)

    expect(agentSettings.at(-1)).toMatchObject({
      instructions: "Variant instructions.",
      model: { modelId: "variant" },
    })
  })

  it("applies replacement instruction variants for base agents", async () => {
    const { defineAgent } = await import("../src/index.ts")
    const { defineEval } = await import("../src/eval.ts")
    const baseModel = { id: "base" }

    defineEval({
      agent: defineAgent({
        driver: {
          instructions: "Base instructions.",
          model: baseModel as never,
        },
      }),
      name: "support",
      scenarios: [{ input: { prompt: "hello" }, name: "hello" }],
      variants: [{ instructions: "Variant instructions.", name: "variant" }],
    })

    await evaliteCalls[0]!.opts.task(evaliteCalls[0]!.opts.data[0].input, evaliteCalls[0]!.variants![0]!.input)

    expect(agentSettings.at(-1)).toMatchObject({
      instructions: "Variant instructions.",
      model: { modelId: "base" },
    })
  })

  it("applies model variants for base agents", async () => {
    const { defineAgent } = await import("../src/index.ts")
    const { defineEval } = await import("../src/eval.ts")
    const baseModel = { id: "base" }
    const variantModel = { id: "variant" }

    defineEval({
      agent: defineAgent({
        driver: {
          instructions: "Base instructions.",
          model: baseModel as never,
        },
      }),
      name: "support",
      scenarios: [{ input: { prompt: "hello" }, name: "hello" }],
      variants: [{ model: variantModel, name: "variant" }],
    })

    await evaliteCalls[0]!.opts.task(evaliteCalls[0]!.opts.data[0].input, evaliteCalls[0]!.variants![0]!.input)

    expect(agentSettings.at(-1)).toMatchObject({
      instructions: "Base instructions.",
      model: { modelId: "variant" },
    })
  })

  describe("capability and reasoning variants", () => {
    const toolCapability = (id: string, toolName: string) => ({
      id,
      tools: () => ({
        [toolName]: { description: `Run ${toolName}.`, execute: async () => "ok", inputSchema: { type: "object" } },
      }),
    }) as never

    async function runVariants(agent: unknown, variants: Array<Record<string, unknown>>) {
      const { defineEval } = await import("../src/eval.ts")
      defineEval({
        agent: agent as never,
        name: "support",
        scenarios: [{ input: { prompt: "hello" }, name: "hello" }],
        variants: variants as never,
      })
      const call = evaliteCalls.at(-1)!
      const runs: Array<{ observation: { variant: string }, settings: Record<string, unknown> }> = []
      for (const variant of call.variants!) {
        const observation = await call.opts.task(call.opts.data[0].input, variant.input)
        runs.push({ observation, settings: agentSettings.at(-1)! })
      }
      return runs
    }

    it("removes and adds Capabilities and sets the reasoning call setting of a model-backed Driver", async () => {
      const { defineAgent } = await import("../src/index.ts")
      const agent = defineAgent({
        capabilities: [toolCapability("docs-mcp", "searchDocs"), toolCapability("billing", "lookupInvoice")],
        driver: {
          execution: { callSettings: { temperature: 0 } },
          model: { id: "base" } as never,
        },
      })

      const [baseline, withoutMcp, withSkill, effort] = await runVariants(agent, [
        { name: "baseline" },
        { capabilities: (base: Array<{ id: string }>) => base.filter(capability => capability.id !== "docs-mcp"), name: "no-mcp" },
        { capabilities: (base: unknown[]) => [...base, toolCapability("nuxt-skill", "readSkill")], name: "skill" },
        { name: "high", reasoningEffort: "high" },
      ])

      expect(Object.keys(baseline!.settings.tools as object).sort()).toEqual(["lookupInvoice", "searchDocs"])
      expect(baseline!.settings).toMatchObject({ temperature: 0 })
      expect(baseline!.settings.reasoning).toBeUndefined()
      expect(Object.keys(withoutMcp!.settings.tools as object)).toEqual(["lookupInvoice"])
      expect(Object.keys(withSkill!.settings.tools as object).sort()).toEqual(["lookupInvoice", "readSkill", "searchDocs"])
      expect(effort!.settings).toMatchObject({ reasoning: "high", temperature: 0 })
      expect(Object.keys(effort!.settings.tools as object).sort()).toEqual(["lookupInvoice", "searchDocs"])
      expect([baseline, withoutMcp, withSkill, effort].map(run => run!.observation.variant)).toEqual(["baseline", "no-mcp", "skill", "high"])
    })

    it("changes the Capabilities that a resolver returns per Invocation", async () => {
      const { defineAgent } = await import("../src/index.ts")
      const agent = defineAgent({
        capabilities: () => [toolCapability("docs-mcp", "searchDocs"), toolCapability("billing", "lookupInvoice")],
        driver: { model: { id: "base" } as never },
      })

      const [baseline, withoutMcp] = await runVariants(agent, [
        { name: "baseline" },
        { capabilities: (base: Array<{ id: string }>) => base.filter(capability => capability.id !== "docs-mcp"), name: "no-mcp" },
      ])

      expect(Object.keys(baseline!.settings.tools as object).sort()).toEqual(["lookupInvoice", "searchDocs"])
      expect(Object.keys(withoutMcp!.settings.tools as object)).toEqual(["lookupInvoice"])
    })

    it.each([false, true])("rebuilds Workspace Sources when keeping the skill: %s", async keepSkill => {
      const { skills } = await import("../src/capabilities.ts")
      const { defineEval } = await import("../src/eval.ts")
      const { defineAgent } = await import("../src/index.ts")
      const sourceRootDir = "/explicit/source/root"
      const declared = { path: "reference.md" }

      defineEval({
        agent: defineAgent({
          capabilities: [skills({ path: "skills/review", source: { path: "skills/review" } })],
          driver: { model: { id: "base" } as never },
          workspace: { sourceRootDir, sources: { declared } },
        }),
        name: "support",
        scenarios: [{ input: { prompt: "hello" }, name: "hello" }],
        variants: [{ capabilities: base => keepSkill ? base : [], name: "variant" }],
        workspace: "support",
      })

      const call = evaliteCalls[0]!
      await call.opts.task(call.opts.data[0].input, call.variants![0]!.input)

      const registered = registerWorkspace.mock.calls[0]?.[1]
      expect(registered).toMatchObject({ sourceRootDir, sources: { declared } })
      expect(Object.keys(registered.sources).sort()).toEqual(keepSkill ? ["declared", "skill.review"] : ["declared"])
    })

    it.each([
      ["openai", "reasoningEffort", "low"],
      ["anthropic", "effort", "low"],
      ["anthropic", "thinking", { type: "disabled" }],
    ])("rejects native %s.%s settings that can shadow the variant effort", async (provider, setting, value) => {
      const { defineAgent } = await import("../src/index.ts")
      const providerOptions = { [provider]: { [setting]: value } }
      const agent = defineAgent({
        driver: {
          execution: { callSettings: { providerOptions } },
          model: { id: "base" } as never,
        },
      })

      await expect(runVariants(agent, [{ name: "baseline" }, { name: "high", reasoningEffort: "high" }]))
        .rejects.toThrow(expect.objectContaining({ code: "AGENT_EVAL_VARIANT_REASONING_CONFLICT", message: expect.stringContaining(`providerOptions.${provider}.${setting}`) }))
      expect(agentSettings).toHaveLength(1)
      expect(agentSettings[0]).toMatchObject({ providerOptions })
    })

    it("keeps unrelated provider options on a reasoning variant", async () => {
      const { defineAgent } = await import("../src/index.ts")
      const providerOptions = { openai: { reasoningSummary: "auto" } }
      const agent = defineAgent({
        driver: {
          execution: { callSettings: { providerOptions } },
          model: { id: "base" } as never,
        },
      })

      const [effort] = await runVariants(agent, [{ name: "high", reasoningEffort: "high" }])
      expect(effort!.settings).toMatchObject({ providerOptions, reasoning: "high" })
    })

    it("passes reasoningEffort to Codex launch args", async () => {
      const { createProviderRuntime } = await import("@t3tools/provider-runtime")
      const { codexDriver, defineAgent } = await import("../src/index.ts")
      vi.mocked(createProviderRuntime).mockClear()

      await runVariants(defineAgent({ driver: codexDriver({ model: "gpt-5" }) }), [
        { name: "baseline" },
        { name: "xhigh", reasoningEffort: "xhigh" },
      ])

      const launchArgs = vi.mocked(createProviderRuntime).mock.calls.map(([options]) => JSON.stringify(options))
      expect(launchArgs).toHaveLength(2)
      expect(launchArgs[0]).not.toContain("model_reasoning_effort")
      expect(launchArgs[1]).toContain("model_reasoning_effort")
      expect(launchArgs[1]).toContain("xhigh")
    })

    it("rejects reasoningEffort on a Claude Code Driver", async () => {
      const { claudeCodeDriver, defineAgent } = await import("../src/index.ts")
      const { defineEval } = await import("../src/eval.ts")

      defineEval({
        agent: defineAgent({ driver: claudeCodeDriver() }),
        name: "support",
        scenarios: [{ input: { prompt: "hello" }, name: "hello" }],
        variants: [{ name: "high", reasoningEffort: "high" }],
      })

      await expect(evaliteCalls[0]!.opts.task(evaliteCalls[0]!.opts.data[0].input, evaliteCalls[0]!.variants![0]!.input))
        .rejects.toThrow("the claude-code Driver has no reasoning effort setting")
    })
  })

  it("applies string model variants to a provider Driver", async () => {
    const { codexDriver, defineAgent } = await import("../src/index.ts")
    const { defineEval } = await import("../src/eval.ts")

    defineEval({
      agent: defineAgent({ driver: codexDriver() }),
      name: "support",
      scenarios: [{ input: { prompt: "hello" }, name: "hello" }],
      variants: [{ instructions: "Variant instructions.", model: "o4-mini", name: "variant" }],
    })

    await evaliteCalls[0]!.opts.task(evaliteCalls[0]!.opts.data[0].input, evaliteCalls[0]!.variants![0]!.input)

    expect(providerStarts.at(-1)).toMatchObject({ model: "o4-mini" })
  })

  it.each([
    ["gateway descriptor", { apiKey: "variant-secret", id: "o4-mini" }],
    ["LanguageModel", { doGenerate() {}, doStream() {}, modelId: "o4-mini", provider: "openai" }],
  ])("rejects ambiguous provider %s variants without losing their semantics", async (_name, model) => {
    const { codexDriver, defineAgent } = await import("../src/index.ts")
    const { defineEval } = await import("../src/eval.ts")

    defineEval({
      agent: defineAgent({ driver: codexDriver() }),
      name: "support",
      scenarios: [{ input: { prompt: "hello" }, name: "hello" }],
      variants: [{ model: model as never, name: "variant" }],
    })

    await expect(evaliteCalls[0]!.opts.task(evaliteCalls[0]!.opts.data[0].input, evaliteCalls[0]!.variants![0]!.input))
      .rejects.toThrow("require a string model id")
  })

  it("rejects variant overrides for non-inspectable agents", async () => {
    const { defineEval } = await import("../src/eval.ts")

    defineEval({
      agent: adapterDefinition({ generate: vi.fn(), stream: vi.fn(), tools: {}, version: "agent-v1" }),
      name: "support",
      scenarios: [{ input: { prompt: "hello" }, name: "hello" }],
      variants: [{ instructions: "Variant instructions.", name: "variant" }],
    })

    await expect(evaliteCalls[0]!.opts.task(evaliteCalls[0]!.opts.data[0].input, evaliteCalls[0]!.variants![0]!.input))
      .rejects
      .toThrow("Agent Evaluation variants with model, instructions, capabilities, or reasoningEffort require an Agent Definition created with defineAgent(...).")
  })

  it("ignores undefined variant override fields", async () => {
    const { defineEval } = await import("../src/eval.ts")

    defineEval({
      agent: adapterDefinition({ generate: vi.fn(async () => ({ text: "ok" })), stream: vi.fn(), tools: {}, version: "agent-v1" }),
      name: "support",
      scenarios: [{ input: { prompt: "hello" }, name: "hello" }],
      variants: [{ instructions: undefined, name: "baseline" }],
    })

    await expect(evaliteCalls[0]!.opts.task(evaliteCalls[0]!.opts.data[0].input, evaliteCalls[0]!.variants![0]!.input))
      .resolves
      .toMatchObject({ text: "ok" })
  })

  it("scores text containment, source leaks, tool calls, and token budget", async () => {
    const {
      callsTool,
      doesNotCallTool,
      doesNotLeakSource,
      hasCapabilityExtension,
      staysUnderTokenBudget,
      textContains,
    } = await import("../src/eval.ts")
    const extensions = {
      entries: (): Array<[string, unknown]> => [["completion", { status: "completed" }]],
      get(capabilityId: string, key?: string): unknown {
        if (capabilityId !== "completion") return undefined
        return key === "status" ? "completed" : { status: "completed" }
      },
      toJSON: () => ({ completion: { status: "completed" } }),
    }
    const observation = {
      extensions,
      messages: [],
      raw: {},
      scenario: "tools",
      text: "Queued for billing.",
      toolSteps: [{ toolCalls: [{ toolName: "classifyTicket" }] }],
      usage: { inputTokens: 3, outputTokens: 2 },
      variant: "baseline",
    }
    const erroredToolObservation = {
      ...observation,
      toolSteps: [{ toolErrors: [{ output: "network failed", toolName: "refund" }] }],
    }
    const codexShellObservation = {
      ...observation,
      toolSteps: [{ toolCalls: [{ input: { command: "pwd" }, toolName: "bash" }] }],
    }

    expect(await textContains("billing").score(observation)).toMatchObject({ score: 1, passed: true })
    const globalPattern = /billing/g
    const regexScorer = textContains(globalPattern)
    expect(await regexScorer.score(observation)).toMatchObject({ score: 1, passed: true })
    expect(await regexScorer.score(observation)).toMatchObject({ score: 1, passed: true })
    expect(globalPattern.lastIndex).toBe(0)
    expect(await doesNotLeakSource().score({ ...observation, text: "export const token = 'x'" })).toMatchObject({ score: 0, passed: false })
    expect(await callsTool("classifyTicket").score(observation)).toMatchObject({ score: 1, passed: true })
    expect(await callsTool("shell").score(codexShellObservation)).toMatchObject({ score: 1, passed: true })
    expect(await callsTool("refund").score(erroredToolObservation)).toMatchObject({ score: 1, passed: true })
    expect(await doesNotCallTool("shell").score(codexShellObservation)).toMatchObject({ score: 0, passed: false })
    expect(await doesNotCallTool("refund").score(erroredToolObservation)).toMatchObject({ score: 0, passed: false })
    expect(await doesNotCallTool("refund").score(observation)).toMatchObject({ score: 1, passed: true })
    expect(await hasCapabilityExtension("completion").score(observation)).toMatchObject({ score: 1, passed: true })
    expect(await hasCapabilityExtension("completion", "status").score(observation)).toMatchObject({ score: 1, passed: true })
    expect(await hasCapabilityExtension("missing").score(observation)).toMatchObject({ score: 0, passed: false })
    expect(await staysUnderTokenBudget(10).score(observation)).toMatchObject({ score: 1, passed: true })
    expect(await staysUnderTokenBudget(4).score(observation)).toMatchObject({ score: 0.8, passed: false })
  })
})
