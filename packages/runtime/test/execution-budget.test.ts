import { describe, expect, it, vi } from "vitest"

import type { ExecutionBudget } from "../src/index.ts"
import { useFakeTimers } from "./support/lifecycle.ts"
import { createTrackedBudget } from "./support/runtime.ts"

type ChargeOperation = "consume" | "recordInputBytes" | "recordOutputBytes" | "recordRetry" | "recordToolCall"

function chargeBudget(budget: ExecutionBudget, operation: ChargeOperation): void {
  if (operation === "consume") budget.consume("toolCalls")
  else budget[operation](1)
}

describe("ExecutionBudget", () => {
  describe.each(["root", "child"] as const)("%s deadline before timer delivery", (kind) => {
    it.each(["consume", "recordInputBytes", "recordOutputBytes", "recordRetry", "recordToolCall"] as const)("rejects %s without charging usage", (operation) => {
      useFakeTimers()
      const deadlineAt = Date.now() + 1_000
      const root = createTrackedBudget({ deadlineAt: kind === "root" ? deadlineAt : deadlineAt + 1_000 })
      const budget = kind === "root" ? root : root.child({ deadlineAt })
      const descendant = budget.child()
      vi.setSystemTime(deadlineAt)
      expect(budget.signal.aborted).toBe(false)

      expect(() => chargeBudget(budget, operation)).toThrow("deadline exceeded")
      expect(budget.signal.reason).toMatchObject({ name: "TimeoutError" })
      expect(descendant.signal.reason).toBe(budget.signal.reason)
      expect(root.snapshot().usage).toEqual({ inputBytes: 0, outputBytes: 0, retries: 0, toolCalls: 0 })
      if (kind === "child") expect(() => root.recordToolCall()).not.toThrow()
    })
  })

  describe.each(["root", "parent"] as const)("inherited %s deadline before timer delivery", (kind) => {
    it.each(["consume", "recordInputBytes", "recordOutputBytes", "recordRetry", "recordToolCall"] as const)("cancels the deadline owner's subtree before %s", (operation) => {
      useFakeTimers()
      const deadlineAt = Date.now() + 1_000
      const root = createTrackedBudget({ deadlineAt: kind === "root" ? deadlineAt : deadlineAt + 1_000 })
      const owner = kind === "root" ? root : root.child({ deadlineAt })
      const rootSibling = root.child()
      const child = owner.child()
      const budget = child.child()
      const sibling = owner.child()
      const descendant = budget.child()
      root.recordToolCall(3)
      const usage = root.snapshot().usage
      vi.setSystemTime(deadlineAt)
      expect(owner.signal.aborted).toBe(false)

      expect(() => chargeBudget(budget, operation)).toThrow("deadline exceeded")
      expect(owner.signal.reason).toMatchObject({ name: "TimeoutError" })
      for (const cancelled of [owner, child, budget, sibling, descendant]) {
        expect(cancelled.signal.aborted).toBe(true)
        expect(cancelled.signal.reason).toBe(owner.signal.reason)
        expect(cancelled.snapshot().usage).toEqual(usage)
      }
      expect(root.snapshot().usage).toEqual(usage)
      if (kind === "root") expect(rootSibling.signal.reason).toBe(owner.signal.reason)
      else {
        for (const active of [root, rootSibling]) {
          expect(active.signal.aborted).toBe(false)
          expect(() => active.recordToolCall()).not.toThrow()
        }
      }
    })
  })

  it.each([0, 1_000])("preserves ancestor deadline ownership when a child deadline is %s ms later", (offset) => {
    useFakeTimers()
    const deadlineAt = Date.now() + 1_000
    const root = createTrackedBudget({ deadlineAt })
    const child = root.child({ deadlineAt: deadlineAt + offset })
    const sibling = root.child()
    vi.setSystemTime(deadlineAt)
    expect(() => child.recordToolCall()).toThrow("deadline exceeded")
    expect(root.signal.reason).toMatchObject({ name: "TimeoutError" })
    expect(child.signal.reason).toBe(root.signal.reason)
    expect(sibling.signal.reason).toBe(root.signal.reason)
    expect(root.snapshot().usage).toEqual({ inputBytes: 0, outputBytes: 0, retries: 0, toolCalls: 0 })
  })

  it("uses one timer per distinct deadline owner", () => {
    useFakeTimers()
    const deadlineAt = Date.now() + 1_000
    const root = createTrackedBudget({ deadlineAt })
    const sibling = root.child({ deadlineAt })
    const early = root.child({ deadlineAt: deadlineAt - 500 })
    const children = Array.from({ length: 16 }, () => early.child())

    expect(vi.getTimerCount()).toBe(2)
    vi.advanceTimersByTime(500)
    expect(early.signal.reason).toMatchObject({ name: "TimeoutError" })
    for (const child of children) expect(child.signal.reason).toBe(early.signal.reason)
    expect(sibling.signal.aborted).toBe(false)
    vi.advanceTimersByTime(500)
    expect(root.signal.reason).toMatchObject({ name: "TimeoutError" })
    expect(sibling.signal.reason).toBe(root.signal.reason)
  })

  it("immediately cancels a child created after its inherited deadline before timer delivery", () => {
    useFakeTimers()
    const deadlineAt = Date.now() + 1_000
    const root = createTrackedBudget({ deadlineAt })
    vi.setSystemTime(deadlineAt)
    expect(root.child().signal.reason).toMatchObject({ name: "TimeoutError" })
    expect(root.signal.aborted).toBe(false)
  })

  it("chains long root and child deadlines without timer overflow", () => {
    useFakeTimers()
    const duration = 2_147_483_647 + 100
    const root = createTrackedBudget({ deadlineAt: Date.now() + duration })
    const child = createTrackedBudget().child({ deadlineAt: Date.now() + duration })
    vi.advanceTimersByTime(2_147_483_647)
    expect(root.signal.aborted).toBe(false)
    expect(child.signal.aborted).toBe(false)
    vi.advanceTimersByTime(100)
    expect(root.signal.aborted).toBe(true)
    expect(child.signal.aborted).toBe(true)
  })

  it("tracks bounded tool, byte, and retry usage", () => {
    const budget = createTrackedBudget({ maxInputBytes: 10, maxOutputBytes: 12, maxRetries: 1, maxToolCalls: 2 })
    budget.recordToolCall(4)
    budget.recordOutputBytes(5)
    budget.recordRetry()

    expect(budget.snapshot()).toMatchObject({
      remaining: { inputBytes: 6, outputBytes: 7, retries: 0, toolCalls: 1 },
      usage: { inputBytes: 4, outputBytes: 5, retries: 1, toolCalls: 1 },
    })
    expect(() => budget.recordRetry()).toThrow(expect.objectContaining({ code: "RUNTIME_EXECUTION_BUDGET_EXCEEDED" }))
    expect(budget.snapshot().cancelled).toBe(true)
    expect(() => budget.recordToolCall(7)).toThrow("retries")
    expect(budget.signal.aborted).toBe(true)
    const inputBudget = createTrackedBudget({ maxInputBytes: 6 })
    expect(() => inputBudget.recordToolCall(7)).toThrow("inputBytes")
  })

  it.each([Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY, -1])("rejects invalid tool input bytes %s without charging or cancelling", (inputBytes) => {
    const budget = createTrackedBudget({ maxInputBytes: 3, maxToolCalls: 1 })
    expect(() => budget.recordToolCall(inputBytes)).toThrowError(expect.objectContaining({ code: "RUNTIME_EXECUTION_BUDGET_AMOUNT_INVALID" }))
    expect(budget.snapshot().usage).toEqual({ inputBytes: 0, outputBytes: 0, retries: 0, toolCalls: 0 })
    expect(budget.signal.aborted).toBe(false)

    budget.recordToolCall(3)
    expect(budget.snapshot().usage).toMatchObject({ inputBytes: 3, toolCalls: 1 })
  })

  it.each([undefined, 0])("allows a tool call with %s input bytes after the parent's byte usage exceeds the child's limit", (inputBytes) => {
    const budget = createTrackedBudget({ maxInputBytes: 3 })
    budget.recordInputBytes(3)
    const child = budget.child({ maxInputBytes: 0 })
    child.recordToolCall(inputBytes)
    expect(budget.snapshot().usage).toMatchObject({ inputBytes: 3, toolCalls: 1 })
    expect(child.signal.aborted).toBe(false)
  })

  it("aborts on byte exhaustion and detaches external cancellation listeners", () => {
    const controller = new AbortController()
    const removeListener = vi.spyOn(controller.signal, "removeEventListener")
    const budget = createTrackedBudget({ maxOutputBytes: 1, signal: controller.signal })

    expect(() => budget.recordOutputBytes(2)).toThrow(expect.objectContaining({ code: "RUNTIME_EXECUTION_BUDGET_EXCEEDED" }))
    expect(budget.signal.aborted).toBe(true)
    expect(removeListener).toHaveBeenCalled()
  })

  it.each(["inputBytes", "outputBytes", "retries", "toolCalls"] as const)("aborts concurrent work when public consume exhausts %s without charging the failed attempt", counter => {
    const controller = new AbortController()
    const removeListener = vi.spyOn(controller.signal, "removeEventListener")
    const budget = createTrackedBudget({ maxInputBytes: 1, maxOutputBytes: 1, maxRetries: 1, maxToolCalls: 1, signal: controller.signal })
    const child = budget.child()
    budget.consume(counter)
    const usage = budget.snapshot().usage

    expect(() => budget.consume(counter)).toThrow(expect.objectContaining({ code: "RUNTIME_EXECUTION_BUDGET_EXCEEDED" }))
    expect(budget.signal.aborted).toBe(true)
    expect(budget.signal.reason).toMatchObject({ code: "RUNTIME_EXECUTION_BUDGET_EXCEEDED", fix: expect.stringContaining("executionBudget") })
    expect(child.signal.aborted).toBe(true)
    expect(child.signal.reason).toBe(budget.signal.reason)
    expect(budget.snapshot().usage).toEqual(usage)
    expect(removeListener).toHaveBeenCalled()
  })

  it("does not cancel public consume for an invalid amount", () => {
    const budget = createTrackedBudget({ maxInputBytes: 1 })
    expect(() => budget.consume("inputBytes", -1)).toThrowError(expect.objectContaining({ code: "RUNTIME_EXECUTION_BUDGET_AMOUNT_INVALID" }))
    expect(budget.signal.aborted).toBe(false)
    expect(budget.snapshot().usage.inputBytes).toBe(0)
  })

  it("derives a stricter child while sharing parent usage and cancellation", () => {
    const controller = new AbortController()
    const budget = createTrackedBudget({ maxToolCalls: 4, signal: controller.signal })
    const child = budget.child({ maxToolCalls: 1 })

    child.recordToolCall()
    expect(child.snapshot().remaining.toolCalls).toBe(0)
    expect(budget.snapshot().usage.toolCalls).toBe(1)
    expect(() => child.recordToolCall()).toThrow(expect.objectContaining({ code: "RUNTIME_EXECUTION_BUDGET_EXCEEDED" }))

    controller.abort(new Error("cancelled"))
    expect(child.snapshot().cancelled).toBe(true)
    expect(() => budget.recordToolCall()).toThrow("cancelled")
  })

  it.each(["cancel", "external signal"])("propagates parent %s to existing and new descendants only", source => {
    const external = new AbortController()
    const root = createTrackedBudget()
    const parent = root.child({ signal: external.signal })
    const sibling = root.child()
    const grandchild = parent.child()
    const descendant = grandchild.child()
    const reason = new Error("stop this subtree")

    if (source === "cancel") parent.cancel(reason)
    else external.abort(reason)

    for (const budget of [parent, grandchild, descendant, parent.child(), grandchild.child()]) {
      expect(budget.signal.aborted).toBe(true)
      expect(budget.signal.reason).toBe(reason)
      expect(budget.snapshot().cancelled).toBe(true)
      expect(() => budget.recordToolCall()).toThrow(reason)
    }
    expect(root.snapshot().usage.toolCalls).toBe(0)
    for (const budget of [root, sibling]) {
      expect(budget.signal.aborted).toBe(false)
      expect(() => budget.recordToolCall()).not.toThrow()
    }
    expect(root.snapshot().usage.toolCalls).toBe(2)
  })

  it("keeps failed compound usage atomic and honors child signals and deadlines", async () => {
    const budget = createTrackedBudget({ maxInputBytes: 3, maxToolCalls: 2 })
    expect(() => budget.recordToolCall(4)).toThrow(expect.objectContaining({ code: "RUNTIME_EXECUTION_BUDGET_EXCEEDED" }))
    expect(budget.snapshot().usage).toEqual({ inputBytes: 0, outputBytes: 0, retries: 0, toolCalls: 0 })

    const signal = AbortSignal.timeout(5)
    const child = budget.child({ signal, deadlineAt: Date.now() + 50 })
    await new Promise(resolve => setTimeout(resolve, 15))
    expect(child.signal.aborted).toBe(true)
  })

  it("aborts at its deadline and exposes enforcement state", async () => {
    const budget = createTrackedBudget({ deadlineAt: Date.now() + 5 })
    await new Promise(resolve => setTimeout(resolve, 15))
    expect(budget.signal.aborted).toBe(true)
    expect(budget.snapshot().remaining.timeMs).toBe(0)
  })

  it("disposes deadline timers and external abort listeners, including child budgets", () => {
    useFakeTimers()
    const external = new AbortController()
    const budget = createTrackedBudget({ signal: external.signal, deadlineAt: Date.now() + 1_000 })
    const child = budget.child({ signal: external.signal, deadlineAt: Date.now() + 2_000 })

    expect(vi.getTimerCount()).toBe(1)
    budget.dispose()
    budget.dispose()
    expect(vi.getTimerCount()).toBe(0)

    external.abort(new Error("late cancellation"))
    vi.setSystemTime(Date.now() + 3_000)
    expect(budget.signal.aborted).toBe(false)
    expect(child.signal.aborted).toBe(false)
    expect(() => budget.recordToolCall()).not.toThrow()
    expect(() => child.recordToolCall()).not.toThrow()
  })

  it("does not reacquire resources when a child is created after disposal", () => {
    useFakeTimers()
    const external = new AbortController()
    const budget = createTrackedBudget({ signal: external.signal })
    budget.dispose()

    const child = budget.child({ signal: external.signal, deadlineAt: Date.now() + 1_000 })
    expect(vi.getTimerCount()).toBe(0)
    expect(child.signal.aborted).toBe(false)

    external.abort(new Error("late cancellation"))
    expect(child.signal.aborted).toBe(false)
    expect(() => child.recordToolCall()).not.toThrow()
  })

  it("rejects undefined byte amounts on recordInputBytes and recordOutputBytes while defaulting consume()", () => {
    const budget = createTrackedBudget()
    expect(() => Reflect.apply(budget.recordInputBytes, budget, [undefined]))
      .toThrow(expect.objectContaining({ code: "RUNTIME_EXECUTION_BUDGET_AMOUNT_INVALID" }))
    expect(() => Reflect.apply(budget.recordOutputBytes, budget, [undefined]))
      .toThrow(expect.objectContaining({ code: "RUNTIME_EXECUTION_BUDGET_AMOUNT_INVALID" }))
    budget.consume("retries")
    expect(budget.snapshot().usage).toEqual({ inputBytes: 0, outputBytes: 0, retries: 1, toolCalls: 0 })
  })
})
