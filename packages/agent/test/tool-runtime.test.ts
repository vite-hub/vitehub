import { describe, expect, it, vi } from "vitest"
import * as v from "valibot"
import { createExecutionBudget } from "@vite-hub/runtime/internal/execution-budget"
import { executionBudgetOverride, markExecutionBudgetHandled } from "@vite-hub/runtime/internal/execution-budget"
import { inspectAgentTools } from "../src/tool-inspection.ts"
import {
  applyAgentToolPolicies,
  approveAgentToolRequest,
  copyToolWithOverrides,
  executeApprovedAgentTool,
  prepareAgentTools,
  withAgentToolExecutionBudget,
  withAgentToolStepReporting,
  withJsonCompatibleToolOutputs,
} from "../src/tool-runtime.ts"
import { withAgentToolJsonSchema } from "../src/tool-schema.ts"
import type { AgentToolExecutionContext } from "../src/types.ts"

describe("tool execution budgets", () => {
  it("spends one Invocation tool-call budget for generic Capability tools", async () => {
    const budget = createExecutionBudget({ maxToolCalls: 1 })
    const execute = vi.fn(async (input: unknown) => (input as { value: string }).value)
    const tools = withAgentToolExecutionBudget({
      lookup: { name: "lookup", execute },
    }, budget)

    await expect(tools.lookup.execute?.({ value: "first" })).resolves.toBe("first")
    await expect(tools.lookup.execute?.({ value: "second" })).rejects.toThrow("toolCalls")
    expect(execute).toHaveBeenCalledTimes(1)
    expect(budget.snapshot().usage.toolCalls).toBe(1)
  })

  it("leaves tools with owned budget accounting unchanged", async () => {
    const budget = createExecutionBudget({ maxToolCalls: 1 })
    const execute = vi.fn(async (_input: unknown) => "ok")
    const tool = {
      name: "shell",
      execute,
    }
    const spoofed = { ...tool, metadata: { vitehubExecutionBudget: "handled" } }
    const tools = withAgentToolExecutionBudget({ shell: spoofed }, budget)

    await expect(tools.shell.execute?.({})).resolves.toBe("ok")
    await expect(tools.shell.execute?.({})).rejects.toThrow("toolCalls")
    expect(execute).toHaveBeenCalledTimes(1)
    expect(budget.snapshot().usage.toolCalls).toBe(1)
  })

  it("keeps the internal handled marker through tool preparation wrappers", async () => {
    const budget = createExecutionBudget({ maxToolCalls: 1 })
    const tool = { name: "shell", execute: vi.fn(async (_input: unknown) => "ok") }
    markExecutionBudgetHandled(tool, budget)
    const prepared = withJsonCompatibleToolOutputs({ shell: tool }).shell
    const tools = withAgentToolExecutionBudget({ shell: prepared }, budget)

    await expect(tools.shell.execute?.({})).resolves.toBe("ok")
    await expect(tools.shell.execute?.({})).resolves.toBe("ok")
    expect(tool.execute).toHaveBeenCalledTimes(2)
    expect(budget.snapshot().usage.toolCalls).toBe(0)
  })

  it("does not reuse ownership across different budgets", async () => {
    const ownedBudget = createExecutionBudget({ maxToolCalls: 10 })
    const activeBudget = createExecutionBudget({ maxToolCalls: 1 })
    const tool = {
      name: "shell",
      execute: vi.fn(async (_input: unknown, context?: AgentToolExecutionContext & { [executionBudgetOverride]?: typeof activeBudget }) => {
        const override = context?.[executionBudgetOverride]
        ;(override ?? ownedBudget).recordToolCall()
        return "ok"
      }),
    }
    markExecutionBudgetHandled(tool, ownedBudget)

    const tools = withAgentToolExecutionBudget({ shell: tool }, activeBudget)
    await expect(tools.shell.execute?.({})).resolves.toBe("ok")
    await expect(tools.shell.execute?.({})).rejects.toThrow("toolCalls")
    expect(activeBudget.snapshot().usage.toolCalls).toBe(1)
    expect(ownedBudget.snapshot().usage.toolCalls).toBe(0)
  })
})

describe("tool accessor receivers", () => {
  it.each([true, false])("preserves private state through preparation (own accessor: %s)", async (own) => {
    const unrelated = vi.fn(() => { throw new Error("unrelated getter") })
    const symbol = Symbol("state")
    class Tool {
      #description = "Look up a record"
      name = "lookup"
      policy = () => "allow" as const
      execute = async () => ({ found: true })
      get description() { return this.#description }
      set description(value: string) { this.#description = value }
    }
    const tool = new Tool()
    if (own) {
      Object.defineProperty(tool, "description", {
        ...Object.getOwnPropertyDescriptor(Tool.prototype, "description"),
        configurable: false,
        enumerable: true,
      })
    }
    const state = new WeakMap([[tool, "private state"]])
    Object.defineProperty(tool, symbol, { get() { return state.get(this) }, enumerable: false })
    Object.defineProperty(tool, "unrelated", { get: unrelated })
    const report = vi.fn(async () => undefined)
    const prepared = withAgentToolStepReporting(withJsonCompatibleToolOutputs(applyAgentToolPolicies({ lookup: tool })!), report).lookup
    expect(Object.getPrototypeOf(prepared)).toBe(Tool.prototype)
    expect(prepared.description).toBe("Look up a record")
    expect(Reflect.get(prepared, symbol)).toBe("private state")
    expect(Object.getOwnPropertyDescriptor(prepared, "description")).toMatchObject({
      configurable: !own,
      enumerable: own,
      get: expect.any(Function),
      set: expect.any(Function),
    })
    prepared.description = "Updated description"
    expect(tool.description).toBe("Updated description")
    expect(inspectAgentTools({ lookup: prepared })?.[0]?.description).toBe("Updated description")
    await expect(prepared.execute()).resolves.toEqual({ found: true })
    expect(report).toHaveBeenCalledTimes(2)
    expect(unrelated).not.toHaveBeenCalled()
  })

  it("keeps explicit overrides and shadowing ahead of inherited accessors", () => {
    const getter = vi.fn(() => { throw new Error("shadowed getter") })
    const prototype = Object.defineProperty({}, "description", { get: getter })
    const tool = Object.create(prototype, { description: { value: "own", enumerable: true } })
    expect(copyToolWithOverrides(tool, {}).description).toBe("own")
    expect(copyToolWithOverrides(tool, { description: "override" }).description).toBe("override")
    expect(getter).not.toHaveBeenCalled()
  })

  it("preserves inherited accessors named __proto__ without changing the copy prototype", () => {
    const state = new WeakMap<object, string>()
    const prototype = Object.defineProperty({}, "__proto__", { get(this: object) { return state.get(this) } })
    const tool: object = Object.create(prototype)
    state.set(tool, "original state")
    const copy = copyToolWithOverrides(tool, {})
    expect(Object.getPrototypeOf(copy)).toBe(prototype)
    expect(Reflect.get(copy, "__proto__")).toBe("original state")
  })

  it("keeps platform prototype accessors on the copy's prototype chain", () => {
    const tool = { name: "lookup" }
    const copy = copyToolWithOverrides(tool, {})
    expect(Object.hasOwn(copy, "__proto__")).toBe(false)
    const prototype = { changed: true }
    Reflect.set(copy, "__proto__", prototype)
    expect(Object.getPrototypeOf(copy)).toBe(prototype)
    expect(Object.getPrototypeOf(tool)).toBe(Object.prototype)
  })

  it("defines shadowed own properties and overrides without triggering inherited setters", () => {
    const inheritedSetter = vi.fn(() => { throw new Error("inherited setter must not run") })
    const prototype = Object.defineProperty({}, "label", { configurable: true, set: inheritedSetter })
    const tool = Object.create(prototype, {
      label: { configurable: true, enumerable: true, value: "own", writable: true },
    })

    const copied = copyToolWithOverrides(tool, { label: "updated" })
    expect(copied.label).toBe("updated")
    expect(Object.getOwnPropertyDescriptor(copied, "label")?.value).toBe("updated")
    expect(inheritedSetter).not.toHaveBeenCalled()
  })

  it("prepares policy, output normalization, schema conversion, and step reporting in one pass", async () => {
    const budget = createExecutionBudget({ maxToolCalls: 1 })
    const reportToolStep = vi.fn(async () => undefined)
    const execute = vi.fn(async (input: unknown) => ({ echoed: (input as { value: string }).value, dropped: undefined }))
    const materializeExecute = vi.fn(async (_input: unknown) => ({ files: 1 }))
    const emailTool = {
      execute,
      inputSchema: v.object({ value: v.string() }),
      name: "email_send",
      policy: "require-approval" as const,
    }
    markExecutionBudgetHandled(emailTool, budget)

    const prepared = prepareAgentTools(
      {
        email_send: emailTool,
        materialize_sources: { execute: materializeExecute, name: "materialize_sources" },
      },
      { normalizeSchema: withAgentToolJsonSchema, reportToolStep },
    )

    expect(inspectAgentTools(prepared)?.find(item => item.name === "email_send")?.inputSchema).toMatchObject({
      properties: { value: { type: "string" } },
      required: ["value"],
      type: "object",
    })

    let request: unknown
    try {
      await prepared.email_send.execute!({ value: "hi" })
    }
    catch (error) {
      expect(error).toMatchObject({ code: "APPROVAL_REQUIRED" })
      request = (error as Error).cause
    }
    const grant = approveAgentToolRequest(request)!
    const budgeted = withAgentToolExecutionBudget(prepared, budget)

    await expect(executeApprovedAgentTool(budgeted.email_send, grant)).resolves.toEqual({ echoed: "hi" })
    expect(execute).toHaveBeenCalledOnce()
    expect(budget.snapshot().usage.toolCalls).toBe(0)
    expect(reportToolStep).toHaveBeenCalledWith(expect.objectContaining({
      toolResults: [expect.objectContaining({ output: { echoed: "hi" }, toolName: "email_send" })],
    }))

    reportToolStep.mockClear()
    await expect(prepared.materialize_sources.execute!({})).resolves.toEqual({ files: 1 })
    expect(reportToolStep).not.toHaveBeenCalled()
  })
})
