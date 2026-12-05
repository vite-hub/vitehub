import { deserializeResponse, isSerializedResponse } from "@vite-hub/runtime/internal/response"
import { getCloudflareEnv } from "@vite-hub/internal/runtime/cloudflare-env"

import { workflowErrorDiagnostics } from "../error-diagnostics.ts"
import { createWorkflowError } from "../errors.ts"
import { getCloudflareWorkflowBindingName, isCloudflareInstanceNotFound } from "../integrations/cloudflare.ts"

import { toCloudflareStartParams } from "./delay.ts"
import { getWorkflowDevRecorder } from "./dev-recorder.ts"
import { resolveDispatchObserver, startEachWorkflowRun, unsupportedDriverOperation } from "./driver.ts"
import { createInlineWorkflowDriver } from "./inline.ts"
import { cancelOpenWorkflowRun, getOpenWorkflowRun, restartOpenWorkflowRun, runOpenWorkflow, sendOpenWorkflowEvent } from "./openworkflow.ts"
import { runWorkflowProviderOperation } from "./provider-operation.ts"
import { toWorkflowRunError } from "./run-error.ts"
import { getWorkflowRuntimeRegistry } from "./state.ts"
import { createVercelDriver, getVercelWorkflowId } from "./vercel.ts"

import type { CloudflareWorkflowBinding, CloudflareWorkflowInstance, ResolvedWorkflowOptions, WorkflowCapabilities, WorkflowDefinition, WorkflowEvent, WorkflowRun, WorkflowRunStatus } from "../types.ts"
import type { WorkflowDriverStartRequest, WorkflowRuntimeDriver } from "./driver.ts"

function isDevelopmentServer(): boolean {
  if (getWorkflowDevRecorder()) return true
  const mode = globalThis.process?.env?.NODE_ENV
  return mode === "development" || mode === "test"
}

function isDiscoveredWorkflow(name: string): boolean {
  const registry = getWorkflowRuntimeRegistry()
  return Boolean(registry && Object.hasOwn(registry, name))
}

const warnedInlineWorkflowNames = new Set<string>()

function warnInlineWorkflow(name: string, runner: string): void {
  if (warnedInlineWorkflowNames.has(name)) return
  warnedInlineWorkflowNames.add(name)
  console.warn(`[vitehub:workflow] The Workflow ${JSON.stringify(name)} is not a discovered file, so ${runner} cannot run it. Its runs execute inline in this process and are not durable. Move it to server/workflows/ to make it durable.`)
}

function isAgentTurn(definition: Pick<WorkflowDefinition, "internalAgentInvocationRecovery" | "internalAgentWorkflow"> | undefined): boolean {
  return Boolean(definition?.internalAgentWorkflow || definition?.internalAgentInvocationRecovery)
}

const cloudflareCapabilities: WorkflowCapabilities = Object.freeze({
  backoffs: Object.freeze(["constant", "linear", "exponential"] as const),
  bufferedEvents: true,
  cancel: true,
  concurrency: true,
  customId: true,
  delay: true,
  durable: true,
  pause: true,
  restart: true,
  resume: true,
  sendEvent: true,
  startBatch: true,
})

function resolveCloudflareBinding(event: unknown, binding: string | undefined, name: string, recovery: boolean): CloudflareWorkflowBinding | undefined {
  const env = getCloudflareEnv(event)
  const bindingName = recovery ? getCloudflareWorkflowBindingName(name) : binding || getCloudflareWorkflowBindingName(name)
  // SAFETY: The binding of this name is a Workflows binding that the build declared.
  if (env && Object.hasOwn(env, bindingName)) return env[bindingName] as CloudflareWorkflowBinding
  if (isDevelopmentServer()) return undefined
  throw workflowErrorDiagnostics.WORKFLOW_R0036({ binding: bindingName, name })
}

function invalidCloudflareWorkflowStart() {
  return createWorkflowError({
    code: "WORKFLOW_PROVIDER_OPERATION_FAILED",
    details: { acknowledgement: "unknown", operation: "create", provider: "cloudflare", reason: "Cloudflare Workflow provider returned an invalid workflow instance." },
  })
}

const cloudflareInstanceIdPattern = /^[a-zA-Z0-9_][a-zA-Z0-9_-]{0,99}$/

const cloudflareStatusMap = new Map<string, WorkflowRunStatus>([
  ["cancelled", "cancelled"],
  ["complete", "completed"],
  ["completed", "completed"],
  ["errored", "failed"],
  ["failed", "failed"],
  ["paused", "paused"],
  ["queued", "queued"],
  ["running", "running"],
  ["success", "completed"],
  ["terminated", "cancelled"],
  ["waiting", "waiting"],
  ["waitingforpause", "running"],
])

function normalizeCloudflareStatus(status: unknown): WorkflowRunStatus {
  const value: unknown = typeof status === "object" && status && Object.hasOwn(status, "status") ? Reflect.get(status, "status") : status
  const normalized = String(value || "").toLowerCase()
  return cloudflareStatusMap.get(normalized) ?? "unknown"
}

function cloudflareRunResult(metadata: unknown): unknown {
  if (typeof metadata !== "object" || metadata === null || !Object.hasOwn(metadata, "output")) return undefined
  const output: unknown = Reflect.get(metadata, "output")
  return isSerializedResponse(output) ? deserializeResponse(output) : output
}

function ownStatusError(metadata: unknown): unknown {
  if (typeof metadata !== "object" || metadata === null || !Object.hasOwn(metadata, "error")) return undefined
  const error: unknown = Reflect.get(metadata, "error")
  if (typeof error !== "object" || error === null) return error
  const message: unknown = Reflect.get(error, "message")
  const prefixed = typeof message === "string" ? /^([A-Za-z_$][\w$]*Error): ([\s\S]*)$/.exec(message) : null
  return prefixed && Reflect.get(error, "name") === "Error" ? { ...error, message: prefixed[2], name: prefixed[1] } : error
}

function isCloudflareRejection(error: unknown): boolean {
  if (typeof error !== "object" || error === null) return false
  return "message" in error && typeof error.message === "string" && /\((?:instance|workflow)\.[a-z_]+\)|^Workflow instance has invalid id/.test(error.message)
}

function hasUnknownWorkflowAcknowledgement(error: unknown): boolean {
  if (!error || typeof error !== "object") return false
  const details: unknown = Reflect.get(error, "details")
  return Boolean(details && typeof details === "object" && Reflect.get(details, "acknowledgement") === "unknown")
}

async function readCloudflareRun(binding: CloudflareWorkflowBinding, id: string): Promise<{ instance?: CloudflareWorkflowInstance, run: WorkflowRun }> {
  const instance = await runWorkflowProviderOperation("cloudflare", "get", async () => {
    try {
      return await binding.get(id)
    }
    catch (error) {
      if (isCloudflareInstanceNotFound(error)) return undefined
      throw error
    }
  })
  if (!instance) return { run: { id, provider: "cloudflare", status: "unknown" } }
  const metadata = await runWorkflowProviderOperation("cloudflare", "status", () => instance.status())
  const status = normalizeCloudflareStatus(metadata)
  return {
    instance,
    run: {
      ...(status === "failed" ? { error: toWorkflowRunError(ownStatusError(metadata)) } : {}),
      id,
      metadata,
      provider: "cloudflare",
      ...(status === "completed" ? { result: cloudflareRunResult(metadata) } : {}),
      status,
    },
  }
}

const finishedRunStatuses: ReadonlySet<WorkflowRunStatus> = new Set(["cancelled", "completed", "failed"])

type CloudflareInstanceOperation = "cancel" | "pause" | "restart" | "resume" | "send-event"

async function operateCloudflareRun(
  binding: CloudflareWorkflowBinding,
  id: string,
  operation: CloudflareInstanceOperation,
  act: (instance: CloudflareWorkflowInstance, status: WorkflowRunStatus) => (() => Promise<void>) | undefined,
): Promise<WorkflowRun> {
  const { instance, run } = await readCloudflareRun(binding, id)
  if (!instance || run.status === "unknown") {
    if (operation === "cancel") return run
    throw workflowErrorDiagnostics.WORKFLOW_RUN_NOT_FOUND({ run: id })
  }
  const call = act(instance, run.status)
  if (!call) return run
  try {
    await runWorkflowProviderOperation("cloudflare", operation, call)
  }
  catch (error) {
    const latest = await readCloudflareRun(binding, id).catch(() => undefined)
    if (latest && finishedRunStatuses.has(latest.run.status)) return latest.run
    throw error
  }
  return (await readCloudflareRun(binding, id)).run
}

async function cancelCloudflareRun(binding: CloudflareWorkflowBinding, id: string): Promise<WorkflowRun> {
  return await operateCloudflareRun(binding, id, "cancel", (instance, status) => finishedRunStatuses.has(status) ? undefined : () => instance.terminate())
}

async function sendCloudflareEvent(binding: CloudflareWorkflowBinding, id: string, event: WorkflowEvent): Promise<void> {
  const { instance, run } = await readCloudflareRun(binding, id)
  if (!instance || run.status === "unknown") throw workflowErrorDiagnostics.WORKFLOW_RUN_NOT_FOUND({ run: id })
  if (finishedRunStatuses.has(run.status)) throw workflowErrorDiagnostics.WORKFLOW_EVENT_NOT_WAITING({ run: id })
  await runWorkflowProviderOperation("cloudflare", "send-event", () => instance.sendEvent({ payload: event.payload, type: event.type }))
}

function assertCloudflareRunIds(requests: Array<{ id: string }>): void {
  for (const { id } of requests) {
    if (!cloudflareInstanceIdPattern.test(id)) throw workflowErrorDiagnostics.WORKFLOW_CLOUDFLARE_RUN_ID_INVALID({ id })
  }
}

function createInlineCloudflareDriver(): WorkflowRuntimeDriver {
  const driver = createInlineWorkflowDriver("cloudflare")
  return {
    ...driver,
    start: async (request) => {
      assertCloudflareRunIds([request])
      return await driver.start(request)
    },
    startBatch: async (requests) => {
      assertCloudflareRunIds(requests)
      return await driver.startBatch(requests)
    },
  }
}

async function createCloudflareRuns<TPayload>(binding: CloudflareWorkflowBinding, requests: Array<WorkflowDriverStartRequest<TPayload>>): Promise<Array<WorkflowRun<TPayload>>> {
  assertCloudflareRunIds(requests)
  for (const { runtimeEvent } of requests) resolveDispatchObserver(runtimeEvent)?.()
  const created = new Set<string>()
  const create = () => runWorkflowProviderOperation(
    "cloudflare",
    "create",
    async () => {
      const instances = await binding.createBatch(requests.map(({ id, payload, startAt }) => ({ id, params: toCloudflareStartParams(payload, startAt) })))
      for (const instance of instances) if (instance && typeof instance.id === "string") created.add(instance.id)
      for (const { id } of requests) {
        if (created.has(id)) continue
        const instance: unknown = await binding.get(id)
        if (typeof instance !== "object" || instance === null || Reflect.get(instance, "id") !== id) throw invalidCloudflareWorkflowStart()
      }
    },
    {
      acknowledgement: (error, status) => status === undefined
        ? isCloudflareRejection(error) ? "rejected" : "unknown"
        : status < 500 ? "rejected" : undefined,
    },
  )
  await create().catch(async (firstError: unknown) => {
    try {
      return await create()
    }
    catch (retryError) {
      if (hasUnknownWorkflowAcknowledgement(firstError)) throw firstError
      throw retryError
    }
  })
  return await Promise.all(requests.map(async ({ id, payload }) => created.has(id)
    ? { id, payload, provider: "cloudflare", status: "queued" } satisfies WorkflowRun<TPayload>
    // SAFETY: The existing instance belongs to this Workflow, so it has its payload type.
    : (await readCloudflareRun(binding, id)).run as WorkflowRun<TPayload>))
}

function createCloudflareDriver(binding: CloudflareWorkflowBinding): WorkflowRuntimeDriver {
  return {
    capabilities: cloudflareCapabilities,
    provider: "cloudflare",
    cancel: async ({ id }) => await cancelCloudflareRun(binding, id),
    get: async ({ id }) => (await readCloudflareRun(binding, id)).run,
    pause: async ({ id }) => await operateCloudflareRun(binding, id, "pause", (instance, status) => finishedRunStatuses.has(status) || status === "paused" ? undefined : () => instance.pause()),
    restart: async ({ id }) => await operateCloudflareRun(binding, id, "restart", instance => () => instance.restart()),
    resume: async ({ id }) => await operateCloudflareRun(binding, id, "resume", (instance, status) => status === "paused" ? () => instance.resume() : undefined),
    sendEvent: async ({ id }, event) => await sendCloudflareEvent(binding, id, event),
    start: async request => (await createCloudflareRuns(binding, [request]))[0]!,
    startBatch: async requests => await createCloudflareRuns(binding, requests),
  }
}

/** OpenWorkflow has no pause. It drops a signal that no run waits for, so `bufferedEvents` is off. */
const openWorkflowCapabilities: WorkflowCapabilities = Object.freeze({
  backoffs: Object.freeze(["constant", "linear", "exponential"] as const),
  bufferedEvents: false,
  cancel: true,
  concurrency: true,
  customId: true,
  delay: true,
  durable: true,
  pause: false,
  restart: true,
  resume: false,
  sendEvent: true,
  startBatch: true,
})

function createOpenWorkflowDriver(config: ResolvedWorkflowOptions): WorkflowRuntimeDriver {
  const driver: WorkflowRuntimeDriver = {
    capabilities: openWorkflowCapabilities,
    provider: "openworkflow",
    cancel: async ({ id, name }) => await cancelOpenWorkflowRun(config, name, id),
    get: async ({ id, name }) => await getOpenWorkflowRun(config, name, id),
    pause: async () => unsupportedDriverOperation("openworkflow", "pause"),
    restart: async ({ id, name }) => await restartOpenWorkflowRun(config, name, id),
    resume: async () => unsupportedDriverOperation("openworkflow", "resume"),
    sendEvent: async ({ id, name }, event) => await sendOpenWorkflowEvent(config, name, id, event),
    start: async ({ customId, definition, id, name, payload, runtimeEvent, startAt }) => await runOpenWorkflow(config, name, payload, definition, customId ? { id } : {}, resolveDispatchObserver(runtimeEvent), startAt),
    startBatch: async requests => await startEachWorkflowRun(driver, requests),
  }
  return driver
}

/**
 * The driver that runs the Workflow `name`. A Cloudflare app without the Workflows binding in `vite dev`, and a
 * Workflow that the OpenWorkflow worker or the Vercel build did not discover, run inline.
 */
export function getWorkflowRuntimeDriver(
  config: ResolvedWorkflowOptions,
  name: string,
  runtimeEvent: unknown,
  definition?: Pick<WorkflowDefinition, "internalAgentInvocationRecovery" | "internalAgentWorkflow">,
): WorkflowRuntimeDriver {
  if (config.driver === "cloudflare") {
    const recovery = Boolean(definition?.internalAgentInvocationRecovery ?? getWorkflowRuntimeRegistry()?.[name]?.internalAgentInvocationRecovery)
    const binding = resolveCloudflareBinding(runtimeEvent, config.binding, name, recovery)
    return binding ? createCloudflareDriver(binding) : createInlineCloudflareDriver()
  }
  if (config.driver === "openworkflow") {
    if (isDiscoveredWorkflow(name)) return createOpenWorkflowDriver(config)
    if (definition && isAgentTurn(definition)) throw workflowErrorDiagnostics.WORKFLOW_AGENT_NOT_DISCOVERED({ name })
    if (definition) warnInlineWorkflow(name, "OpenWorkflow workers")
    return createInlineWorkflowDriver(config.driver)
  }
  const vercelWorkflowId = getVercelWorkflowId(name)
  if (vercelWorkflowId) return createVercelDriver(vercelWorkflowId, resolveDispatchObserver(runtimeEvent))
  if (definition && !isAgentTurn(definition) && !isDiscoveredWorkflow(name) && !isDevelopmentServer()) warnInlineWorkflow(name, "Workflow DevKit")
  return createInlineWorkflowDriver(config.driver)
}

/** The capabilities of the driver of `name`, or the inline ones when the driver cannot be resolved here. */
export function getWorkflowCapabilities(config: ResolvedWorkflowOptions, name: string, runtimeEvent: unknown): WorkflowCapabilities {
  try {
    return getWorkflowRuntimeDriver(config, name, runtimeEvent).capabilities
  }
  catch {
    return config.driver === "cloudflare" ? cloudflareCapabilities : config.driver === "openworkflow" ? openWorkflowCapabilities : createInlineWorkflowDriver(config.driver).capabilities
  }
}
