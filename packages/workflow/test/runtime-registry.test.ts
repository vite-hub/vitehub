import { afterEach, describe, expect, it, vi } from "vitest"

import type { WorkflowDefinition } from "../src/types.ts"
import { useWorkflow } from "../src/runtime/client.ts"
import { loadWorkflowDefinition, registerInlineWorkflowDefinition, resetWorkflowRuntime, setWorkflowRuntimeConfig, setWorkflowRuntimeRegistry } from "../src/runtime/state.ts"
import { unwrap } from "./unwrap.ts"

afterEach(resetWorkflowRuntime)

function deferredDefinition() {
  let resolve!: (definition: WorkflowDefinition) => void
  let reject!: (cause: Error) => void
  const promise = new Promise<WorkflowDefinition>((accept, fail) => {
    resolve = accept
    reject = fail
  })
  return { promise, reject, resolve }
}

describe("Workflow registry entries", () => {
  it.each(["constructor", "toString", "__proto__"])("allows an inline Workflow named %s with an empty registry", async (name) => {
    setWorkflowRuntimeConfig({ driver: "vercel" })
    setWorkflowRuntimeRegistry({})
    registerInlineWorkflowDefinition(name, { run: async () => "inline" })
    const workflow = useWorkflow(name)

    const run = await unwrap(workflow.start())
    expect(run).toMatchObject({ provider: "vercel", status: "running" })
    await vi.waitFor(async () => {
      await expect(unwrap(workflow.get(run.id))).resolves.toMatchObject({ result: "inline", status: "completed" })
    })
  })

  it.each(["constructor", "toString", "__proto__"])("reports a missing Workflow named %s", async (name) => {
    setWorkflowRuntimeConfig({ driver: "vercel" })
    setWorkflowRuntimeRegistry({})

    await expect(useWorkflow(name).start()).rejects.toMatchObject({ code: "WORKFLOW_DEFINITION_NOT_FOUND" })
  })

  it("does not load inherited definitions", async () => {
    setWorkflowRuntimeRegistry(Object.setPrototypeOf({}, {
      inherited: async () => ({ run: async () => "inherited" }),
    }))

    await expect(loadWorkflowDefinition("inherited")).resolves.toBeUndefined()
  })

  it.each(["constructor", "toString", "__proto__"])("loads an own discovered definition named %s", async (name) => {
    const definition = { run: async () => "discovered" }
    setWorkflowRuntimeRegistry({ [name]: async () => definition })

    await expect(loadWorkflowDefinition(name)).resolves.toBe(definition)
  })
})

describe("Workflow registry replacement", () => {
  it("preserves pending loads when installing the same registry", async () => {
    const pending = deferredDefinition()
    const loader = vi.fn(() => pending.promise)
    const registry = { report: loader }
    setWorkflowRuntimeRegistry(registry)
    const firstLoad = loadWorkflowDefinition("report")
    await Promise.resolve()

    setWorkflowRuntimeRegistry(registry)
    const secondLoad = loadWorkflowDefinition("report")
    pending.resolve({ run: async () => "current" })

    await expect(firstLoad).resolves.toBe(await secondLoad)
    expect(loader).toHaveBeenCalledOnce()
  })

  it("invalidates settled definitions when installing the same registry", async () => {
    const first = { run: async () => "first" }
    const second = { run: async () => "second" }
    const loader = vi.fn(async () => first).mockResolvedValueOnce(first).mockResolvedValueOnce(second)
    const registry = { report: loader }
    setWorkflowRuntimeRegistry(registry)
    await expect(loadWorkflowDefinition("report")).resolves.toBe(first)

    setWorkflowRuntimeRegistry(registry)
    await expect(loadWorkflowDefinition("report")).resolves.toBe(second)
    expect(loader).toHaveBeenCalledTimes(2)
  })

  it("does not repopulate a reset cache when an old load finishes last", async () => {
    const pending = deferredDefinition()
    const current = { run: async () => "new" }
    setWorkflowRuntimeRegistry({ report: () => pending.promise })
    const oldLoad = loadWorkflowDefinition("report")
    await Promise.resolve()
    resetWorkflowRuntime()
    setWorkflowRuntimeRegistry({ report: async () => current })
    await expect(loadWorkflowDefinition("report")).resolves.toBe(current)

    pending.resolve({ run: async () => "old" })
    await oldLoad
    await expect(loadWorkflowDefinition("report")).resolves.toBe(current)
  })

  it.each(["replace", "reset"] as const)("does not reuse pending loads after %s", async (operation) => {
    const pending = deferredDefinition()
    const oldDefinition = { run: async () => "old" }
    const newDefinition = { run: async () => "new" }
    const oldLoader = vi.fn(() => pending.promise)
    const newLoader = vi.fn(async () => newDefinition)
    setWorkflowRuntimeRegistry({ report: oldLoader })
    const oldLoad = loadWorkflowDefinition("report")
    await Promise.resolve()
    expect(oldLoader).toHaveBeenCalledOnce()

    if (operation === "reset") resetWorkflowRuntime()
    setWorkflowRuntimeRegistry({ report: newLoader })
    const newLoad = loadWorkflowDefinition("report")
    pending.resolve(oldDefinition)

    await expect(oldLoad).resolves.toBe(oldDefinition)
    await expect(newLoad).resolves.toBe(newDefinition)
    await expect(loadWorkflowDefinition("report")).resolves.toBe(newDefinition)
    expect(newLoader).toHaveBeenCalledOnce()
  })

  it.each(["resolve", "reject"] as const)("keeps the replacement load when the stale load completes with %s", async (outcome) => {
    const stale = deferredDefinition()
    const replacement = deferredDefinition()
    const definition = { run: async () => "new" }
    setWorkflowRuntimeRegistry({ report: () => stale.promise })
    const staleLoad = loadWorkflowDefinition("report").catch(() => undefined)
    await Promise.resolve()
    const loader = vi.fn(() => replacement.promise)
    setWorkflowRuntimeRegistry({ report: loader })
    const currentLoad = loadWorkflowDefinition("report")
    await Promise.resolve()

    if (outcome === "resolve") stale.resolve({ run: async () => "old" })
    else stale.reject(new Error("Stale load failed"))
    await staleLoad
    const sharedLoad = loadWorkflowDefinition("report")
    await Promise.resolve()
    expect(loader).toHaveBeenCalledOnce()
    replacement.resolve(definition)
    await expect(currentLoad).resolves.toBe(definition)
    await expect(sharedLoad).resolves.toBe(definition)
    await expect(loadWorkflowDefinition("report")).resolves.toBe(definition)
    expect(loader).toHaveBeenCalledOnce()
  })
})
