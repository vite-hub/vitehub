import { mapWithLimit } from "@vite-hub/internal/concurrency"
import { tryDeserializeResponse } from "@vite-hub/runtime/internal/response"
import { getCloudflareEnv } from "@vite-hub/internal/runtime/cloudflare-env"
import { isRecord } from "@vite-hub/internal/object"

import { workflowErrorDiagnostics } from "../error-diagnostics.ts"
import { cloudflareCapabilities, inlineWorkflowCapabilities, openWorkflowCapabilities, vercelCapabilities } from "../capabilities.ts"
import { createWorkflowError } from "../errors.ts"
import { getCloudflareWorkflowBindingName, isCloudflareInstanceNotFound } from "../integrations/cloudflare.ts"

import { toCloudflareStartParams, vercelNativeRegistryKey } from "./delay.ts"
import { getWorkflowDevRecorder } from "./dev-recorder.ts"
import { resolveDispatchObserver, unsupportedDriverOperation } from "./driver.ts"
import { runWorkflowProviderOperation } from "./provider-operation.ts"
import { toWorkflowRunError } from "./run-error.ts"
import { getWorkflowRuntimeRegistry } from "./state.ts"

import type { CloudflareWorkflowBinding, CloudflareWorkflowInstance, ResolvedWorkflowOptions, WorkflowCapabilities, WorkflowDefinition, WorkflowDriver, WorkflowEvent, WorkflowRun, WorkflowRunStatus } from "../types.ts"
import type { WorkflowDriverStartRequest, WorkflowRuntimeDriver } from "./driver.ts"

let openWorkflowRuntimeModule: Promise<typeof import("./openworkflow.ts")> | undefined
function loadOpenWorkflowRuntime() {
  openWorkflowRuntimeModule ??= import("./openworkflow.ts").catch((error: unknown) => {
    openWorkflowRuntimeModule = undefined
    throw error
  })
  return openWorkflowRuntimeModule
}

let vercelRuntimeModule: Promise<typeof import("./vercel.ts")> | undefined
function loadVercelRuntime() {
  vercelRuntimeModule ??= import("./vercel.ts").catch((error: unknown) => {
    vercelRuntimeModule = undefined
    throw error
  })
  return vercelRuntimeModule
}

let inlineRuntimeModule: Promise<typeof import("./inline.ts")> | undefined
function loadInlineRuntime() {
  inlineRuntimeModule ??= import("./inline.ts").catch((error: unknown) => {
    inlineRuntimeModule = undefined
    throw error
  })
  return inlineRuntimeModule
}

function getVercelWorkflowId(name: string): string | undefined {
  const registry = getWorkflowRuntimeRegistry()
  const ids: unknown = registry ? Reflect.get(registry, Symbol.for(vercelNativeRegistryKey)) : undefined
  if (!isRecord(ids) || !Object.hasOwn(ids, name)) return undefined
  const id = ids[name]
  return typeof id === "string" ? id : undefined
}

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

function cloudflareBindingName(binding: string | undefined, name: string, definition?: Pick<WorkflowDefinition, "internalAgentInvocationRecovery">): string {
  const recovery = definition?.internalAgentInvocationRecovery ?? getWorkflowRuntimeRegistry()?.[name]?.internalAgentInvocationRecovery
  return recovery ? getCloudflareWorkflowBindingName(name) : binding || getCloudflareWorkflowBindingName(name)
}

function readCloudflareBinding(event: unknown, bindingName: string): CloudflareWorkflowBinding | undefined {
  const env = getCloudflareEnv(event)
  // SAFETY: The binding of this name is a Workflows binding that the build declared.
  if (env && Object.hasOwn(env, bindingName)) return env[bindingName] as CloudflareWorkflowBinding
}

function invalidCloudflareWorkflowStart() {
  return createWorkflowError({
    code: "WORKFLOW_PROVIDER_OPERATION_FAILED",
    details: { acknowledgement: "unknown", driver: "cloudflare", operation: "create", reason: "Cloudflare Workflow provider returned an invalid workflow instance." },
  })
}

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
  return tryDeserializeResponse(output) ?? output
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

async function describeCloudflareInstance(instance: CloudflareWorkflowInstance, name: string, id: string): Promise<{ instance: CloudflareWorkflowInstance, run: WorkflowRun }> {
  const metadata = await runWorkflowProviderOperation("cloudflare", "status", () => instance.status())
  const status = normalizeCloudflareStatus(metadata)
  return {
    instance,
    run: {
      ...(status === "failed" ? { error: toWorkflowRunError(ownStatusError(metadata)) } : {}),
      driver: "cloudflare",
      id,
      metadata,
      name,
      ...(status === "completed" ? { result: cloudflareRunResult(metadata) } : {}),
      status,
    },
  }
}

async function readCloudflareRun(binding: CloudflareWorkflowBinding, name: string, id: string): Promise<{ instance?: CloudflareWorkflowInstance, run: WorkflowRun }> {
  const instance = await runWorkflowProviderOperation("cloudflare", "get", async () => {
    try {
      return await binding.get(id)
    }
    catch (error) {
      if (isCloudflareInstanceNotFound(error)) return undefined
      throw error
    }
  })
  if (!instance) return { run: { driver: "cloudflare", id, name, status: "unknown" } }
  return await describeCloudflareInstance(instance, name, id)
}

const finishedRunStatuses: ReadonlySet<WorkflowRunStatus> = new Set(["cancelled", "completed", "failed"])

type CloudflareInstanceOperation = "cancel" | "pause" | "restart" | "resume" | "send-event"

async function operateCloudflareRun(
  binding: CloudflareWorkflowBinding,
  name: string,
  id: string,
  operation: CloudflareInstanceOperation,
  act: (instance: CloudflareWorkflowInstance, status: WorkflowRunStatus) => (() => Promise<void>) | undefined,
): Promise<WorkflowRun> {
  const { instance, run } = await readCloudflareRun(binding, name, id)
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
    const latest = await readCloudflareRun(binding, name, id).catch(() => undefined)
    if (latest && finishedRunStatuses.has(latest.run.status)) return latest.run
    throw error
  }
  return (await readCloudflareRun(binding, name, id)).run
}

async function cancelCloudflareRun(binding: CloudflareWorkflowBinding, name: string, id: string): Promise<WorkflowRun> {
  return await operateCloudflareRun(binding, name, id, "cancel", (instance, status) => finishedRunStatuses.has(status) ? undefined : () => instance.terminate())
}

async function sendCloudflareEvent(binding: CloudflareWorkflowBinding, name: string, id: string, event: WorkflowEvent): Promise<void> {
  const { instance, run } = await readCloudflareRun(binding, name, id)
  if (!instance || run.status === "unknown") throw workflowErrorDiagnostics.WORKFLOW_RUN_NOT_FOUND({ run: id })
  if (finishedRunStatuses.has(run.status)) throw workflowErrorDiagnostics.WORKFLOW_EVENT_NOT_WAITING({ run: id })
  await runWorkflowProviderOperation("cloudflare", "send-event", () => instance.sendEvent({ payload: event.payload, type: event.type }))
}

const cloudflareBatchLookupConcurrency = 10

async function createCloudflareRuns<TPayload>(binding: CloudflareWorkflowBinding, requests: Array<WorkflowDriverStartRequest<TPayload>>): Promise<Array<WorkflowRun<TPayload>>> {
  for (const { runtimeEvent } of requests) resolveDispatchObserver(runtimeEvent)?.()
  const created = new Set<string>()
  const existingInstances = new Map<string, CloudflareWorkflowInstance>()
  const create = () => runWorkflowProviderOperation(
    "cloudflare",
    "create",
    async () => {
      const instances = await binding.createBatch(requests.map(({ id, payload, startAt }) => ({ id, params: toCloudflareStartParams(payload, startAt) })))
      for (const instance of instances) if (instance && typeof instance.id === "string") created.add(instance.id)
      const missingIds = new Set<string>()
      for (const { id } of requests) {
        if (!created.has(id) && !existingInstances.has(id)) missingIds.add(id)
      }
      await mapWithLimit([...missingIds], cloudflareBatchLookupConcurrency, async (id) => {
        const instance: unknown = await binding.get(id)
        if (typeof instance !== "object" || instance === null || Reflect.get(instance, "id") !== id) throw invalidCloudflareWorkflowStart()
        // SAFETY: `binding.get()` returned an instance object whose `id` matches the requested Cloudflare Workflow instance.
        existingInstances.set(id, instance as CloudflareWorkflowInstance)
      })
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
  const existingRuns = new Map<string, Promise<WorkflowRun>>()
  const readExisting = (name: string, id: string): Promise<WorkflowRun> => {
    let pending = existingRuns.get(id)
    if (!pending) {
      const instance = existingInstances.get(id)
      pending = instance
        ? describeCloudflareInstance(instance, name, id).then(result => result.run)
        : readCloudflareRun(binding, name, id).then(result => result.run)
      existingRuns.set(id, pending)
    }
    return pending
  }
  return await mapWithLimit(requests, cloudflareBatchLookupConcurrency, async ({ id, name, payload }) => created.has(id)
    ? { driver: "cloudflare", id, name, payload, status: "queued" } satisfies WorkflowRun<TPayload>
    // SAFETY: The existing instance belongs to this Workflow, so it has its payload type.
    : await readExisting(name, id) as WorkflowRun<TPayload>)
}

function createCloudflareDriver(binding: CloudflareWorkflowBinding): WorkflowRuntimeDriver {
  return {
    capabilities: cloudflareCapabilities,
    driver: "cloudflare",
    cancel: async ({ id, name }) => await cancelCloudflareRun(binding, name, id),
    get: async ({ id, name }) => (await readCloudflareRun(binding, name, id)).run,
    list: async () => unsupportedDriverOperation(cloudflareCapabilities, "list"),
    pause: async ({ id, name }) => await operateCloudflareRun(binding, name, id, "pause", (instance, status) => finishedRunStatuses.has(status) || status === "paused" ? undefined : () => instance.pause()),
    restart: async ({ id, name }) => await operateCloudflareRun(binding, name, id, "restart", instance => () => instance.restart()),
    resume: async ({ id, name }) => await operateCloudflareRun(binding, name, id, "resume", (instance, status) => status === "paused" ? () => instance.resume() : undefined),
    sendEvent: async ({ id, name }, event) => await sendCloudflareEvent(binding, name, id, event),
    start: async request => (await createCloudflareRuns(binding, [request]))[0]!,
    startBatch: async requests => await createCloudflareRuns(binding, requests),
  }
}

function createOpenWorkflowDriver(config: ResolvedWorkflowOptions): WorkflowRuntimeDriver {
  const driver: WorkflowRuntimeDriver = {
    capabilities: openWorkflowCapabilities,
    driver: "openworkflow",
    cancel: async ({ id, name }) => await (await loadOpenWorkflowRuntime()).cancelOpenWorkflowRun(config, name, id),
    get: async ({ id, name }) => await (await loadOpenWorkflowRuntime()).getOpenWorkflowRun(config, name, id),
    list: async ({ name }, options) => await (await loadOpenWorkflowRuntime()).listOpenWorkflowRunPage(config, name, options),
    pause: async () => unsupportedDriverOperation(openWorkflowCapabilities, "pause"),
    restart: async ({ id, name }) => await (await loadOpenWorkflowRuntime()).restartOpenWorkflowRun(config, name, id),
    resume: async () => unsupportedDriverOperation(openWorkflowCapabilities, "resume"),
    sendEvent: async ({ id, name }, event) => await (await loadOpenWorkflowRuntime()).sendOpenWorkflowEvent(config, name, id, event),
    start: async ({ customId, definition, id, name, rawPayload, runtimeEvent, startAt }) => await (await loadOpenWorkflowRuntime()).runOpenWorkflow(config, name, rawPayload, definition, customId ? { id } : {}, resolveDispatchObserver(runtimeEvent), startAt),
    startBatch: async requests => await (await loadOpenWorkflowRuntime()).runOpenWorkflowBatch(config, requests, event => resolveDispatchObserver(event)?.()),
  }
  return driver
}

function createLazyVercelDriver(workflowId: string, onDispatch?: () => void): WorkflowRuntimeDriver {
  let resolved: Promise<WorkflowRuntimeDriver> | undefined
  const getDriver = () => resolved ??= loadVercelRuntime().then(({ createVercelDriver }) => createVercelDriver(workflowId, onDispatch))
  return {
    capabilities: vercelCapabilities,
    driver: "vercel",
    cancel: async target => await (await getDriver()).cancel(target),
    get: async target => await (await getDriver()).get(target),
    list: async (target, options) => await (await getDriver()).list(target, options),
    pause: async target => await (await getDriver()).pause(target),
    restart: async target => await (await getDriver()).restart(target),
    resume: async target => await (await getDriver()).resume(target),
    sendEvent: async (target, event) => await (await getDriver()).sendEvent(target, event),
    start: async request => await (await getDriver()).start(request),
    startBatch: async requests => await (await getDriver()).startBatch(requests),
  }
}

function createLazyInlineDriver(driver: WorkflowDriver): WorkflowRuntimeDriver {
  let resolved: Promise<WorkflowRuntimeDriver> | undefined
  const getDriver = () => resolved ??= loadInlineRuntime().then(({ createInlineWorkflowDriver }) => createInlineWorkflowDriver(driver))
  return {
    capabilities: inlineWorkflowCapabilities,
    driver,
    cancel: async target => await (await getDriver()).cancel(target),
    get: async target => await (await getDriver()).get(target),
    list: async (target, options) => await (await getDriver()).list(target, options),
    pause: async target => await (await getDriver()).pause(target),
    restart: async target => await (await getDriver()).restart(target),
    resume: async target => await (await getDriver()).resume(target),
    sendEvent: async (target, event) => await (await getDriver()).sendEvent(target, event),
    start: async request => await (await getDriver()).start(request),
    startBatch: async requests => await (await getDriver()).startBatch(requests),
  }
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
    const bindingName = cloudflareBindingName(config.binding, name, definition)
    const binding = readCloudflareBinding(runtimeEvent, bindingName)
    if (!binding && !isDevelopmentServer()) throw workflowErrorDiagnostics.WORKFLOW_R0036({ binding: bindingName, name })
    return binding ? createCloudflareDriver(binding) : createLazyInlineDriver("cloudflare")
  }
  if (config.driver === "openworkflow") {
    if (isDiscoveredWorkflow(name)) return createOpenWorkflowDriver(config)
    if (definition && isAgentTurn(definition)) throw workflowErrorDiagnostics.WORKFLOW_AGENT_NOT_DISCOVERED({ name })
    if (definition) warnInlineWorkflow(name, "OpenWorkflow workers")
    return createLazyInlineDriver(config.driver)
  }
  const vercelWorkflowId = getVercelWorkflowId(name)
  if (vercelWorkflowId) return createLazyVercelDriver(vercelWorkflowId, resolveDispatchObserver(runtimeEvent))
  if (definition && !isAgentTurn(definition) && !isDiscoveredWorkflow(name) && !isDevelopmentServer()) warnInlineWorkflow(name, "Workflow DevKit")
  return createLazyInlineDriver(config.driver)
}

/** The capabilities of the driver of `name`. */
export function getWorkflowCapabilities(config: ResolvedWorkflowOptions, name: string, runtimeEvent: unknown): WorkflowCapabilities {
  if (config.driver === "cloudflare") {
    if (!isDevelopmentServer()) return cloudflareCapabilities
    return readCloudflareBinding(runtimeEvent, cloudflareBindingName(config.binding, name)) ? cloudflareCapabilities : inlineWorkflowCapabilities
  }
  return getWorkflowRuntimeDriver(config, name, runtimeEvent).capabilities
}
