import { mapWithLimit } from "@vite-hub/internal/concurrency"
import { detectHost } from "@vite-hub/runtime"
import { tryDeserializeResponse } from "@vite-hub/runtime/internal/response"
import { invariantError } from "@vite-hub/internal/invariant"
import { isSupabaseTransactionPooler, supabaseSessionUrl } from "@vite-hub/internal/supabase"
import { retryDelayMs } from "@vite-hub/runtime/grammar"
import { readNonRetryableStepResult, runSerializedWorkflowHandler, toNonRetryableStepResult } from "./execute.ts"
import { createWorkflowError } from "../errors.ts"
import { toWorkflowRunSummary } from "./driver.ts"
import { getWorkflowProviderStatus, runWorkflowProviderOperation } from "./provider-operation.ts"
import { toWorkflowRunError } from "./run-error.ts"
import { emitWorkflowFailed } from "./run-failed.ts"
import { createOpenWorkflowEventInbox } from "./openworkflow-events.ts"
import { createOpenWorkflowQueries } from "./openworkflow-queries.ts"
import { createOpenWorkflowSlots } from "./openworkflow-slots.ts"
import { validateWorkflowPayload } from "./payload.ts"
import { loadWorkflowDefinition } from "./state.ts"
import { resolveOpenWorkflowStorage } from "../internal/openworkflow-storage.ts"

import type { RetryPolicy } from "openworkflow"
import type { WorkflowDriverListOptions, WorkflowDriverStartRequest } from "./driver.ts"
import type { OpenWorkflowEventInbox } from "./openworkflow-events.ts"
import type { OpenWorkflowBatchRow, OpenWorkflowProjectedStepAttempt, OpenWorkflowQueries, OpenWorkflowReplayAttempt, StoredRunIdentity } from "./openworkflow-queries.ts"
import type { ResolvedWorkflowOptions, ResolvedWorkflowStepOptions, WorkflowConcurrencySlots, WorkflowDefinition, WorkflowEvent, WorkflowProviderStep, WorkflowRun, WorkflowRunList, WorkflowRunStatus, WorkflowRunStep, WorkflowRuntimeConfigValue, WorkflowRuntimeEnvDeclarationLike, WorkflowStartOptions } from "../types.ts"
import { workflowErrorDiagnostics } from "../error-diagnostics.ts"
import { defaultOpenWorkflowSqlitePath } from "../internal/openworkflow-defaults.ts"

type OpenWorkflowModule = typeof import("openworkflow")
type NodeFsModule = typeof import("node:fs")
type NodePathModule = typeof import("node:path")
type OpenWorkflowPostgresModule = typeof import("openworkflow/postgres")
type OpenWorkflowSqliteModule = typeof import("openworkflow/sqlite")
type OpenWorkflowClient = InstanceType<OpenWorkflowModule["OpenWorkflow"]>
type OpenWorkflowBackend = Awaited<ReturnType<OpenWorkflowPostgresModule["BackendPostgres"]["connect"]>> | ReturnType<OpenWorkflowSqliteModule["BackendSqlite"]["connect"]>
type OpenWorkflowRunnable = ReturnType<OpenWorkflowClient["defineWorkflow"]>
type OpenWorkflowRun = Awaited<ReturnType<OpenWorkflowBackend["getWorkflowRun"]>>
type OpenWorkflowRunStatus = NonNullable<Parameters<OpenWorkflowBackend["listWorkflowRuns"]>[0]["status"]>
type OpenWorkflowStepAttempt = Awaited<ReturnType<OpenWorkflowBackend["listStepAttempts"]>>["data"][number]
type OpenWorkflowStepApi = Parameters<Parameters<OpenWorkflowClient["defineWorkflow"]>[1]>[0]["step"]
type OpenWorkflowJsonValue = NonNullable<Parameters<OpenWorkflowClient["sendSignal"]>[0]["data"]>
// doctor-disable-next-line typescript/evidence/no-caller-chosen-result-type -- Dynamic imports preserve the module type supplied by each internal call site.
type OpenWorkflowImporter = <T>(specifier: string) => Promise<T>
const defaultImporter: OpenWorkflowImporter = specifier => import(/* @vite-ignore */ specifier)
let openWorkflowImporter = defaultImporter

interface OpenWorkflowRuntime {
  backend: OpenWorkflowBackend
  client: OpenWorkflowClient
  definitions: Map<string, WorkflowDefinition>
  events: () => OpenWorkflowEventInbox
  findRunId: OpenWorkflowQueries["findRunId"]
  findRuns: OpenWorkflowQueries["findRuns"]
  insertPostgresBatch: OpenWorkflowQueries["insertPostgresBatch"]
  insertSqliteBatch: OpenWorkflowQueries["insertSqliteBatch"]
  loadReplayMetadata: OpenWorkflowQueries["loadReplayMetadata"]
  loadRun: OpenWorkflowQueries["loadRun"]
  loadRunSteps: OpenWorkflowQueries["loadRunSteps"]
  retireRunKey: OpenWorkflowQueries["retireRunKey"]
  slots: (workflow: string, run: string) => WorkflowConcurrencySlots
  wakeWorkers: Set<() => void>
  workflows: Map<string, OpenWorkflowRunnable>
}

let runtimes = new Map<string, Promise<OpenWorkflowRuntime>>()

// doctor-disable-next-line typescript/evidence/no-caller-chosen-result-type -- The internal importer contract carries each requested module type.
async function importOpenWorkflowModule<T>(specifier: string, importer: OpenWorkflowImporter): Promise<T> {
  return await runWorkflowProviderOperation("openworkflow", "import", () => importer<T>(specifier))
}

function readEnv(name: string): string | undefined {
  // SAFETY: This provider runs in hosts where Node's process global is optional.
  const env = (globalThis as { process?: { env?: Record<string, string | undefined> } }).process?.env
  const value = env?.[name]
  return typeof value === "string" && value.trim() ? value.trim() : undefined
}

function resolveRuntimeConfigValue(value: WorkflowRuntimeConfigValue | undefined): string | undefined {
  if (typeof value === "string" || typeof value === "undefined") {
    return value
  }
  for (const name of getRuntimeEnvNames(value)) {
    const resolved = readEnv(name)
    if (resolved) return resolved
  }
  return typeof value.default === "string" && value.default.trim() ? value.default.trim() : undefined
}

function getRuntimeEnvNames(value: WorkflowRuntimeEnvDeclarationLike): string[] {
  return value.source?.names ?? (value.source?.name ? [value.source.name] : [])
}

function normalizeSqlitePath(path: string): string {
  if (/^(?:libsql:|https?:\/\/)/i.test(path)) {
    throw workflowErrorDiagnostics.WORKFLOW_R0018({ message: `OpenWorkflow SQLite storage requires a local SQLite file path, received ${JSON.stringify(path)}.` })
  }
  if (/^[a-z][a-z0-9+.-]*:/i.test(path) && !path.startsWith("file:")) {
    throw workflowErrorDiagnostics.WORKFLOW_R0019({ message: `OpenWorkflow SQLite storage received unsupported storage URL ${JSON.stringify(path)}.` })
  }
  return path.startsWith("file:") ? path.slice("file:".length) : path
}

async function prepareSqlitePath(path: string, importer: OpenWorkflowImporter): Promise<string> {
  if (path !== ":memory:") {
    const [{ mkdirSync }, { dirname }] = await Promise.all([
      importOpenWorkflowModule<NodeFsModule>("node:fs", importer),
      importOpenWorkflowModule<NodePathModule>("node:path", importer),
    ])
    mkdirSync(dirname(path), { recursive: true })
  }
  return path
}

/**
 * Where the storage came from: `configured` options or environment variables, the Postgres Default `database` of the
 * app, or the `default` SQLite file.
 */
export type OpenWorkflowStorageSource = "configured" | "database" | "default"

type OpenWorkflowStorageConfig =
  | { backend: "postgres", namespaceId: string, runMigrations?: boolean, schema: string, source: OpenWorkflowStorageSource, url: string }
  | { backend: "sqlite", namespaceId: string, path: string, runMigrations?: boolean, source: OpenWorkflowStorageSource }

let databaseUrlResolver: (() => string | undefined) | undefined

/**
 * Makes OpenWorkflow use the Postgres Default Database of the app when no OpenWorkflow storage is configured. The
 * generated startup plugin installs it when the build has a Postgres Default Database.
 */
export function setOpenWorkflowDatabaseUrl(resolve: (() => string | undefined) | undefined): void {
  databaseUrlResolver = resolve
}

function readDatabasePostgresUrl(): string | undefined {
  if (!databaseUrlResolver) return undefined
  const url = databaseUrlResolver()?.trim()
  if (!url) throw workflowErrorDiagnostics.WORKFLOW_OPENWORKFLOW_DATABASE_URL_MISSING()
  return url
}

function getOpenWorkflowConfig(config: ResolvedWorkflowOptions): OpenWorkflowStorageConfig {
  if (config.driver !== "openworkflow") {
    throw workflowErrorDiagnostics.WORKFLOW_R0020({ message: `OpenWorkflow runtime requires workflow.driver "openworkflow", received "${config.driver}".` })
  }
  if ("database" in config && config.database !== undefined) {
    throw workflowErrorDiagnostics.WORKFLOW_R0027({ message: "`workflow.database` is not supported. Set `workflow.sqlite.path` or `workflow.postgres.url` explicitly." })
  }

  const sqlite = config.sqlite || {}
  const postgres = config.postgres || {}
  if (postgres.url !== undefined && sqlite.path !== undefined) {
    throw workflowErrorDiagnostics.WORKFLOW_R0030({ message: "`workflow.postgres.url` and `workflow.sqlite.path` cannot both configure OpenWorkflow storage." })
  }
  const explicitSqlitePath = resolveRuntimeConfigValue(sqlite.path)
  const explicitPostgresUrl = resolveRuntimeConfigValue(postgres.url)?.trim()
  if (sqlite.path !== undefined && !explicitSqlitePath?.trim()) {
    throw workflowErrorDiagnostics.WORKFLOW_R0028({ message: "`workflow.sqlite.path` must resolve to a non-empty local SQLite path. Check its runtime environment declaration." })
  }
  if (postgres.url !== undefined && !explicitPostgresUrl) {
    throw workflowErrorDiagnostics.WORKFLOW_R0029({ message: "`workflow.postgres.url` must resolve to a non-empty Postgres URL. Check its runtime environment declaration." })
  }
  const storage = resolveOpenWorkflowStorage({ postgresUrl: explicitPostgresUrl, sqlitePath: explicitSqlitePath }, readEnv)
  if (storage.backend === "sqlite" && (storage.source !== "default" || !databaseUrlResolver) && detectHost() === "aws-lambda") {
    throw workflowErrorDiagnostics.WORKFLOW_LAMBDA_REQUIRES_POSTGRES()
  }
  if (storage.backend === "sqlite" && storage.source !== "default") {
    return {
      backend: "sqlite",
      namespaceId: sqlite.namespaceId || readEnv("OPENWORKFLOW_NAMESPACE_ID") || "production",
      path: normalizeSqlitePath(storage.path),
      runMigrations: sqlite.runMigrations,
      source: "configured",
    }
  }

  const configuredUrl = storage.backend === "postgres" ? storage.url : undefined
  const url = configuredUrl || readDatabasePostgresUrl()
  if (url) {
    return {
      backend: "postgres",
      namespaceId: postgres.namespaceId || readEnv("OPENWORKFLOW_NAMESPACE_ID") || "production",
      runMigrations: postgres.runMigrations,
      schema: postgres.schema || readEnv("OPENWORKFLOW_SCHEMA") || "openworkflow",
      source: configuredUrl ? "configured" : "database",
      url,
    }
  }

  if (/^postgres(?:ql)?:\/\//i.test(readEnv("DATABASE_URL") || "")) {
    throw workflowErrorDiagnostics.WORKFLOW_OPENWORKFLOW_DATABASE_URL_IGNORED()
  }

  return {
    backend: "sqlite",
    namespaceId: sqlite.namespaceId || readEnv("OPENWORKFLOW_NAMESPACE_ID") || "production",
    path: defaultOpenWorkflowSqlitePath,
    runMigrations: sqlite.runMigrations,
    source: "default",
  }
}

function reportFailedRuns<TBackend extends OpenWorkflowBackend>(backend: TBackend, definitions: ReadonlyMap<string, WorkflowDefinition>): TBackend {
  const failWorkflowRun: TBackend["failWorkflowRun"] = async (params) => {
    const run = await backend.failWorkflowRun(params)
    if (run.status === "failed") {
      await emitWorkflowFailed(run.workflowName, run.idempotencyKey || run.id, run.error ?? params.error, definitions.get(run.workflowName))
    }
    return run
  }
  return new Proxy(backend, {
    get(target, property) {
      if (property === "failWorkflowRun") return failWorkflowRun
      const value: unknown = Reflect.get(target, property)
      return typeof value === "function" ? value.bind(target) : value
    },
  })
}

function withoutPreparedStatements(url: string): string {
  const parsed = new URL(url)
  parsed.searchParams.set("prepare", "false")
  return parsed.toString()
}

async function createOpenWorkflowRuntime(
  options: OpenWorkflowStorageConfig,
  importer: OpenWorkflowImporter,
): Promise<OpenWorkflowRuntime> {
  const definitions = new Map<string, WorkflowDefinition>()
  const [{ OpenWorkflow }, backendModule] = await Promise.all([
    importOpenWorkflowModule<OpenWorkflowModule>("openworkflow", importer),
    options.backend === "sqlite"
      ? importOpenWorkflowModule<OpenWorkflowSqliteModule>("openworkflow/sqlite", importer)
      : importOpenWorkflowModule<OpenWorkflowPostgresModule>("openworkflow/postgres", importer),
  ])
  const { backend, client } = await runWorkflowProviderOperation("openworkflow", "connect", async () => {
    let backend: OpenWorkflowBackend
    if (options.backend === "sqlite") {
      // SAFETY: The discriminated storage options select the matching dynamically imported backend module.
      backend = await (backendModule as OpenWorkflowSqliteModule).BackendSqlite.connect(await prepareSqlitePath(options.path, importer), {
        namespaceId: options.namespaceId,
        ...(typeof options.runMigrations === "boolean" ? { runMigrations: options.runMigrations } : {}),
      })
    }
    else {
      // SAFETY: The postgres storage branch selects the dynamically imported OpenWorkflowPostgresModule.
      const { BackendPostgres } = backendModule as OpenWorkflowPostgresModule
      const connect = { namespaceId: options.namespaceId, schema: options.schema }
      const pooled = isSupabaseTransactionPooler(options.url)
      if (pooled && options.runMigrations !== false) {
        const sessionMigrator = await BackendPostgres.connect(supabaseSessionUrl(options.url), connect)
        await sessionMigrator.stop()
      }
      backend = pooled
        ? await BackendPostgres.connect(withoutPreparedStatements(options.url), { ...connect, runMigrations: false })
        : await BackendPostgres.connect(options.url, { ...connect, ...(typeof options.runMigrations === "boolean" ? { runMigrations: options.runMigrations } : {}) })
    }
    return { backend, client: new OpenWorkflow({ backend: reportFailedRuns(backend, definitions) }) }
  })
  let slots: ReturnType<typeof createOpenWorkflowSlots> | undefined
  let events: OpenWorkflowEventInbox | undefined
  const storage = options.backend === "sqlite"
    ? { backend: "sqlite", namespaceId: options.namespaceId } as const
    : { backend: "postgres", namespaceId: options.namespaceId, schema: options.schema } as const

  const queries = createOpenWorkflowQueries(backend, storage, () => missingBackendConnection(options.backend))

  return {
    backend,
    client,
    definitions,
    events: () => events ??= createOpenWorkflowEventInbox(backend, storage),
    findRunId: queries.findRunId,
    findRuns: queries.findRuns,
    insertPostgresBatch: queries.insertPostgresBatch,
    insertSqliteBatch: queries.insertSqliteBatch,
    loadReplayMetadata: queries.loadReplayMetadata,
    loadRun: queries.loadRun,
    loadRunSteps: queries.loadRunSteps,
    retireRunKey: queries.retireRunKey,
    slots: (workflow, run) => (slots ??= createOpenWorkflowSlots(backend, storage))(workflow, run),
    wakeWorkers: new Set(),
    workflows: new Map(),
  }
}

function missingBackendConnection(backend: OpenWorkflowStorageConfig["backend"]): never {
  throw invariantError(`OpenWorkflow backends keep their connection in \`db\` (SQLite) or \`pg\` (Postgres), but the ${backend} backend has neither`)
}

/** The storage that OpenWorkflow uses for `config` now, without credentials. */
export function describeOpenWorkflowStorage(config: ResolvedWorkflowOptions): { backend: "postgres" | "sqlite", location: string, source: OpenWorkflowStorageSource } {
  const storage = getOpenWorkflowConfig(config)
  return storage.backend === "sqlite"
    ? { backend: "sqlite", location: storage.path, source: storage.source }
    : { backend: "postgres", location: `schema ${storage.schema}`, source: storage.source }
}

export async function getOpenWorkflowRuntime(config: ResolvedWorkflowOptions): Promise<OpenWorkflowRuntime> {
  const cache = runtimes
  const options = getOpenWorkflowConfig(config)
  const key = JSON.stringify(options)
  let runtime = cache.get(key)
  if (!runtime) {
    runtime = createOpenWorkflowRuntime(options, openWorkflowImporter)
    cache.set(key, runtime)
    void runtime.catch(() => {
      if (cache.get(key) === runtime) cache.delete(key)
    })
  }
  const resolved = await runtime
  if (cache !== runtimes) {
    throw createWorkflowError({
      code: "OPENWORKFLOW_RUNTIME_RESET",
      details: { driver: "openworkflow" },
    })
  }
  return resolved
}

const maximumRetryIntervalMs = 365 * 86_400_000

function openWorkflowRetry({ retries }: ResolvedWorkflowStepOptions) {
  const initial = Math.min(retries.delayMs, retries.maxDelayMs ?? maximumRetryIntervalMs, maximumRetryIntervalMs)
  const delayAfter = (retry: number) => Math.min(retryDelayMs({ ...retries, delayMs: initial }, retry), maximumRetryIntervalMs)
  const policy: RetryPolicy = {
    backoffCoefficient: retries.backoff === "exponential" ? 2 : 1,
    initialInterval: `${initial}ms`,
    maximumAttempts: retries.limit + 1,
    maximumInterval: `${Math.max(initial, delayAfter(Math.max(retries.limit, 1)))}ms`,
  }
  return { limit: retries.limit, policy, delayAfter }
}

const openWorkflowControlErrorNames: ReadonlySet<string> = new Set(["SleepSignal", "SleepSignalError", "StaleExecutionBranchError", "StepError", "StepLimitExceededError"])

function isOpenWorkflowControlError(error: unknown): error is Error {
  return error instanceof Error && openWorkflowControlErrorNames.has(error.name)
}

interface FailedStepResult {
  "~vitehubStepError": { code?: string, message: string, name: string }
}

function toFailedStepResult(error: unknown): FailedStepResult {
  if (!(error instanceof Error)) return { "~vitehubStepError": { message: String(error), name: "Error" } }
  return { "~vitehubStepError": { ...("code" in error && typeof error.code === "string" ? { code: error.code } : {}), message: error.message, name: error.name } }
}

function readFailedStepResult(value: unknown): Error | undefined {
  if (typeof value !== "object" || value === null || !("~vitehubStepError" in value)) return undefined
  const payload = value["~vitehubStepError"]
  if (typeof payload !== "object" || payload === null || !("message" in payload) || !("name" in payload)) return undefined
  const { message, name } = payload
  const code = "code" in payload ? payload.code : undefined
  if (typeof message !== "string" || typeof name !== "string" || (code !== undefined && typeof code !== "string")) return undefined
  const error = new Error(message)
  error.name = name
  return code === undefined ? error : Object.assign(error, { code })
}

function createOpenWorkflowStepNames(): (name: string) => string {
  const used = new Set<string>()
  const nextIndex = new Map<string, number>()
  return (name) => {
    if (!used.has(name)) {
      used.add(name)
      return name
    }
    for (let index = nextIndex.get(name) ?? 1; ; index++) {
      const resolved = `${name}:${index}`
      if (used.has(resolved)) continue
      nextIndex.set(name, index + 1)
      used.add(resolved)
      return resolved
    }
  }
}

const openWorkflowInboxStepPrefix = "~vitehubInbox:"

function openWorkflowEventSignal(runId: string, type: string): string {
  return `vitehub:event:${runId}:${type}`
}

function toOpenWorkflowEventData(event: WorkflowEvent): OpenWorkflowJsonValue {
  return JSON.parse(JSON.stringify({ payload: event.payload, timestamp: event.timestamp.toISOString(), type: event.type }))
}

function readOpenWorkflowEvent(data: unknown): WorkflowEvent {
  // SAFETY: Only `sendOpenWorkflowEvent()` sends to the event signals, with the shape of `toOpenWorkflowEventData()`.
  const { payload, timestamp, type } = data as { payload?: unknown, timestamp: string, type: string }
  return { payload, timestamp: new Date(timestamp), type }
}

interface OpenWorkflowExecution {
  settle: (handler: Promise<unknown>) => Promise<unknown>
  step: WorkflowProviderStep
}

function createOpenWorkflowExecution(step: OpenWorkflowStepApi, runId: string, attempts: readonly OpenWorkflowReplayAttempt[], inbox: () => OpenWorkflowEventInbox): OpenWorkflowExecution {
  let pending: Error | undefined
  let retryWait: Promise<void> | undefined
  const names = createOpenWorkflowStepNames()
  const latest = new Map<string, OpenWorkflowReplayAttempt>()
  const failures = new Map<string, number>()
  for (const attempt of attempts) {
    latest.set(attempt.stepName, attempt)
    if (attempt.status === "failed") failures.set(attempt.stepName, (failures.get(attempt.stepName) ?? 0) + 1)
  }

  function throwPending(): void {
    if (pending) throw pending
  }

  async function control<T>(operation: () => Promise<T>): Promise<T> {
    if (retryWait) await retryWait
    throwPending()
    try {
      return await operation()
    }
    catch (error) {
      if (isOpenWorkflowControlError(error)) pending ??= error
      throw error
    }
  }

  return {
    async settle(handler) {
      const outcome = await handler.then(value => ({ value }), (error: unknown) => ({ error }))
      if (retryWait) await retryWait
      throwPending()
      if ("error" in outcome) throw outcome.error
      return outcome.value
    },
    step: {
      do: async (name, options, run) => {
        const output = await control(async () => {
          const stepName = names(name)
          const { delayAfter, limit, policy } = openWorkflowRetry(options)
          const failed = failures.get(stepName) ?? 0
          const last = latest.get(stepName)
          if (last?.status === "failed" && last.finishedAt && failed <= limit) {
            const remaining = Math.ceil(last.finishedAt.getTime() + delayAfter(failed) - Date.now())
            if (remaining > 0) {
              retryWait = step.sleep(`~vitehubRetry:${last.id}`, `${remaining}ms`)
              await retryWait
            }
          }
          return await step.run({ name, retryPolicy: policy }, async () => {
            try {
              return await run(failed + 1)
            }
            catch (error) {
              const result = toNonRetryableStepResult(error)
              if (result) return result
              if (failed >= limit) return toFailedStepResult(error)
              throw error
            }
          })
        })
        const error = readNonRetryableStepResult(output) ?? readFailedStepResult(output)
        if (error) throw error
        // SAFETY: Only a step that failed returns one of the results above, and the check above throws for them.
        return output as Awaited<ReturnType<typeof run>>
      },
      sleep: async (name, milliseconds) => await control(async () => {
        names(name)
        await step.sleep(name, `${milliseconds}ms`)
      }),
      waitForEvent: async (name, { timeout, type = name }) => await control(async () => {
        const stepName = names(name)
        const kept = await step.run({ name: `${openWorkflowInboxStepPrefix}${stepName}` }, async () => await inbox().take(runId, type))
        if (kept !== null) return readOpenWorkflowEvent(JSON.parse(kept))
        const received = await step.waitForSignal<unknown>({ name, signal: openWorkflowEventSignal(runId, type), ...(timeout === undefined ? {} : { timeout }) })
        return received ? readOpenWorkflowEvent(received.data) : null
      }),
    },
  }
}

/**
 * Registers `definition` as an OpenWorkflow workflow. OpenWorkflow stores the payload as JSON, so the run checks the
 * payload with `definition.schema` again. A `Date` from the schema output then reaches `run()` as a `Date`.
 */
export async function registerOpenWorkflowDefinition(
  runtime: OpenWorkflowRuntime,
  name: string,
  definition: WorkflowDefinition,
): Promise<OpenWorkflowRunnable> {
  const existing = runtime.workflows.get(name)
  if (existing) {
    return existing
  }

  // SAFETY: The registered ViteHub definition and OpenWorkflow runnable share this payload and result contract.
  const openWorkflowDefinition = definition as never
  runtime.definitions.set(name, definition)
  const workflow = runtime.client.defineWorkflow({ name }, async ({ input, run, step }) => {
    const metadata = await runtime.loadReplayMetadata(run.id)
    const idempotencyKey = metadata
      ? metadata.idempotencyKey
      : (await runtime.backend.getWorkflowRun({ workflowRunId: run.id }))?.idempotencyKey ?? null
    const attempts = metadata
      ? metadata.attempts
      : await listOpenWorkflowStepAttempts(runtime.backend, run.id)
    const execution = createOpenWorkflowExecution(step, run.id, attempts, runtime.events)
    return await execution.settle(runSerializedWorkflowHandler({
      id: idempotencyKey || run.id,
      name,
      payload: await validateWorkflowPayload(name, definition.schema, input),
      driver: "openworkflow",
      ...(definition.concurrency === undefined ? {} : { slots: runtime.slots(name, run.id) }),
      step: execution.step,
      timestamp: run.createdAt,
    }, openWorkflowDefinition))
  })
  runtime.workflows.set(name, workflow)
  return workflow
}

function normalizeOpenWorkflowStatus(status: unknown): WorkflowRunStatus {
  switch (String(status || "").toLowerCase()) {
    case "completed":
    case "succeeded":
      return "completed"
    case "canceled":
      return "cancelled"
    case "failed":
      return "failed"
    case "pending":
      return "queued"
    case "running":
    case "sleeping":
      return "running"
    default:
      return "unknown"
  }
}

type SerializableOpenWorkflowRun = Pick<NonNullable<OpenWorkflowRun>, "createdAt" | "error" | "finishedAt" | "id" | "idempotencyKey" | "namespaceId" | "output" | "startedAt" | "status" | "version" | "workerId" | "workflowName">

function normalizeOpenWorkflowRunStatus(run: { status: string, workerId: string | null }): WorkflowRunStatus {
  if (run.status === "sleeping" || (run.status === "running" && !run.workerId)) return "waiting"
  return normalizeOpenWorkflowStatus(run.status)
}

// doctor-disable-next-line typescript/evidence/no-caller-chosen-result-type -- The registered Workflow Definition determines the provider result type.
function serializeOpenWorkflowRun<TResult = unknown>(run: SerializableOpenWorkflowRun | OpenWorkflowBatchRow | null | undefined, name: string): WorkflowRun<never, TResult> {
  if (!run || run.workflowName !== name) {
    return {
      driver: "openworkflow",
      id: run?.id || "",
      name,
      status: "unknown",
    }
  }

  // SAFETY: OpenWorkflow returns the result produced by the registered WorkflowDefinition<TResult>.
  const result = (tryDeserializeResponse(run.output) ?? run.output) as TResult | undefined
  const status = normalizeOpenWorkflowRunStatus(run)
  return {
    ...(status === "failed" ? { error: toWorkflowRunError(run.error) } : {}),
    ...(run.finishedAt ? { completedAt: run.finishedAt } : {}),
    createdAt: run.createdAt,
    ...(run.startedAt ? { startedAt: run.startedAt } : {}),
    id: run.idempotencyKey || run.id,
    metadata: {
      namespaceId: run.namespaceId,
      version: run.version,
      workflowName: run.workflowName,
    },
    name,
    driver: "openworkflow",
    ...(status === "completed" ? { result } : {}),
    status,
  }
}

function toWorkflowRunStepError(error: unknown): WorkflowRunStep["error"] {
  const message = typeof error === "object" && error !== null && "message" in error ? error.message : undefined
  return { message: typeof message === "string" && message ? message : "Workflow step failed." }
}

function toWorkflowRunSteps(attempts: readonly OpenWorkflowProjectedStepAttempt[]): WorkflowRunStep[] {
  const steps = new Map<string, WorkflowRunStep>()
  for (const attempt of attempts) {
    if (attempt.stepName.startsWith(openWorkflowInboxStepPrefix)) continue
    const nonRetryable = readNonRetryableStepResult(attempt.output) ?? readFailedStepResult(attempt.output)
    steps.set(attempt.stepName, {
      attempt: (steps.get(attempt.stepName)?.attempt ?? 0) + 1,
      ...(attempt.finishedAt ? { completedAt: attempt.finishedAt } : {}),
      ...(attempt.status === "failed" || nonRetryable ? { error: toWorkflowRunStepError(nonRetryable ?? attempt.error) } : {}),
      id: attempt.id,
      name: attempt.stepName,
      ...(attempt.context?.kind === "sleep" ? { sleepUntil: new Date(attempt.context.resumeAt) } : {}),
      ...(attempt.startedAt ? { startedAt: attempt.startedAt } : {}),
      status: nonRetryable ? "failed" : normalizeOpenWorkflowStatus(attempt.status),
    })
  }
  return [...steps.values()]
}

async function listOpenWorkflowStepAttempts(backend: OpenWorkflowBackend, workflowRunId: string): Promise<OpenWorkflowStepAttempt[]> {
  const attempts: OpenWorkflowStepAttempt[] = []
  let after: string | undefined
  do {
    const page = await backend.listStepAttempts({ workflowRunId, limit: 100, ...(after ? { after } : {}) })
    attempts.push(...page.data)
    after = page.pagination.next ?? undefined
  } while (after)
  return attempts
}

function wakeOpenWorkflowWorkers(runtime: OpenWorkflowRuntime): void {
  for (const wake of runtime.wakeWorkers) wake()
}

async function registerWorkflowForRun<TPayload, TResult>(
  runtime: OpenWorkflowRuntime,
  name: string,
  definition: WorkflowDefinition<TPayload, TResult>,
): Promise<OpenWorkflowRunnable> {
  // SAFETY: Registration preserves this Workflow Definition's payload and result contract in the provider runnable.
  return await registerOpenWorkflowDefinition(runtime, name, definition as unknown as WorkflowDefinition)
}

export async function runOpenWorkflow<TPayload = unknown, TResult = unknown>(
  config: ResolvedWorkflowOptions,
  name: string,
  payload: unknown,
  definition: WorkflowDefinition<TPayload, TResult>,
  options: WorkflowStartOptions,
  onDispatch?: () => void,
  startAt?: number,
  fresh = false,
): Promise<WorkflowRun<TPayload, TResult>> {
  const runtime = await getOpenWorkflowRuntime(config)
  const workflow = await registerWorkflowForRun(runtime, name, definition)
  onDispatch?.()
  let firstAcknowledgementUnknown = false
  const handle = await runWorkflowProviderOperation("openworkflow", "run", async () => {
    const existingId = options.id && !fresh ? await runtime.findRunId(name, options.id) : undefined
    const existing = existingId ? await runtime.backend.getWorkflowRun({ workflowRunId: existingId }) : null
    if (existing?.workflowName === name) return { workflowRun: existing }
    const runOptions = options.id || startAt !== undefined
      ? { ...(options.id ? { idempotencyKey: options.id } : {}), ...(startAt === undefined ? {} : { availableAt: new Date(startAt) }) }
      : undefined
    const start = () => workflow.run(payload, runOptions)
    const started = await start().catch((error) => {
      if (!options.id) throw error
      firstAcknowledgementUnknown = getWorkflowProviderStatus(error) === undefined
      return start()
    })
    if (startAt === undefined || startAt <= Date.now()) wakeOpenWorkflowWorkers(runtime)
    return started
  }, {
    acknowledgement: (_error, status) => firstAcknowledgementUnknown || status === undefined
      ? "unknown"
      : status < 500 ? "rejected" : undefined,
  })
  return await runWorkflowProviderOperation("openworkflow", "run", async () => {
    const serialized = serializeOpenWorkflowRun<TResult>(handle.workflowRun, name)
    return {
      ...serialized,
      metadata: { ...(options.id ? { idempotencyKey: options.id } : {}), workflow: name },
    }
  })
}

const openWorkflowBatchConcurrency = 10

export async function runOpenWorkflowBatch<TPayload = unknown>(
  config: ResolvedWorkflowOptions,
  requests: Array<WorkflowDriverStartRequest<TPayload>>,
  onDispatch?: (runtimeEvent: unknown) => void,
): Promise<Array<WorkflowRun<TPayload>>> {
  if (!requests.length) return []
  const runtime = await getOpenWorkflowRuntime(config)
  const first = requests[0]!
  const name = first.name
  const workflow = await registerWorkflowForRun(runtime, name, first.definition)
  for (const request of requests) onDispatch?.(request.runtimeEvent)

  const batched = await runWorkflowProviderOperation("openworkflow", "run", async () => runtime.insertSqliteBatch(name, requests) ?? await runtime.insertPostgresBatch(name, requests))
  if (batched) {
    const now = Date.now()
    if (batched.created && requests.some(request => request.startAt === undefined || request.startAt <= now)) {
      wakeOpenWorkflowWorkers(runtime)
    }
    return batched.rows.map((row, index) => {
      const request = requests[index]!
      const serialized = serializeOpenWorkflowRun(row, name)
      return {
        ...serialized,
        metadata: { ...(request.customId ? { idempotencyKey: request.id } : {}), workflow: name },
      }
    })
  }

  const results: Array<WorkflowRun<TPayload>> = Array.from({ length: requests.length })
  const lanes: Array<Array<{ index: number, request: WorkflowDriverStartRequest<TPayload> }>> = []
  const customIdLanes = new Map<string, Array<{ index: number, request: WorkflowDriverStartRequest<TPayload> }>>()
  for (let index = 0; index < requests.length; index++) {
    const request = requests[index]!
    if (!request.customId) {
      lanes.push([{ index, request }])
      continue
    }
    let lane = customIdLanes.get(request.id)
    if (!lane) {
      lane = []
      customIdLanes.set(request.id, lane)
      lanes.push(lane)
    }
    lane.push({ index, request })
  }
  let shouldWake = false
  await mapWithLimit(lanes, openWorkflowBatchConcurrency, async (lane) => {
    for (const { index, request } of lane) {
      let firstAcknowledgementUnknown = false
      const handle = await runWorkflowProviderOperation("openworkflow", "run", async () => {
        const existingId = request.customId ? await runtime.findRunId(name, request.id) : undefined
        const existing = existingId ? await runtime.backend.getWorkflowRun({ workflowRunId: existingId }) : null
        if (existing?.workflowName === name) return { created: false, workflowRun: existing }
        const runOptions = request.customId || request.startAt !== undefined
          ? { ...(request.customId ? { idempotencyKey: request.id } : {}), ...(request.startAt === undefined ? {} : { availableAt: new Date(request.startAt) }) }
          : undefined
        const start = () => workflow.run(request.rawPayload, runOptions)
        const started = await start().catch((error) => {
          if (!request.customId) throw error
          firstAcknowledgementUnknown = getWorkflowProviderStatus(error) === undefined
          return start()
        })
        return { created: true, workflowRun: started.workflowRun }
      }, {
        acknowledgement: (_error, status) => firstAcknowledgementUnknown || status === undefined
          ? "unknown"
          : status < 500 ? "rejected" : undefined,
      })
      if (handle.created && (request.startAt === undefined || request.startAt <= Date.now())) shouldWake = true
      const serialized = serializeOpenWorkflowRun(handle.workflowRun, name)
      results[index] = {
        ...serialized,
        metadata: { ...(request.customId ? { idempotencyKey: request.id } : {}), workflow: name },
      }
    }
  })
  if (shouldWake) wakeOpenWorkflowWorkers(runtime)
  return results
}

// doctor-disable-next-line typescript/evidence/no-caller-chosen-result-type -- Workflow handles intentionally retain their definition's payload and result types across provider reads.
export async function getOpenWorkflowRun<TPayload = unknown, TResult = unknown>(
  config: ResolvedWorkflowOptions,
  name: string,
  id: string,
  lookup: "key-or-id" | "provider-id" = "key-or-id",
  options?: { includeSteps?: boolean },
): Promise<WorkflowRun<TPayload, TResult>> {
  const runtime = await getOpenWorkflowRuntime(config)
  const includeSteps = options?.includeSteps ?? true
  return await runWorkflowProviderOperation("openworkflow", "get", async () => {
    const loaded = await runtime.loadRun(name, id, lookup)
    let run: SerializableOpenWorkflowRun | OpenWorkflowBatchRow | null
    if (loaded !== undefined) {
      run = loaded
    }
    else {
      const workflowRunId = lookup === "provider-id" ? id : await runtime.findRunId(name, id) ?? id
      run = await runtime.backend.getWorkflowRun({ workflowRunId })
    }
    if (!run || run.workflowName !== name) return { driver: "openworkflow" as const, id, name, status: "unknown" as const }
    const serialized = serializeOpenWorkflowRun<TResult>(run, name)
    if (!includeSteps) return serialized
    const steps = await runtime.loadRunSteps(run.id)
    return { ...serialized, steps: toWorkflowRunSteps(steps ?? await listOpenWorkflowStepAttempts(runtime.backend, run.id)) }
  })
}

export async function findOpenWorkflowRuns(config: ResolvedWorkflowOptions, id: string, name?: string): Promise<StoredRunIdentity[]> {
  const runtime = await getOpenWorkflowRuntime(config)
  return await runWorkflowProviderOperation("openworkflow", "get-run", async () => await runtime.findRuns(id, name))
}

const terminalOpenWorkflowStatuses: ReadonlySet<WorkflowRunStatus> = new Set(["cancelled", "completed", "failed"])

const openWorkflowListStatuses: Readonly<Record<NonNullable<WorkflowDriverListOptions["status"]>, OpenWorkflowRunStatus | undefined>> = {
  cancelled: "canceled",
  completed: "completed",
  failed: "failed",
  paused: undefined,
  queued: "pending",
  running: "running",
  waiting: "running",
}

function isOpenWorkflowCursor(cursor: string): boolean {
  try {
    const parsed: unknown = JSON.parse(Buffer.from(cursor, "base64").toString("utf8"))
    return typeof parsed === "object" && parsed !== null && "id" in parsed && typeof parsed.id === "string"
      && "createdAt" in parsed && !Number.isNaN(new Date(String(parsed.createdAt)).getTime())
  }
  catch {
    return false
  }
}

export async function listOpenWorkflowRunPage(config: ResolvedWorkflowOptions, name: string, { cursor, limit, status }: WorkflowDriverListOptions): Promise<WorkflowRunList> {
  const nativeStatus = status === undefined ? undefined : openWorkflowListStatuses[status]
  if (status !== undefined && nativeStatus === undefined) return { cursor: null, items: [] }
  if (cursor !== undefined && !isOpenWorkflowCursor(cursor)) throw workflowErrorDiagnostics.WORKFLOW_LIST_OPTIONS_INVALID({ option: "cursor", value: JSON.stringify(cursor) })
  const runtime = await getOpenWorkflowRuntime(config)
  const page = await runWorkflowProviderOperation("openworkflow", "list-runs", async () => await runtime.backend.listWorkflowRuns({
    ...(cursor === undefined ? {} : { after: cursor }),
    limit,
    ...(nativeStatus === undefined ? {} : { status: nativeStatus }),
    workflowName: name,
  }))
  const runs = page.data.map(run => toWorkflowRunSummary(serializeOpenWorkflowRun(run, name)))
  return {
    cursor: page.pagination.next ?? null,
    items: status === undefined ? runs : runs.filter(run => run.status === status),
  }
}

async function readOpenWorkflowStoredRun(
  runtime: OpenWorkflowRuntime,
  name: string,
  id: string,
  lookup: "key-or-id" | "provider-id",
): Promise<OpenWorkflowRun> {
  return await runWorkflowProviderOperation("openworkflow", "get", async () => {
    const workflowRunId = lookup === "provider-id" ? id : await runtime.findRunId(name, id) ?? id
    const stored = await runtime.backend.getWorkflowRun({ workflowRunId })
    return stored && stored.workflowName === name ? stored : null
  })
}

async function cancelStoredOpenWorkflowRun(
  runtime: OpenWorkflowRuntime,
  name: string,
  id: string,
  lookup: "key-or-id" | "provider-id",
): Promise<OpenWorkflowRun> {
  const stored = await readOpenWorkflowStoredRun(runtime, name, id, lookup)
  if (!stored || terminalOpenWorkflowStatuses.has(normalizeOpenWorkflowRunStatus(stored))) return stored
  const workflowRunId = stored.id
  try {
    await runWorkflowProviderOperation("openworkflow", "cancel", async () => await runtime.client.cancelWorkflowRun(workflowRunId))
  }
  catch (error) {
    const latest = await readOpenWorkflowStoredRun(runtime, name, workflowRunId, "provider-id").catch(() => undefined)
    if (latest && terminalOpenWorkflowStatuses.has(normalizeOpenWorkflowRunStatus(latest))) return latest
    throw error
  }
  return await readOpenWorkflowStoredRun(runtime, name, workflowRunId, "provider-id")
}

// doctor-disable-next-line typescript/evidence/no-caller-chosen-result-type -- Workflow handles intentionally retain their definition's payload and result types across provider reads.
export async function cancelOpenWorkflowRun<TPayload = unknown, TResult = unknown>(
  config: ResolvedWorkflowOptions,
  name: string,
  id: string,
  lookup: "key-or-id" | "provider-id" = "key-or-id",
): Promise<WorkflowRun<TPayload, TResult>> {
  const runtime = await getOpenWorkflowRuntime(config)
  const stored = await cancelStoredOpenWorkflowRun(runtime, name, id, lookup)
  if (!stored) return { driver: "openworkflow", id, name, status: "unknown" }
  return serializeOpenWorkflowRun<TResult>(stored, name)
}

/**
 * Sends `event` to the run. OpenWorkflow drops a signal that no step waits for, so an event with no wait goes into the
 * event inbox of the run, and the next `step.waitForEvent()` takes it. A run that ended returns `WORKFLOW_EVENT_NOT_WAITING`.
 */
export async function sendOpenWorkflowEvent(config: ResolvedWorkflowOptions, name: string, id: string, event: WorkflowEvent): Promise<void> {
  const runtime = await getOpenWorkflowRuntime(config)
  const accepted = await runWorkflowProviderOperation("openworkflow", "send-event", async () => {
    const run = await runtime.backend.getWorkflowRun({ workflowRunId: await runtime.findRunId(name, id) ?? id })
    if (!run || run.workflowName !== name) throw workflowErrorDiagnostics.WORKFLOW_RUN_NOT_FOUND({ run: id })
    if (terminalOpenWorkflowStatuses.has(normalizeOpenWorkflowStatus(run.status))) return false
    const data = toOpenWorkflowEventData(event)
    const send = async () => {
      const { workflowRunIds } = await runtime.client.sendSignal({ data, signal: openWorkflowEventSignal(run.id, event.type) })
      return workflowRunIds.includes(run.id)
    }
    if (await send()) return true
    const inbox = runtime.events()
    const stored = await inbox.put(run.id, event.type, JSON.stringify(data))
    if (await send()) await inbox.discard(run.id, stored)
    return true
  })
  if (!accepted) throw workflowErrorDiagnostics.WORKFLOW_EVENT_NOT_WAITING({ run: id })
  wakeOpenWorkflowWorkers(runtime)
}

/**
 * Runs the Workflow again with the stored payload. OpenWorkflow cannot reset a run, so this cancels the run when it
 * is live and starts a new one. The old run gives its key to a retired key, and the new run takes the ID that the
 * caller used. So `get()`, `sendEvent()` and `cancel()` with that ID reach the new run, and the old run stays as it ended.
 */
export async function restartOpenWorkflowRun(config: ResolvedWorkflowOptions, name: string, id: string): Promise<WorkflowRun> {
  const runtime = await getOpenWorkflowRuntime(config)
  const stored = await cancelStoredOpenWorkflowRun(runtime, name, id, "key-or-id")
  if (!stored) throw workflowErrorDiagnostics.WORKFLOW_RUN_NOT_FOUND({ run: id })
  const current = serializeOpenWorkflowRun(stored, name)
  const definition = await loadWorkflowDefinition(name)
  if (!definition) throw createWorkflowError({ code: "WORKFLOW_DEFINITION_NOT_FOUND", details: { name } })
  const oldRunId = stored.id
  const input = await runWorkflowProviderOperation("openworkflow", "restart", async () => {
    const retiredKey = `${current.id}~restarted:${oldRunId}`
    try {
      await runtime.retireRunKey(name, oldRunId, retiredKey)
    }
    catch (error) {
      const latest = await runtime.backend.getWorkflowRun({ workflowRunId: oldRunId })
      if (latest?.idempotencyKey !== retiredKey) throw error
    }
    return stored.input
  })
  return await runOpenWorkflow(config, name, input, definition, { id: current.id }, undefined, undefined, true)
}

export async function resetOpenWorkflowRuntime(): Promise<void> {
  openWorkflowImporter = defaultImporter
  databaseUrlResolver = undefined
  await detachOpenWorkflowRuntimes()()
}

/**
 * Starts a new runtime cache, so the next acquisition opens a fresh backend. Returns a function that closes the
 * backends of the old cache. Call it after the work that still uses them, such as a stopping worker, finishes.
 */
export function detachOpenWorkflowRuntimes(): () => Promise<void> {
  const closing = runtimes
  runtimes = new Map()
  return () => closeOpenWorkflowRuntimes(closing)
}

async function closeOpenWorkflowRuntimes(closing: Map<string, Promise<OpenWorkflowRuntime>>): Promise<void> {
  const settled = await Promise.allSettled(closing.values())
  const fulfilled = settled.flatMap(entry => entry.status === "fulfilled"
    ? [entry.value]
    : [])
  const stopped = await Promise.allSettled(fulfilled.map(runtime => Promise.resolve().then(() => runtime.backend.stop())))
  const failures = stopped.flatMap(entry => entry.status === "rejected"
    ? [createWorkflowError({
        cause: entry.reason,
        code: "OPENWORKFLOW_BACKEND_CLOSE_FAILED",
        details: { driver: "openworkflow" },
      })]
    : [])
  if (failures.length === 1) throw failures[0]
  if (failures.length > 1) {
    throw new AggregateError(failures, "OpenWorkflow backend cleanup failed for multiple runtimes.")
  }
}

export function setOpenWorkflowImporter(importer: OpenWorkflowImporter): void {
  openWorkflowImporter = importer
}
