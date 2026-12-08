import { defineWorkflow } from "@vite-hub/workflow"
import { enterWorkflowRuntimeEvent, getCloudflareWorkflowBindingName, resetWorkflowRuntime, setWorkflowRuntimeConfig, setWorkflowRuntimeRegistry } from "@vite-hub/workflow/runtime/state"

import { setVercelWorkflowRuntimeModules } from "../../../workflow/dist/runtime/vercel-vite.js"

import { installStartedSchedules, isScheduleTimer } from "../../src/runtime/started.ts"
import { runScheduleTimerInstance, scheduleTimerWorkflow } from "../timer-workflow.ts"
import { scheduleTimerWorkflowName } from "../../src/runtime/started-name.ts"

import type { CloudflareWorkflowBinding, CloudflareWorkflowInstance } from "@vite-hub/workflow/runtime/state"
import type { ScheduleTimerStep } from "../timer-workflow.ts"
import type { ScheduleDefinitionRegistry } from "../../src/types.ts"

export type TimerWorkflowDriver = "cloudflare" | "inline" | "vercel"

interface FakeInstance {
  createdAt: Date
  status: "complete" | "errored" | "queued" | "running" | "terminated" | "waiting"
}

const finished = new Set<FakeInstance["status"]>(["complete", "errored", "terminated"])
const instances = new Map<string, FakeInstance>()

class Terminated extends Error {}

function isTerminated(instance: FakeInstance): boolean {
  return instance.status === "terminated"
}

function fakeStep(instance: FakeInstance): ScheduleTimerStep {
  return {
    do: async (_name, _options, run) => {
      if (isTerminated(instance)) throw new Terminated()
      return await run()
    },
    sleepUntil: async (_name, date) => {
      instance.status = "waiting"
      while (Date.now() < date.getTime()) {
        if (isTerminated(instance)) throw new Terminated()
        await new Promise(resolve => setTimeout(resolve, 100))
      }
      if (isTerminated(instance)) throw new Terminated()
      instance.status = "running"
    },
  }
}

function launch(registry: ScheduleDefinitionRegistry, id: string, payload: unknown): FakeInstance {
  if (instances.has(id)) throw new Error(`(instance.already_exists) Instance ${id} already exists`)
  const instance: FakeInstance = { createdAt: new Date(), status: "queued" }
  instances.set(id, instance)
  void (async () => {
    instance.status = "running"
    try {
      if (!isScheduleTimer(payload)) throw new Error("Expected a Schedule timer payload.")
      await runScheduleTimerInstance(registry, payload, fakeStep(instance))
      instance.status = "complete"
    }
    catch {
      if (!isTerminated(instance)) instance.status = "errored"
    }
  })()
  return instance
}

function cloudflareBinding(registry: ScheduleDefinitionRegistry): CloudflareWorkflowBinding {
  const instanceOf = (id: string, instance: FakeInstance): CloudflareWorkflowInstance => ({
    id,
    pause: async () => {},
    restart: async () => {},
    resume: async () => {},
    sendEvent: async () => {},
    status: async () => ({ status: instance.status }),
    terminate: async () => {
      if (finished.has(instance.status)) throw new Error("(instance.cannot_terminate) Cannot terminate instance since its on a finite state")
      instance.status = "terminated"
    },
  })
  return {
    createBatch: async batch => batch.map(({ id, params }) => instanceOf(id, launch(registry, id, params))),
    get: async (id) => {
      const instance = instances.get(id)
      if (!instance) throw new Error("(instance.not_found) Instance not found")
      return instanceOf(id, instance)
    },
  }
}

const vercelWorkflowId = "workflow//./vitehub/schedule-timers//ScheduleTimers"
const vercelStatus: Readonly<Record<FakeInstance["status"], string>> = {
  complete: "completed",
  errored: "failed",
  queued: "pending",
  running: "running",
  terminated: "cancelled",
  waiting: "running",
}

const hooks = new Map<string, string>()
const customIds = new Map<string, string>()

type VercelApi = Parameters<typeof setVercelWorkflowRuntimeModules>[0]
type VercelRuntimeModule = Parameters<typeof setVercelWorkflowRuntimeModules>[1]
type VercelRun = ReturnType<VercelApi["getRun"]>

const emptyPages = { list: async () => ({ data: [], hasMore: false }) }

const vercelRuntimeModule: VercelRuntimeModule = {
  getWorld: () => ({
    events: emptyPages,
    runs: {
      list: async ({ pagination: { cursor, limit } }) => {
        const all = [...instances.entries()].filter(([runId]) => customIds.has(runId))
        const offset = cursor === undefined ? 0 : Number(cursor)
        const page = all.slice(offset, offset + limit)
        const hasMore = offset + limit < all.length
        return {
          data: page.map(([runId, instance]) => ({ attributes: { "vitehub.id": customIds.get(runId) }, createdAt: instance.createdAt, runId, status: vercelStatus[instance.status] })),
          hasMore,
          ...(hasMore ? { cursor: String(offset + limit) } : {}),
        }
      },
    },
    steps: emptyPages,
  }),
}

function vercelApi(registry: ScheduleDefinitionRegistry): VercelApi {
  const runOf = (runId: string): VercelRun => {
    const instance = instances.get(runId)
    return {
      cancel: async () => {
        if (instance && !finished.has(instance.status)) instance.status = "terminated"
      },
      completedAt: Promise.resolve(undefined),
      createdAt: Promise.resolve(instance?.createdAt ?? new Date()),
      exists: Promise.resolve(Boolean(instance)),
      returnValue: Promise.resolve(undefined),
      runId,
      startedAt: Promise.resolve(undefined),
      status: Promise.resolve(instance ? vercelStatus[instance.status] : "pending"),
      workflowName: Promise.resolve(vercelWorkflowId),
    }
  }
  return {
    getHookByToken: async (token) => {
      const runId = hooks.get(token)
      if (!runId) throw Object.assign(new Error("Hook not found"), { name: "HookNotFoundError" })
      return { runId }
    },
    getRun: runOf,
    resumeHook: async () => ({}),
    start: async (_workflow, args, options) => {
      const token = options?.experimental_hook?.token
      const owner = token === undefined ? undefined : hooks.get(token)
      if (owner) throw Object.assign(new Error("No run was created"), { conflictingRunId: owner, name: "HookConflictError" })
      const input = args[0]
      const payload = input && typeof input === "object" ? Reflect.get(input, "payload") : undefined
      const customId = input && typeof input === "object" ? Reflect.get(input, "id") : undefined
      const runId = `wrun_${instances.size + 1}`
      launch(registry, runId, payload)
      if (token !== undefined) hooks.set(token, runId)
      if (typeof customId === "string") customIds.set(runId, customId)
      return runOf(runId)
    },
  }
}

export function installTimerWorkflow(driver: TimerWorkflowDriver, registry: ScheduleDefinitionRegistry): void {
  resetTimerWorkflow()
  const definition = defineWorkflow(scheduleTimerWorkflow(registry))
  const workflows = { [scheduleTimerWorkflowName]: async () => definition }
  if (driver === "cloudflare") {
    setWorkflowRuntimeConfig({ driver: "cloudflare" })
    enterWorkflowRuntimeEvent({ req: { runtime: { cloudflare: { env: { [getCloudflareWorkflowBindingName(scheduleTimerWorkflowName)]: cloudflareBinding(registry) } } } } })
  }
  if (driver === "vercel") {
    setWorkflowRuntimeConfig({ driver: "vercel" })
    setVercelWorkflowRuntimeModules(vercelApi(registry), vercelRuntimeModule)
    Object.defineProperty(workflows, Symbol.for("vitehub.vercel.nativeWorkflowRegistry"), { value: Object.freeze({ [scheduleTimerWorkflowName]: vercelWorkflowId }) })
  }
  setWorkflowRuntimeRegistry(workflows)
  installStartedSchedules({ registry })
}

export function resetTimerWorkflow(): void {
  for (const instance of instances.values()) {
    if (!finished.has(instance.status)) instance.status = "terminated"
  }
  instances.clear()
  hooks.clear()
  customIds.clear()
  resetWorkflowRuntime()
}

