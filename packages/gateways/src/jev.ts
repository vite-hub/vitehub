import { gatewayDiagnostics } from "./diagnostics.ts"

import type { AskAnswers, AskChoiceCriteria, AskChoiceQuestion, AskEntry, AskQuestion, AskQuestions } from "./ask.ts"
import type { AiGatewayAskError, AiGatewayAskResult, AiGatewayUsage } from "./types.ts"
import { mapWithLimit } from "@vite-hub/internal/concurrency"
import { isObject } from "@vite-hub/internal/object"

type Advocaat = typeof import("advocaat")
type JevQuestion = import("advocaat").Question
type JevQuestions = import("advocaat").Questions
type AdvocaatQuestion = JevQuestion | import("advocaat").IfQuestion | import("advocaat").SwitchQuestion
type AdvocaatEntry = Parameters<Advocaat["ask"]>[0]

/** One trace event of a Jev request. ViteHub Agents record these in the Invocation trace. */
export interface AiGatewayTraceEvent {
  attributes: Record<string, unknown>
  name: string
  type: "error" | "run"
}

export interface JevRequestContext {
  abortSignal?: AbortSignal
  /** Receives one `agent.tool.*` event per question and one `agent.usage.recorded` event per Jev request. */
  observe?: (event: AiGatewayTraceEvent) => Promise<void>
  /** Receives the usage of each Jev request: its model, provider, and token counts. */
  recordUsage?: (usage: AiGatewayUsage) => void
  /** Resolves the route of the gateway for this request. */
  route: () => Promise<JevRoute>
}

const textEncoder = new TextEncoder()
const jevBatchConcurrency = 5
const jevObserveConcurrency = 16
let advocaatPromise: Promise<Advocaat> | undefined

function loadAdvocaat(): Promise<Advocaat> {
  if (!advocaatPromise) {
    advocaatPromise = import("advocaat").catch((error) => {
      advocaatPromise = undefined
      throw gatewayDiagnostics.GATEWAYS_R0006({
        message: "[vitehub] TypeSafe Jev requests require the advocaat package. Install it with: pnpm add advocaat",
        cause: error,
      })
    })
  }
  return advocaatPromise
}

/**
 * One resolved Jev route. `protocol` selects the advocaat client: the TypeSafe API (also behind a Cloudflare AI Gateway
 * custom provider) or Vercel AI Gateway.
 */
export interface JevRoute {
  apiKey?: string
  baseURL?: string
  fetch?: typeof globalThis.fetch
  headers?: Record<string, string>
  /** The variables that hold the credentials, for the fix of a rejected key. Undefined when the caller passed them. */
  keyEnv?: string
  /** The explicit option to rotate when the caller passed the key. */
  keyOption?: string
  /** Shown in diagnostics, such as "Cloudflare AI Gateway". */
  label: string
  model?: string
  /** The gateway name in usage records and traces, such as `cloudflare`. */
  name: string
  protocol: "typesafe" | "vercel"
}

/** The custom provider URL of a Cloudflare AI Gateway. The TypeSafe client appends `/v1/systemone`. */
export function cloudflareJevBaseURL(gateway: { accountId: string, gatewayId: string, slug?: string }): string {
  const segment = (value: string) => encodeURIComponent(value.trim())
  return `https://gateway.ai.cloudflare.com/v1/${segment(gateway.accountId)}/${segment(gateway.gatewayId)}/custom-${segment(gateway.slug?.trim() || "typesafe")}`
}

function toEntry(value: unknown): AdvocaatEntry {
  if (typeof value === "string") return value
  if (value === null || value === undefined || typeof value === "function" || typeof value === "symbol") return null
  if (typeof value === "boolean") return value ? "true" : "false"
  if (typeof value === "number") return Number.isFinite(value) ? String(value) : null
  const serialized = JSON.stringify(value)
  const parsed: AskEntry = serialized === undefined ? null : JSON.parse(serialized)
  return typeof parsed === "number" || typeof parsed === "boolean" ? String(parsed) : parsed
}

function invalidQuestion(name: string) {
  return gatewayDiagnostics.GATEWAYS_R0007({ message: `[vitehub] Jev question "${name}" must be built with ask.choice(), ask.score(), ask.chance(), ask.if(), or ask.switch().` })
}

function validateQuestionCriteria(name: string, question: AskQuestion): void {
  if (question.type === "if" && (!Number.isFinite(question.threshold) || question.threshold < 0 || question.threshold > 1)) {
    throw gatewayDiagnostics.GATEWAYS_R0007({ message: `[vitehub] Jev question "${name}" threshold must be a finite number between 0 and 1.` })
  }
  if (question.type === "choice" || question.type === "switch") {
    const count = isObject(question.criteria) && !Array.isArray(question.criteria)
      ? Object.keys(question.criteria).length
      : 0
    if (count < 2 || count > 255) {
      throw gatewayDiagnostics.GATEWAYS_R0007({ message: `[vitehub] Jev question "${name}" ${question.type} criteria must have between 2 and 255 choices.` })
    }
  }
  else if (question.type === "score") {
    const count = Array.isArray(question.criteria) ? question.criteria.length : 0
    if (count < 2 || count > 10) {
      throw gatewayDiagnostics.GATEWAYS_R0007({ message: `[vitehub] Jev question "${name}" score criteria must have between 2 and 10 levels.` })
    }
  }
}

export function hasValidChoiceAnswer<T extends AskChoiceCriteria>(question: AskChoiceQuestion<T>, answer: unknown): answer is Record<string, unknown> {
  if (!isObject(answer) || answer.type !== "choice" || typeof answer.choice !== "string" || !isObject(answer.probabilities)) return false
  if (typeof answer.confidence !== "number" || !Number.isFinite(answer.confidence) || answer.confidence < 0 || answer.confidence > 1) return false
  if (!isObject(question.criteria) || !Object.hasOwn(question.criteria, answer.choice)) return false
  const probabilities = answer.probabilities
  const labels = Object.keys(question.criteria)
  const probabilityLabels = Object.keys(probabilities)
  if (labels.length !== probabilityLabels.length || probabilityLabels.some(label => !Object.hasOwn(question.criteria, label))) return false
  const total = labels.reduce((sum, label) => {
    const probability = probabilities[label]
    return sum + (typeof probability === "number" && Number.isFinite(probability) && probability >= 0 && probability <= 1 ? probability : Number.NaN)
  }, 0)
  return Number.isFinite(total) && Math.abs(total - 1) <= 1e-6
}

interface JevResponse {
  answers: Record<string, unknown>
  model?: string
  usage?: { inputTokens?: number, outputTokens?: number }
}

function finiteNumber(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) ? value : undefined
}

function toJevQuestion(question: AdvocaatQuestion): JevQuestion {
  if (question.type === "if") return { instructions: question.instructions, type: "noul" }
  if (question.type === "switch") return { criteria: question.criteria, instructions: question.instructions, type: "choice" }
  return question
}

async function requestJev(
  advocaat: Advocaat,
  state: AdvocaatEntry,
  batch: Record<string, AdvocaatQuestion>,
  wire: JevQuestions,
  options: JevRoute & { signal?: AbortSignal },
): Promise<JevResponse> {
  const { apiKey, baseURL, fetch, headers, protocol, signal } = options
  const client = { ...(apiKey ? { apiKey } : {}), ...(baseURL ? { baseURL } : {}), ...(fetch ? { fetch } : {}), ...(options.model ? { model: options.model } : {}), provider: protocol }
  const result = await advocaat.typesafe(client).systemOne({ questions: wire, state }, { ...(headers ? { headers } : {}), signal })
  const answers: Record<string, unknown> = Object.create(null)
  for (const [name, answer] of Object.entries(result.answers)) {
    const question = batch[name]
    if (answer.type === "noul") answers[name] = question?.type === "if" ? answer.noul > question.threshold : { chance: answer.noul, type: "chance" }
    else if (answer.type === "score") answers[name] = question?.type === "score" ? { ...answer, ratio: answer.score / (question.criteria.length - 1) } : answer
    else answers[name] = question?.type === "switch" ? answer.choice : answer
  }
  return { answers, ...jevResponseMetadata(result) }
}

function jevResponseMetadata(body: { model?: unknown, usage?: unknown }): Omit<JevResponse, "answers"> {
  const { model, usage } = body
  return {
    ...(typeof model === "string" && model ? { model } : {}),
    ...(isObject(usage)
      ? { usage: { inputTokens: finiteNumber(usage.input_tokens), outputTokens: finiteNumber(usage.output_tokens) } }
      : {}),
  }
}

const retryableJevStatuses = new Set([408, 429, 500, 502, 503, 504])
const jevAttempts = 3

function errorStatus(error: unknown): number | undefined {
  return isObject(error) && Number.isInteger(error.status) ? Number(error.status) : undefined
}

function errorRequestId(error: unknown): string | undefined {
  return isObject(error) && typeof error.requestId === "string" && error.requestId ? error.requestId : undefined
}

function waitForRetry(attempt: number, signal?: AbortSignal): Promise<void> {
  const delay = 250 * 2 ** attempt * (0.75 + Math.random() / 2)
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", abort)
      resolve()
    }, delay)
    function abort() {
      clearTimeout(timer)
      reject(signal?.reason)
    }
    signal?.addEventListener("abort", abort, { once: true })
  })
}

async function requestJevWithRetry(
  advocaat: Advocaat,
  state: AdvocaatEntry,
  batch: Record<string, AdvocaatQuestion>,
  wire: JevQuestions,
  options: JevRoute & { signal?: AbortSignal },
): Promise<[error: Extract<AiGatewayAskError, { status: number }>, response: undefined] | [error: undefined, response: JevResponse]> {
  const provider = options.label
  for (let attempt = 0; ; attempt++) {
    try {
      return [undefined, await requestJev(advocaat, state, batch, wire, options)]
    }
    catch (error) {
      if (options.signal?.aborted) throw error
      const status = errorStatus(error)
      const details = { cause: error, providerStatus: status, requestId: errorRequestId(error) }
      if (status === 401 || status === 403) {
        return [Object.assign(gatewayDiagnostics.GATEWAYS_R0008({ provider, status, env: options.keyEnv, option: options.keyOption, cause: error }), { ...details, providerStatus: status, status: 503 } as const), undefined]
      }
      const transient = status === undefined
        ? error instanceof TypeError && isObject(error) && "cause" in error
        : retryableJevStatuses.has(status)
      if (!transient) throw error
      if (attempt + 1 >= jevAttempts) {
        return [Object.assign(gatewayDiagnostics.GATEWAYS_R0009({ provider, status, attempts: jevAttempts, cause: error }), { ...details, status: 502 as const }), undefined]
      }
      await waitForRetry(attempt, options.signal)
    }
  }
}

function jevUsageRecord(provider: string, response: JevResponse): AiGatewayUsage | undefined {
  const inputTokens = response.usage?.inputTokens
  const outputTokens = response.usage?.outputTokens
  if (inputTokens === undefined && outputTokens === undefined) return undefined
  return {
    ...(response.model ? { model: response.model } : {}),
    provider,
    usage: {
      ...(inputTokens !== undefined ? { inputTokens } : {}),
      ...(outputTokens !== undefined ? { outputTokens } : {}),
      ...(inputTokens !== undefined && outputTokens !== undefined ? { totalTokens: inputTokens + outputTokens } : {}),
    },
  }
}

function jevAnswerValue(answer: unknown): unknown {
  if (!isObject(answer)) return answer
  if (answer.type === "choice") return answer.choice
  if (answer.type === "score") return answer.score
  if (answer.type === "chance") return answer.chance
  return undefined
}

function isErrorValue(value: unknown): value is Error {
  const nativeIsError: unknown = Reflect.get(Error, "isError")
  if (typeof nativeIsError === "function") return Boolean(nativeIsError(value))
  return isObject(value) && typeof value.name === "string" && typeof value.message === "string"
}

async function observeJevBatch(
  observe: JevRequestContext["observe"],
  options: { model?: string, provider: string },
  questions: AskQuestions,
  batch: Record<string, AdvocaatQuestion>,
  position: { count: number, index: number },
) {
  const names = Object.keys(batch)
  const startedAt = Date.now()
  const settled = new Set<string>()
  const emit = async (event: AiGatewayTraceEvent) => {
    try {
      await observe?.(event)
    }
    catch (error) {
      console.warn(gatewayDiagnostics.GATEWAYS_TRACE_OBSERVER_FAILED({ event: event.name, cause: error }))
    }
  }
  const batchAttributes = {
    "ask.batch.count": position.count,
    "ask.batch.index": position.index,
    "ask.batch.size": names.length,
    "gen_ai.operation.name": "ask",
    "gen_ai.provider.name": options.provider,
  }
  const questionAttributes = (name: string) => ({
    ...batchAttributes,
    ...(options.model ? { "ask.model": options.model } : {}),
    "ask.key": name,
    "ask.type": questions[name]?.type,
    "step.id": `ask:${name}`,
    "tool.id": `ask:${name}`,
    "tool.name": "ask",
    "vitehub.activity.kind": "tool",
  })
  if (observe) {
    await mapWithLimit(names, jevObserveConcurrency, name => emit({
      attributes: { ...questionAttributes(name), "tool.hasInput": true, "tool.input": Object.hasOwn(batch, name) ? batch[name] : undefined },
      name: "agent.tool.start",
      type: "run",
    }))
  }
  return {
    async answered(name: string, answer: unknown, model: string | undefined) {
      settled.add(name)
      if (!observe) return
      const value = jevAnswerValue(answer)
      const confidence = isObject(answer) ? finiteNumber(answer.confidence) : undefined
      const probabilities = isObject(answer) && isObject(answer.probabilities) ? { ...answer.probabilities } : undefined
      await emit({
        attributes: {
          ...questionAttributes(name),
          ...(model ? { "ask.model": model } : {}),
          ...(value !== undefined ? { "ask.answer": value } : {}),
          ...(confidence !== undefined ? { "ask.confidence": confidence } : {}),
          ...(probabilities ? { "ask.probabilities": probabilities } : {}),
          "tool.durationMs": Date.now() - startedAt,
          "tool.hasOutput": true,
          "tool.output": answer,
        },
        name: "agent.tool.finish",
        type: "run",
      })
    },
    async failed(error: unknown) {
      if (!observe) return
      const message = error instanceof Error ? error.message : String(error)
      const status = isObject(error) && Number.isInteger(error.providerStatus) ? error.providerStatus : errorStatus(error)
      const requestId = errorRequestId(error)
      const unsettled: string[] = []
      for (const name of names) {
        if (settled.has(name)) continue
        settled.add(name)
        unsettled.push(name)
      }
      await mapWithLimit(unsettled, jevObserveConcurrency, name => emit({
        attributes: {
          ...questionAttributes(name),
          "error.message": message,
          ...(isErrorValue(error) ? { "error.name": error.name } : {}),
          ...(status !== undefined ? { "error.status": status } : {}),
          ...(requestId ? { "error.requestId": requestId } : {}),
          "tool.durationMs": Date.now() - startedAt,
          "tool.error": message,
        },
        name: "agent.tool.error",
        type: "error",
      }))
    },
    async usage(response: JevResponse) {
      if (!observe || !response.usage) return
      const { inputTokens, outputTokens } = response.usage
      await emit({
        attributes: {
          ...batchAttributes,
          "ask.durationMs": Date.now() - startedAt,
          "usage.hasCost": false,
          "usage.hasRaw": false,
          ...(inputTokens !== undefined ? { "usage.inputTokens": inputTokens } : {}),
          ...(response.model ? { "usage.model": response.model } : {}),
          ...(outputTokens !== undefined ? { "usage.outputTokens": outputTokens } : {}),
          "usage.provider": options.provider,
          ...(inputTokens !== undefined && outputTokens !== undefined ? { "usage.totalTokens": inputTokens + outputTokens } : {}),
        },
        name: "agent.usage.recorded",
        type: "run",
      })
    },
  }
}

function toAdvocaatQuestion(name: string, question: AskQuestion): AdvocaatQuestion {
  validateQuestionCriteria(name, question)
  const instructions = toEntry(question.instructions)
  switch (question.type) {
    case "chance":
      return { criteria: question.criteria ? Object.fromEntries(Object.entries(question.criteria).map(([key, value]) => [key, toEntry(value)])) : undefined, instructions, type: "noul" }
    case "choice":
    case "switch":
      return { type: question.type, instructions, criteria: Object.fromEntries(Object.entries(question.criteria).map(([key, value]) => [key, toEntry(value)])) }
    case "score": {
      const [first, second, ...rest] = question.criteria
      return { type: question.type, instructions, criteria: [toEntry(first), toEntry(second), ...rest.map(toEntry)] }
    }
    case "if":
      return { instructions: question.instructions, threshold: question.threshold, type: "if" }
  }
  throw invalidQuestion(name)
}

function jevInputSize(value: unknown): number {
  return textEncoder.encode(JSON.stringify(value)).byteLength
}

interface PreparedQuestion {
  readonly advocaat: AdvocaatQuestion
  readonly name: string
  readonly original: AskQuestion
  readonly size: number
  readonly wire: JevQuestion
}

interface JevBatch {
  batch: Record<string, AdvocaatQuestion>
  items: PreparedQuestion[]
  wire: JevQuestions
}

interface CachedQuestionSnapshot {
  readonly criteriaEntries?: readonly (readonly [string, unknown])[]
  readonly criteriaIsArray?: boolean
  readonly criteriaRef?: unknown
  readonly instructions: unknown
  readonly name: string
  readonly question: AskQuestion
  readonly threshold?: number
  readonly type: AskQuestion["type"]
}

interface CachedPreparedQuestions {
  readonly frozen: boolean
  readonly prepared: readonly PreparedQuestion[]
  readonly snapshots: readonly CachedQuestionSnapshot[]
}

const preparedQuestionsCache = new WeakMap<AskQuestions, CachedPreparedQuestions>()

function hasOnlyDataProperties(value: object): boolean {
  const prototype = Object.getPrototypeOf(value)
  if (prototype !== null && prototype !== Object.prototype && prototype !== Array.prototype) return false
  return Object.values(Object.getOwnPropertyDescriptors(value)).every(descriptor => "value" in descriptor)
}

function isImmutableValue(value: unknown, depth = 0): boolean {
  if (typeof value !== "object" || value === null) return true
  if (depth > 8 || !Object.isFrozen(value) || !hasOnlyDataProperties(value)) return false
  if (Array.isArray(value)) return value.every(item => isImmutableValue(item, depth + 1))
  for (const key in value) {
    if (Object.hasOwn(value, key) && !isImmutableValue(Reflect.get(value, key), depth + 1)) return false
  }
  return true
}

function freezeDeep<T>(value: T): T {
  if (typeof value !== "object" || value === null || Object.isFrozen(value)) return value
  Object.freeze(value)
  if (Array.isArray(value)) {
    for (let index = 0; index < value.length; index++) freezeDeep(value[index])
  }
  else {
    for (const key in value) {
      if (Object.hasOwn(value, key)) freezeDeep(Reflect.get(value, key))
    }
  }
  return value
}

function snapshotQuestion(name: string, question: AskQuestion): { cacheable: boolean, frozen: boolean, snapshot: CachedQuestionSnapshot } {
  const instructionsImmutable = isImmutableValue(question.instructions)
  if (!instructionsImmutable) {
    return {
      cacheable: false,
      frozen: false,
      snapshot: { instructions: question.instructions, name, question, type: question.type },
    }
  }
  if (question.type === "if") {
    return {
      cacheable: true,
      frozen: Object.isFrozen(question),
      snapshot: { instructions: question.instructions, name, question, threshold: question.threshold, type: "if" },
    }
  }
  const criteria = question.criteria
  if (criteria === undefined || criteria === null) {
    return {
      cacheable: true,
      frozen: Object.isFrozen(question),
      snapshot: { criteriaRef: criteria, instructions: question.instructions, name, question, type: question.type },
    }
  }
  const criteriaIsArray = Array.isArray(criteria)
  const criteriaEntries: [string, unknown][] = []
  if (criteriaIsArray) {
    for (let index = 0; index < criteria.length; index++) {
      const value = criteria[index]
      if (!isImmutableValue(value)) {
        return {
          cacheable: false,
          frozen: false,
          snapshot: { instructions: question.instructions, name, question, type: question.type },
        }
      }
      criteriaEntries.push([String(index), value])
    }
  }
  else {
    for (const [key, value] of Object.entries(criteria)) {
      if (!isImmutableValue(value)) {
        return {
          cacheable: false,
          frozen: false,
          snapshot: { instructions: question.instructions, name, question, type: question.type },
        }
      }
      criteriaEntries.push([key, value])
    }
  }
  return {
    cacheable: true,
    frozen: Object.isFrozen(question) && Object.isFrozen(criteria),
    snapshot: {
      criteriaEntries,
      criteriaIsArray,
      criteriaRef: criteria,
      instructions: question.instructions,
      name,
      question,
      type: question.type,
    },
  }
}

function matchesPreparedCache(questions: AskQuestions, cached: CachedPreparedQuestions): boolean {
  if (cached.frozen) return true
  const { snapshots } = cached
  const names = Object.keys(questions)
  if (names.length !== snapshots.length) return false
  for (let index = 0; index < snapshots.length; index++) {
    const snap = snapshots[index]!
    if (names[index] !== snap.name) return false
    const question = questions[snap.name]
    if (question !== snap.question) return false
    if (question.type !== snap.type || !Object.is(question.instructions, snap.instructions)) return false
    if (question.type === "if") {
      if (!Object.is(question.threshold, snap.threshold)) return false
      continue
    }
    const criteria = question.criteria
    if (criteria !== snap.criteriaRef) return false
    const entries = snap.criteriaEntries
    if (!entries) continue
    if (snap.criteriaIsArray) {
      if (!Array.isArray(criteria) || criteria.length !== entries.length) return false
      for (let entryIndex = 0; entryIndex < entries.length; entryIndex++) {
        if (!Object.is(criteria[entryIndex], entries[entryIndex]![1])) return false
      }
    }
    else {
      if (!isObject(criteria) || Array.isArray(criteria)) return false
      const keys = Object.keys(criteria)
      if (keys.length !== entries.length) return false
      for (let entryIndex = 0; entryIndex < entries.length; entryIndex++) {
        const [key, value] = entries[entryIndex]!
        if (keys[entryIndex] !== key || !Object.is(Reflect.get(criteria, key), value)) return false
      }
    }
  }
  return true
}

export function prepareJevQuestions(questions: AskQuestions): readonly PreparedQuestion[] {
  const cached = preparedQuestionsCache.get(questions)
  if (cached && matchesPreparedCache(questions, cached)) return cached.prepared
  const prepared: PreparedQuestion[] = []
  const snapshots: CachedQuestionSnapshot[] = []
  let cacheable = hasOnlyDataProperties(questions)
  let frozen = Object.isFrozen(questions)
  for (const [name, question] of Object.entries(questions)) {
    if (!isObject(question)) throw invalidQuestion(name)
    const advocaat = freezeDeep(toAdvocaatQuestion(name, question))
    const wire = freezeDeep(toJevQuestion(advocaat))
    prepared.push(Object.freeze({
      advocaat,
      name,
      original: question,
      size: jevInputSize({ [name]: advocaat }) + 128,
      wire,
    }))
    if (cacheable) {
      const inspected = snapshotQuestion(name, question)
      cacheable = inspected.cacheable && hasOnlyDataProperties(question)
        && (question.type === "if" || !question.criteria || hasOnlyDataProperties(question.criteria))
      frozen &&= inspected.frozen
      if (cacheable) snapshots.push(inspected.snapshot)
    }
  }
  const frozenPrepared = Object.freeze(prepared)
  if (cacheable) {
    preparedQuestionsCache.set(questions, { frozen, prepared: frozenPrepared, snapshots })
  }
  else {
    preparedQuestionsCache.delete(questions)
  }
  return frozenPrepared
}

function jevQuestionBatches(state: AdvocaatEntry, prepared: readonly PreparedQuestion[]): JevBatch[] {
  const sharedSize = jevInputSize(state) + 2048
  const maxRequestSize = 60_000
  const maxQuestionSize = 30_000
  if (sharedSize >= maxQuestionSize) throw gatewayDiagnostics.GATEWAYS_JEV_INPUT_TOO_LARGE({})
  const batches: JevBatch[] = []
  let batch: Record<string, AdvocaatQuestion> = Object.create(null)
  let wire: JevQuestions = Object.create(null)
  let items: PreparedQuestion[] = []
  let size = sharedSize
  for (let index = 0; index < prepared.length; index++) {
    const item = prepared[index]!
    if (sharedSize + item.size > maxQuestionSize) throw gatewayDiagnostics.GATEWAYS_JEV_INPUT_TOO_LARGE({ question: item.name })
    if (size + item.size > maxRequestSize && items.length) {
      batches.push({ batch, items, wire })
      batch = Object.create(null)
      wire = Object.create(null)
      items = []
      size = sharedSize
    }
    batch[item.name] = item.advocaat
    wire[item.name] = item.wire
    items.push(item)
    size += item.size
  }
  if (items.length) batches.push({ batch, items, wire })
  return batches
}

type JevBatchOutcome =
  | { answers: [string, unknown][], ok: true }
  | { error: Extract<AiGatewayAskError, { status: number }>, ok: false }

/** Runs independent keyed questions in bounded Jev requests; empty questions require no credentials or API call. */
export async function askJev<const Q extends AskQuestions>(context: JevRequestContext, state: unknown, questions: Q): Promise<AiGatewayAskResult<Q>> {
  if (!isObject(questions) || Array.isArray(questions)) {
    throw gatewayDiagnostics.GATEWAYS_R0007({ message: "[vitehub] Jev questions must be an object of questions built with ask." })
  }
  const prepared = prepareJevQuestions(questions)
  if (!prepared.length) {
    // SAFETY: An empty validated question map has no answers and matches AskAnswers<Q>.
    return [undefined, {} as AskAnswers<Q>]
  }
  const entry = toEntry(state)
  const batches = jevQuestionBatches(entry, prepared)
  const options = await context.route()
  const advocaat = await loadAdvocaat()
  const batchUsages: (AiGatewayUsage | undefined)[] = Array.from({ length: batches.length })

  const runBatch = async (batchIndex: number, signal: AbortSignal | undefined, immediateUsage: boolean): Promise<JevBatchOutcome> => {
    signal?.throwIfAborted()
    const current = batches[batchIndex]!
    const observed = await observeJevBatch(
      context.observe,
      { ...(options.model ? { model: options.model } : {}), provider: options.name },
      questions,
      current.batch,
      { count: batches.length, index: batchIndex },
    )
    try {
      signal?.throwIfAborted()
      const [error, response] = await requestJevWithRetry(advocaat, entry, current.batch, current.wire, { ...options, signal })
      if (error) {
        await observed.failed(error)
        return { error, ok: false }
      }
      await observed.usage(response)
      const usage = jevUsageRecord(options.name, response)
      if (usage) {
        if (immediateUsage) context.recordUsage?.(usage)
        else batchUsages[batchIndex] = usage
      }
      signal?.throwIfAborted()
      const answers: [string, unknown][] = []
      try {
        for (let index = 0; index < current.items.length; index++) {
          const { name, original: question } = current.items[index]!
          if (!Object.hasOwn(response.answers, name)) throw gatewayDiagnostics.GATEWAYS_JEV_RESPONSE_INVALID({ name, problem: "missing" })
          const answer = response.answers[name]
          if (question.type === "choice" && !hasValidChoiceAnswer(question, answer)) {
            throw gatewayDiagnostics.GATEWAYS_JEV_RESPONSE_INVALID({ name, problem: "choice" })
          }
          const scoreAnswer: Record<string, unknown> | undefined = isObject(answer) && answer.type === "score" ? answer : undefined
          const resolved = question.type === "score" && scoreAnswer
            ? { ...scoreAnswer, legend: Object.fromEntries(question.criteria.map((level, levelIndex) => [String(levelIndex), level])) }
            : answer
          answers.push([name, resolved])
        }
      }
      finally {
        if (context.observe) {
          await mapWithLimit(answers, jevObserveConcurrency, ([name, resolved]) => observed.answered(name, resolved, response.model))
        }
      }
      return { answers, ok: true }
    }
    catch (error) {
      await observed.failed(error)
      throw error
    }
  }

  if (batches.length === 1) {
    const outcome = await runBatch(0, context.abortSignal, true)
    if (!outcome.ok) return [outcome.error, undefined]
    // SAFETY: Each requested key has an SDK answer; choice distributions are validated and score legends restore public criteria.
    return [undefined, Object.fromEntries(outcome.answers) as AskAnswers<Q>]
  }

  context.abortSignal?.throwIfAborted()
  const controller = new AbortController()
  const signal = context.abortSignal ? AbortSignal.any([context.abortSignal, controller.signal]) : controller.signal
  const results: (JevBatchOutcome | undefined)[] = Array.from({ length: batches.length })
  let nextIndex = 0
  let firstFailure:
    | { index: number, kind: "error", value: Extract<AiGatewayAskError, { status: number }> }
    | { index: number, kind: "throw", value: unknown }
    | undefined

  const recordFailure = (failure: NonNullable<typeof firstFailure>) => {
    if (!firstFailure || failure.index < firstFailure.index) firstFailure = failure
    nextIndex = batches.length
    if (!controller.signal.aborted) controller.abort()
  }

  const workerCount = Math.min(jevBatchConcurrency, batches.length)
  await Promise.all(Array.from({ length: workerCount }, async () => {
    while (nextIndex < batches.length && !signal.aborted) {
      const index = nextIndex++
      try {
        const outcome = await runBatch(index, signal, false)
        results[index] = outcome
        if (!outcome.ok) recordFailure({ index, kind: "error", value: outcome.error })
      }
      catch (error) {
        if (controller.signal.aborted && !context.abortSignal?.aborted && error === controller.signal.reason) return
        recordFailure({ index, kind: "throw", value: error })
      }
    }
  }))

  for (let index = 0; index < batchUsages.length; index++) {
    const usage = batchUsages[index]
    if (usage) context.recordUsage?.(usage)
  }
  context.abortSignal?.throwIfAborted()
  if (firstFailure) {
    if (firstFailure.kind === "throw") throw firstFailure.value
    return [firstFailure.value, undefined]
  }
  const entries: [string, unknown][] = []
  for (let index = 0; index < results.length; index++) {
    const outcome = results[index]
    if (outcome?.ok) entries.push(...outcome.answers)
  }
  // SAFETY: Every batch completed with validated SDK answers in original question order.
  return [undefined, Object.fromEntries(entries) as AskAnswers<Q>]
}
