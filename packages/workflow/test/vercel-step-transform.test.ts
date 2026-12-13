import { mkdir, rm, writeFile } from "node:fs/promises"
import { createRequire } from "node:module"
import { join, resolve } from "node:path"
import { pathToFileURL } from "node:url"

import { applySwcTransform, BaseBuilder, createBaseBuilderConfig } from "@workflow/builders"
import { getRun, resumeHook, start } from "workflow/api"
import { setWorld } from "workflow/runtime"
import { afterAll, beforeAll, describe, expect, it } from "vitest"

import { transformVercelWorkflowSource } from "../src/internal/vercel-step-transform.ts"
import { vercelEventToken } from "../src/runtime/vercel-step.ts"

const packageDir = resolve(import.meta.dirname, "..")
const runtime = {
  stepRuntime: join(packageDir, "src/runtime/vercel-step-attempt.ts"),
  workflowRuntime: join(packageDir, "src/runtime/vercel-step.ts"),
}

const onboarding = `import { defineWorkflow } from "@vite-hub/workflow"
import { createUser, sendWelcome } from "../lib/users"

export default defineWorkflow({
  async run(event, step) {
    const email = event.payload.email
    const user = await step.do("create user", { retries: { limit: 5, delay: "10 seconds", backoff: "exponential" }, timeout: "1 minute" }, async ({ attempt, signal }) => {
      return await createUser(email, { attempt, signal })
    })
    await step.sleep("cool down", "1 day")
    await step.sleepUntil("launch", new Date("2027-01-01"))
    const approval = await step.waitForEvent<{ by: string }>("approval", { type: "approved", timeout: "7 days" })
    await step.do("welcome", () => sendWelcome(user.id, [event.id].map(id => id + email)))
    return { approval, user }
  },
})
`

function compile(source: string, name = "onboarding") {
  return transformVercelWorkflowSource(source, `/app/server/workflows/${name}.ts`, { exportName: "onboardingWorkflow", name, ...runtime })
}

describe("transformVercelWorkflowSource", () => {
  it("moves run into a workflow function and each step.do() callback into a step function", () => {
    const { code, steps } = compile(onboarding)
    expect(steps).toEqual([
      { captured: ["email"], functionName: "step_create_user", maxRetries: 5, name: "create user" },
      { captured: ["email", "event", "user"], functionName: "step_welcome", maxRetries: 3, name: "welcome" },
    ])
    expect(code).not.toContain("export default")
    expect(code).toContain(`export async function onboardingWorkflow(__vitehubInput) {\n  "use workflow"\n  const __vitehubRun = await __vitehubStartRun(__vitehubInput, "onboarding")`)
    expect(code).toContain(`return await (async function (event, step) {`)
    expect(code).toContain(`async ({ attempt, signal }) => {\n      return await createUser(email, { attempt, signal })\n    })\n}\nstep_create_user.maxRetries = 5`)
    expect(code).toContain(`step.do("create user", { retries: { limit: 5, delay: "10 seconds", backoff: "exponential" }, timeout: "1 minute" }, __vitehubCompiledStep(step_create_user, { email }))`)
    expect(code).toContain(`async function step_welcome(__vitehubInput) {\n  "use step"\n  const { email, event, user } = __vitehubInput.captured`)
    expect(code).toContain("step_welcome.maxRetries = 3")
  })

  it("keeps an imported callback and names steps without a literal name", () => {
    const { code, steps } = compile(`import { defineWorkflow } from "@vite-hub/workflow"
import { charge } from "../lib/billing"
const name = "charge"
export default defineWorkflow({
  run: async (event, step) => {
    for (const item of event.payload.items) await step.do(\`charge \${item}\`, { retries: { limit: 0 } }, async () => charge(item))
    return await step.do(name, charge)
  },
})
`)
    expect(steps).toEqual([
      { captured: ["item"], functionName: "step0", maxRetries: 0 },
      { captured: [], functionName: "step1", maxRetries: 3 },
    ])
    expect(code).toContain("return await __vitehubRunStep(__vitehubInput, charge)")
    expect(code).toContain("step.do(name, __vitehubCompiledStep(step1, {}))")
  })

  it("does not capture names that the callback declares or reads from the module", () => {
    const { steps } = compile(`import { defineWorkflow } from "@vite-hub/workflow"
const base = 10
export default defineWorkflow({
  async run(event, step) {
    const total = 1
    const shadow = 2
    return await step.do("sum", async () => {
      const shadow = base
      const add = (value: number) => value + shadow + total
      try { return add(event.payload.n as number) } catch (total) { return total }
    })
  },
})
`)
    expect(steps[0]?.captured).toEqual(["event", "total"])
  })

  it.each([
    ["a destructured step", `async run(event, { do: run }) { return await run("a", () => 1) }`, "Do not destructure it"],
    ["a computed retry limit", `async run(event, step) { const limit = 2; return await step.do("a", { retries: { limit } }, () => 1) }`, "whole number literal"],
    ["options in a variable", `async run(event, step) { const options = {}; return await step.do("a", options, () => 1) }`, "object literal"],
    ["a callback made in run", `async run(event, step) { const work = () => 1; return await step.do("a", work) }`, "inline, or import it"],
    ["step calls in a step", `async run(event, step) { return await step.do("a", async () => step.sleep("b", 1)) }`, "only in `run`"],
  ])("rejects %s", (_label, run, message) => {
    expect(() => compile(`export default defineWorkflow({ ${run} })`)).toThrow(message)
  })

  it("rejects a run that is not written in defineWorkflow()", () => {
    expect(() => compile(`import { run } from "./run"\nexport default defineWorkflow({ run })`)).toThrow("Write `run` in the `defineWorkflow()` object")
  })

  it("compiles a plain object default export like defineWorkflow()", () => {
    const { code, steps } = compile(`export default { run: async (event, step) => await step.do("double", async () => event.payload * 2) }`)
    expect(steps).toMatchObject([{ captured: ["event"], name: "double" }])
    expect(code).toContain(`"use workflow"`)
    expect(code).not.toContain("export default")
  })
})

describe("Workflow DevKit SWC transform", () => {
  it.each(["delete", "await", "123", "!!!"])("compiles the step label %j as a valid binding", async (label) => {
    const { code, steps } = compile(`export default defineWorkflow({
      async run(event, step) { return await step.do(${JSON.stringify(label)}, () => true) }
    })`)
    expect(steps[0]?.name).toBe(label)
    await expect(applySwcTransform("wf.ts", code, "step", "/app/wf.ts", "/app")).resolves.toHaveProperty("code")
  })

  it("captures bindings visible at the step call and in parameter defaults", () => {
    const { steps } = compile(`const format = (value) => String(value)
      export default defineWorkflow({
        async run(event, step) {
          if (event.payload) {
            const format = event.id
            await step.do("local", () => format)
          }
          await step.do("module callback", format)
          return await step.do("module helper", () => {
            const read = (value = event.payload) => {
              const event = "body local"
              return format([value, event])
            }
            return read()
          })
        },
      })`)
    expect(steps.map(step => step.captured)).toEqual([["format"], [], ["event"]])
  })

  const swc = async (mode: "workflow" | "step" | "detect") => {
    const { code } = compile(onboarding)
    const result = await applySwcTransform("server/workflows/onboarding.ts", code, mode, "/app/server/workflows/onboarding.ts", "/app")
    return result.code
  }

  it("turns steps into queued proxies in workflow mode and drops step-only imports", async () => {
    const code = await swc("workflow")
    expect(code).toContain(`onboardingWorkflow.workflowId = "workflow//./server/workflows/onboarding//onboardingWorkflow"`)
    expect(code).toContain(`var step_create_user = globalThis[Symbol.for("WORKFLOW_USE_STEP")]("step//./server/workflows/onboarding//step_create_user")`)
    expect(code).toContain("step_create_user.maxRetries = 5")
    expect(code).toContain("step_welcome.maxRetries = 3")
    expect(code).not.toContain("../lib/users")
    expect(code).not.toContain("vercel-step-attempt")
  })

  it("registers each step with its retry limit in step mode", async () => {
    const code = await swc("step")
    expect(code).toContain(`})(step_create_user, "step//./server/workflows/onboarding//step_create_user");`)
    expect(code).toContain(`})(step_welcome, "step//./server/workflows/onboarding//step_welcome");`)
    expect(code).toContain("You attempted to execute workflow onboardingWorkflow function directly")
    expect(code).toContain("step_create_user.maxRetries = 5")
    expect(code).toContain("../lib/users")
  })

  it("passes a run value that shadows a module value to the step", async () => {
    const { code } = compile(`const limit = 1
export default defineWorkflow({
  async run(event, step) {
    const limit = event.payload.limit
    return await step.do("page", async () => [limit].map(value => value * limit))
  },
})
`)
    const output = (await applySwcTransform("server/workflows/onboarding.ts", code, "step", "/app/server/workflows/onboarding.ts", "/app")).code
    expect(output).toMatch(/async function step_page\(__vitehubInput\) \{\s+const \{ limit \} = __vitehubInput\.captured;\s+return await __vitehubRunStep\(__vitehubInput, async \(\)=>\[\s+limit\s+\]\.map\(\(value\)=>value \* limit\)\);/)
  })

  it("detects the workflow and its steps", async () => {
    const code = await swc("detect")
    expect(code).toContain(`"onboardingWorkflow":{"workflowId":"workflow//./server/workflows/onboarding//onboardingWorkflow"}`)
    expect(code).toContain(`"step_create_user":{"stepId":"step//./server/workflows/onboarding//step_create_user"}`)
  })
})

interface LocalWorld {
  registerHandler: (prefix: string, handler: (request: Request) => Promise<Response>) => void
  start?: () => Promise<void>
  close?: () => Promise<void>
  events: { list: (params: { runId: string, pagination: { limit: number }, resolveData: "none" }) => Promise<{ data: { eventType: string, correlationId?: string }[] }> }
}

class SpikeBuilder extends BaseBuilder {
  constructor(private readonly dir: string) {
    super({ ...createBaseBuilderConfig({ dirs: ["."], workingDir: dir }), buildTarget: "next", suppressCreateManifestLogs: true, suppressCreateWebhookBundleLogs: true, suppressCreateWorkflowsBundleLogs: true })
  }

  override async build(): Promise<void> {
    await this.createCombinedBundle({
      bundleFinalOutput: false,
      bundleTransitiveLocalStepDependencies: true,
      externalizeNonSteps: true,
      flowOutfile: join(this.dir, "out", "combined.mjs"),
      format: "esm",
      inputFiles: await this.getInputFiles(),
      stepsOutfile: join(this.dir, "out", "steps.mjs"),
    })
  }
}

const track = `export interface Call { run: string, step: string, attempt: number, at: number }
export function calls(): Call[] {
  const store = globalThis as { __u0Calls?: Call[] }
  return store.__u0Calls ??= []
}
export function track(run: string, step: string, attempt: number): number {
  calls().push({ at: Date.now(), attempt, run, step })
  return calls().filter(call => call.run === run && call.step === step).length
}
`

const fixtures: Record<string, string> = {
  main: `import { defineWorkflow } from "@vite-hub/workflow"
import { track } from "./track.ts"

export default defineWorkflow({
  async run(event, step) {
    const email = (event.payload as { email: string }).email
    const user = await step.do("create user", { retries: { limit: 4, delay: "50ms", backoff: "exponential" }, timeout: "1 minute" }, async ({ attempt, signal }) => {
      track(event.id, "create user", attempt)
      if (attempt < 5) throw new Error("flaky " + attempt)
      return { aborted: signal.aborted, attempt, email }
    })
    const memo = await step.do("memo", async () => track(event.id, "memo", 1))
    await step.sleep("cool down", "1 day")
    await step.sleepUntil("launch", new Date("2020-01-01"))
    const approval = await step.waitForEvent<{ by: string }>("approval", { type: "approved", timeout: "7 days" })
    const late = await step.waitForEvent("late", { type: "never", timeout: "1 hour" })
    return { approval: approval && { payload: approval.payload, type: approval.type }, late, memo, name: event.name, user }
  },
})
`,
  events: `import { defineWorkflow } from "@vite-hub/workflow"

export default defineWorkflow({
  async run(event, step) {
    const approved = await step.waitForEvent<{ by: string }>("approval", { type: "approved", timeout: "1 day" })
    const other = await step.waitForEvent("other", { type: "other" })
    return { approved: approved?.payload, other: other?.payload }
  },
})
`,
  timeout: `import { defineWorkflow } from "@vite-hub/workflow"
import { track } from "./track.ts"

export default defineWorkflow({
  async run(event, step) {
    return await step.do("slow", { retries: { limit: 0 }, timeout: "50ms" }, async ({ attempt, signal }) => {
      track(event.id, "slow", attempt)
      await new Promise((_resolve, reject) => signal.addEventListener("abort", () => reject(signal.reason)))
    })
  },
})
`,
  fatal: `import { defineWorkflow } from "@vite-hub/workflow"
import { NonRetryableError } from ${JSON.stringify(join(packageDir, "src/errors.ts"))}
import { track } from "./track.ts"

export default defineWorkflow({
  async run(event, step) {
    return await step.do("charge", { retries: { limit: 5, delay: "10ms" } }, async ({ attempt }) => {
      track(event.id, "charge", attempt)
      throw new NonRetryableError("card declined")
    })
  },
})
`,
  cancel: `import { defineWorkflow } from "@vite-hub/workflow"

export default defineWorkflow({
  async run(event, step) {
    return await step.waitForEvent("never")
  },
})
`,
}

interface Call { run: string, step: string, attempt: number, at: number }

function calls(runId: string, step: string): Call[] {
  return ((globalThis as { __u0Calls?: Call[] }).__u0Calls ?? []).filter(call => call.run === runId && call.step === step)
}

describe("a compiled Workflow on the Workflow DevKit local world", { timeout: 120_000 }, () => {
  const dir = join(packageDir, ".vitehub", `u0-vercel-${process.pid}`)
  let world: LocalWorld

  beforeAll(async () => {
    await rm(dir, { force: true, recursive: true })
    await mkdir(join(dir, "out"), { recursive: true })
    await writeFile(join(dir, "track.ts"), track)
    for (const [name, source] of Object.entries(fixtures)) {
      const { code } = transformVercelWorkflowSource(source, join(dir, `${name}.ts`), { exportName: `${name}Workflow`, name, ...runtime })
      await writeFile(join(dir, `${name}.ts`), code)
    }
    await new SpikeBuilder(dir).build()

    const workflowRequire = createRequire(createRequire(join(packageDir, "package.json")).resolve("workflow"))
    const worldLocal = await import(pathToFileURL(workflowRequire.resolve("@workflow/world-local")).href) as { createWorld: (config: { dataDir: string, recoverActiveRuns: boolean, tag: string }) => LocalWorld }
    world = worldLocal.createWorld({ dataDir: join(dir, "data"), recoverActiveRuns: false, tag: "u0" })
    const bundle = await import(pathToFileURL(join(dir, "out", "combined.mjs")).href) as { POST: (request: Request) => Promise<Response> }
    world.registerHandler("__wkf_workflow_", request => bundle.POST(request))
    await world.start?.()
    setWorld(world as unknown as Parameters<typeof setWorld>[0])
  }, 120_000)

  afterAll(async () => {
    setWorld(undefined)
    await world?.close?.()
    await rm(dir, { force: true, recursive: true })
  })

  const workflowId = (name: string) => ({ workflowId: `workflow//./${name}//${name}Workflow` })

  async function events(runId: string) {
    return (await world.events.list({ pagination: { limit: 1000 }, resolveData: "none", runId })).data
  }

  async function until<T>(read: () => Promise<T | undefined>, label: string): Promise<T> {
    const deadline = Date.now() + 30_000
    while (Date.now() < deadline) {
      const value = await read()
      if (value !== undefined) return value
      await new Promise(resolve => setTimeout(resolve, 50))
    }
    throw new Error(`Timed out waiting for ${label}`)
  }

  async function openSleeps(runId: string): Promise<string[]> {
    const log = await events(runId)
    const done = new Set(log.filter(event => event.eventType === "wait_completed").map(event => event.correlationId))
    return log.filter(event => event.eventType === "wait_created" && !done.has(event.correlationId)).flatMap(event => event.correlationId ? [event.correlationId] : [])
  }

  async function wakeNextSleep(runId: string): Promise<void> {
    const ids = await until(async () => {
      const open = await openSleeps(runId)
      return open.length ? open : undefined
    }, "a sleep")
    await getRun(runId).wakeUp({ correlationIds: ids })
    await until(async () => (await openSleeps(runId)).some(id => ids.includes(id)) ? undefined : true, "the sleep to end")
  }

  async function finish(runId: string): Promise<void> {
    await until(async () => {
      if (["completed", "failed", "cancelled"].includes(await getRun(runId).status)) return true
      const open = await openSleeps(runId)
      if (open.length) await getRun(runId).wakeUp({ correlationIds: open })
      return undefined
    }, `the run to end: ${(await events(runId)).map(event => event.eventType).join(", ")}`)
  }

  it("retries with backoff past the default limit, memoizes steps, sleeps, and buffers events", async () => {
    const run = await start(workflowId("main"), [{ payload: { email: "ada@example.com" } }])
    await until(async () => (await openSleeps(run.runId)).length ? true : undefined, "the cool down sleep")
    await resumeHook(vercelEventToken(run.runId), { payload: { by: "grace" }, timestamp: new Date(), type: "approved" })
    await wakeNextSleep(run.runId)
    await finish(run.runId)
    expect(await run.returnValue).toEqual({
      approval: { payload: { by: "grace" }, type: "approved" },
      late: null,
      memo: 1,
      name: "main",
      user: { aborted: false, attempt: 5, email: "ada@example.com" },
    })

    const attempts = calls(run.runId, "create user")
    expect(attempts.map(call => call.attempt)).toEqual([1, 2, 3, 4, 5])
    const gaps = attempts.slice(1).map((call, index) => call.at - attempts[index]!.at)
    for (const [index, gap] of gaps.entries()) expect(gap).toBeGreaterThanOrEqual(50 * 2 ** index - 5)
    expect(calls(run.runId, "memo")).toHaveLength(1)
    const log = await events(run.runId)
    expect(log.filter(event => event.eventType === "wait_created")).toHaveLength(3)
  })

  it("gives a live event to the wait for its type and keeps other types", async () => {
    const run = await start(workflowId("events"), [{ payload: {} }])
    await until(async () => (await openSleeps(run.runId)).length ? true : undefined, "the approval wait")
    await resumeHook(vercelEventToken(run.runId), { payload: { n: 1 }, timestamp: new Date(), type: "other" })
    await resumeHook(vercelEventToken(run.runId), { payload: { by: "grace" }, timestamp: new Date(), type: "approved" })
    expect(await run.returnValue).toEqual({ approved: { by: "grace" }, other: { n: 1 } })
  })

  it("fails an attempt at its timeout with WORKFLOW_STEP_TIMEOUT", async () => {
    const run = await start(workflowId("timeout"), [{ payload: {} }])
    await expect(run.returnValue).rejects.toThrow("ran longer than its timeout of 50ms")
    expect(calls(run.runId, "slow")).toHaveLength(1)
    expect(await run.status).toBe("failed")
  })

  it("does not retry a NonRetryableError", async () => {
    const run = await start(workflowId("fatal"), [{ payload: {} }])
    await expect(run.returnValue).rejects.toThrow("card declined")
    expect(calls(run.runId, "charge")).toHaveLength(1)
  })

  it("cancels a waiting run", async () => {
    const run = await start(workflowId("cancel"), [{ payload: {} }])
    await until(async () => (await events(run.runId)).some(event => event.eventType === "hook_created") ? true : undefined, "the event hook")
    await run.cancel()
    expect(await until(async () => {
      const status = await run.status
      return status === "cancelled" ? status : undefined
    }, "cancelled")).toBe("cancelled")
  })
})
