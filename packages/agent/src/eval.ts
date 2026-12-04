import { isRuntimeRecord } from "./internal/runtime-type.ts"
import { statSync } from "node:fs"
import { basename, dirname, extname, join, resolve } from "node:path"
import { fileURLToPath, pathToFileURL } from "node:url"

import { evalite } from "evalite"

import {
  defineAgent,
  type AgentCapabilitiesInput,
  type AgentCapabilitiesList,
  type AgentFinishExtensions,
  type AgentInput,
  type AgentModelInput,
  type AgentRunInput,
  type AgentRuntimeContext,
  type AgentRuntimeConfig,
  type AgentSettings,
  type AgentToolStep,
  type CodexReasoningEffort,
  type MaybePromise,
  type WorkspaceAgentDefinition,
  type WorkspaceAgentOptions,
} from "./index.ts"
import {
  createAgentTestRunner,
  type AgentTestRunResult,
} from "./test.ts"
import {
  createMessage,
  getMessageText,
  type Message,
} from "./messages.ts"
import type { JSONSchema7 } from "json-schema"
import type { WorkspaceName } from "@vite-hub/workspace"
import type { TraceRunView } from "@vite-hub/runtime"
import { agentDiagnostics } from "./agent-diagnostics.ts"
import { getRunMessages } from "./capability-runtime.ts"
import { isProviderHarness } from "./internal/provider-profiles.ts"
import { materializeAgentModel } from "./internal/agent-model.ts"
import { loadAiSdk } from "./internal/ai-sdk-runtime.ts"

export interface AgentScore {
  metadata?: unknown
  passed?: boolean
  reason?: string
  score: number
}

export interface AgentObservation {
  extensions?: AgentFinishExtensions
  finishReason?: unknown
  /** The messages sent to the Agent, with the Chat History of a `test(t)` conversation. */
  messages: Message[]
  metadata?: unknown
  raw: unknown
  scenario: string
  text: string
  toolSteps: AgentToolStep[]
  trace?: TraceRunView
  usage?: unknown
  variant: string
  warnings?: unknown
}

export interface AgentScorer {
  description?: string
  name: string
  score: (observation: AgentObservation) => MaybePromise<AgentScore>
}

export interface AgentEvalScenario<CALL_OPTIONS = never> {
  input: AgentRunInput<CALL_OPTIONS>
  metadata?: unknown
  name: string
  scorers?: AgentScorer[]
}

export interface AgentEvalVariant {
  /**
   * Changes the Capabilities of the Agent for this variant. The function receives the Agent's Capabilities and
   * returns the list to use, for example without the `mcp` Capability or with a `skills()` Capability added.
   * When the Agent resolves its Capabilities per Invocation, the function receives the resolved list.
   */
  capabilities?: (base: AgentCapabilitiesList) => AgentCapabilitiesList
  instructions?: string | string[]
  model?: AgentModelInput
  name: string
  /**
   * The reasoning effort of the model. A model-backed Driver sends it as the AI SDK 7 `reasoning` call setting,
   * and a Codex Driver as `reasoningEffort`. Other provider Drivers do not support it.
   * Remove native reasoning settings that take precedence over `reasoning`.
   */
  reasoningEffort?: CodexReasoningEffort
}

export interface AgentEvalTestContext<CALL_OPTIONS = never> {
  readonly observation?: AgentObservation
  readonly reply: string
  calledTool: (name: string) => void
  capabilityExtension: {
    <T = unknown>(capabilityId: string): T | undefined
    <T = unknown>(capabilityId: string, key: string): T | undefined
  }
  completed: () => void
  doesNotCallTool: (name: string) => void
  hasCapabilityExtension: (capabilityId: string, key?: string) => void
  expect: (scorer: AgentScorer) => void
  send: (input: string | AgentRunInput<CALL_OPTIONS>) => Promise<AgentObservation>
  textContains: (expected: string | RegExp) => void
}

export type AgentEvalTest<CALL_OPTIONS = never> = (context: AgentEvalTestContext<CALL_OPTIONS>) => MaybePromise<void>

interface AgentEvalBaseDefinition<TRuntimeConfig extends AgentRuntimeConfig = AgentRuntimeConfig> {
  agent?: AgentEvalAgent<TRuntimeConfig> | (() => MaybePromise<AgentEvalAgent<TRuntimeConfig>>)
  name?: string
  runtimeConfig?: TRuntimeConfig | (() => MaybePromise<TRuntimeConfig>)
  scorers?: AgentScorer[]
  variants?: AgentEvalVariant[]
  workspace?: WorkspaceName
}

export type AgentEvalDefinition<
  TRuntimeConfig extends AgentRuntimeConfig = AgentRuntimeConfig,
  CALL_OPTIONS = never,
> = AgentEvalBaseDefinition<TRuntimeConfig> & (
  | {
    scenarios: Array<AgentEvalScenario<CALL_OPTIONS>>
    test?: never
  }
  | {
    scenarios?: never
    test: AgentEvalTest<CALL_OPTIONS>
  }
)

type AgentEvalAgent<TRuntimeConfig extends AgentRuntimeConfig> = AgentInput<AgentRuntimeContext<TRuntimeConfig>>

interface NormalizedEvalScenario<CALL_OPTIONS> extends AgentEvalScenario<CALL_OPTIONS> {
  kind: "scenario"
  scorers: AgentScorer[]
}

interface NormalizedEvalTest<CALL_OPTIONS> {
  kind: "test"
  metadata?: unknown
  name: string
  scorers: AgentScorer[]
  test: AgentEvalTest<CALL_OPTIONS>
}

type NormalizedEvalCase<CALL_OPTIONS> =
  | NormalizedEvalScenario<CALL_OPTIONS>
  | NormalizedEvalTest<CALL_OPTIONS>

interface AgentEvalInput<CALL_OPTIONS> {
  scenario: NormalizedEvalCase<CALL_OPTIONS>
  variant: AgentEvalVariant
}

interface AgentObservationWithScores extends AgentObservation {
  scores: AgentScore[]
}

const baselineVariant: AgentEvalVariant = { name: "baseline" }

function isWorkspaceAgentDefinition(value: unknown): value is WorkspaceAgentDefinition {
  return typeof value === "object"
    && value !== null
    && "__vitehubWorkspaceAgent" in value
    && (value as { __vitehubWorkspaceAgent?: unknown }).__vitehubWorkspaceAgent === true
}

function changesDriver(variant: AgentEvalVariant): boolean {
  return variant.instructions !== undefined || variant.model !== undefined || variant.reasoningEffort !== undefined
}

function isVariantOverride(variant: AgentEvalVariant): boolean {
  return changesDriver(variant) || variant.capabilities !== undefined
}

function providerVariantModel(model: AgentModelInput): string {
  if (typeof model !== "string" || !model.trim()) {
    throw agentDiagnostics.AGENT_R0402({ message: "[vitehub] Provider Agent Evaluation model variants require a string model id; gateway descriptors and LanguageModel instances are only supported by model-backed Drivers." })
  }
  return model
}

function applyVariantToExplicitDriver(
  driver: unknown,
  variant: AgentEvalVariant,
): Record<string, unknown> {
  if (!isRuntimeRecord(driver)) {
    throw agentDiagnostics.AGENT_R0403({ message: "[vitehub] Agent Evaluation variants with model, instructions, or reasoningEffort require a model-backed Agent Driver." })
  }
  const provider = isProviderHarness(driver.kind)
  if (!("model" in driver) && !provider) {
    throw agentDiagnostics.AGENT_R0404({ message: "[vitehub] Agent Evaluation variants with model, instructions, or reasoningEffort require a model-backed Agent Driver." })
  }
  if (variant.reasoningEffort !== undefined && provider && driver.kind !== "codex") {
    throw agentDiagnostics.AGENT_EVAL_VARIANT_REASONING_UNSUPPORTED({ driver: String(driver.kind), variant: variant.name })
  }
  if (variant.reasoningEffort !== undefined && !provider) {
    assertNoNativeReasoningSetting(driver.execution, variant.name)
  }
  return {
    ...driver,
    ...(variant.instructions !== undefined ? { instructions: variant.instructions } : {}),
    ...(variant.model !== undefined ? { model: provider ? providerVariantModel(variant.model) : variant.model } : {}),
    ...(variant.reasoningEffort !== undefined
      ? provider
        ? { reasoningEffort: variant.reasoningEffort }
        : { execution: withReasoningCallSetting(driver.execution, variant.reasoningEffort) }
      : {}),
  }
}

function assertNoNativeReasoningSetting(execution: unknown, variant: string): void {
  if (!isRuntimeRecord(execution) || !isRuntimeRecord(execution.callSettings)) return
  const { providerOptions } = execution.callSettings
  if (!isRuntimeRecord(providerOptions)) return
  for (const [provider, options] of Object.entries(providerOptions)) {
    if (!isRuntimeRecord(options)) continue
    const settings = provider === "anthropic" ? ["reasoningEffort", "effort", "thinking"] : ["reasoningEffort"]
    for (const key of settings) {
      if (options[key] != null) {
        throw agentDiagnostics.AGENT_EVAL_VARIANT_REASONING_CONFLICT({ setting: `providerOptions.${provider}.${key}`, variant })
      }
    }
  }
}

function withReasoningCallSetting(execution: unknown, reasoning: string): Record<string, unknown> {
  const current = isRuntimeRecord(execution) ? execution : {}
  const callSettings = isRuntimeRecord(current.callSettings) ? current.callSettings : {}
  return { ...current, callSettings: { ...callSettings, reasoning } }
}

function applyVariantCapabilities(
  base: AgentCapabilitiesInput | undefined,
  change: NonNullable<AgentEvalVariant["capabilities"]>,
): AgentCapabilitiesInput {
  if (typeof base === "function") return async context => change(await base(context))
  return change(base ?? [])
}

function applyVariantSettings(
  options: { capabilities?: unknown, driver?: unknown },
  variant: AgentEvalVariant,
): Record<string, unknown> {
  // SAFETY: defineAgent() validated these Capabilities, so they are a list or a resolver of the Agent.
  const capabilities = options.capabilities as AgentCapabilitiesInput | undefined
  return {
    ...options,
    ...(changesDriver(variant) ? { driver: applyVariantToExplicitDriver(options.driver, variant) } : {}),
    ...(variant.capabilities ? { capabilities: applyVariantCapabilities(capabilities, variant.capabilities) } : {}),
  }
}

function resolveEvalNameFromFile(caller: string): string {
  const base = basename(caller, extname(caller))
  if (base === "eval") return basename(dirname(caller))
  return base.endsWith(".eval") ? base.slice(0, -".eval".length) : base
}

function getCallerFile(): string | undefined {
  const stack = new Error().stack
  if (!stack) return
  const current = fileURLToPath(import.meta.url)
  const sourceMappedCurrent = sourceMappedEvalFile(current)
  for (const line of stack.split("\n")) {
    if (line.includes("getCallerFile") || line.includes("defineEval")) continue
    const stackPath = parseStackFramePath(line)
    if (!stackPath) continue
    const file = stackPath.startsWith("file://") ? fileURLToPath(stackPath) : stackPath
    if (file !== current && file !== sourceMappedCurrent) return file
  }
}

function parseStackFramePath(line: string): string | undefined {
  const match = line.match(/\(((?:file:\/\/)?.+?\.(?:c|m)?[jt]s)(?::\d+:\d+)?\)$/)
    || line.match(/^\s*at\s+(?:async\s+)?((?:file:\/\/)?.+?\.(?:c|m)?[jt]s)(?::\d+:\d+)?$/)
  return match?.[1]
}

export function sourceMappedEvalFile(current: string): string {
  return current.replace(/([/\\])dist[/\\]eval\.js$/, "$1src$1eval.ts")
}

async function resolveSiblingAgent<TRuntimeConfig extends AgentRuntimeConfig>(
  caller: string | undefined,
): Promise<AgentEvalAgent<TRuntimeConfig>> {
  if (!caller) {
    throw agentDiagnostics.AGENT_R0406({ message: "[vitehub] defineEval() could not infer the sibling Agent Definition. The sibling Agent Definition must be passed explicitly." })
  }

  const extension = extname(caller)
  const base = basename(caller, extension)
  const sibling = base === "eval"
    ? join(dirname(caller), `agent${extension}`)
    : caller.slice(0, -extension.length).replace(/\.eval$/, "") + extension
  const module = await import(pathToFileURL(sibling).href) as { default?: AgentEvalAgent<TRuntimeConfig> }
  if (!module.default) {
    throw agentDiagnostics.AGENT_R0407({ message: `[vitehub] defineEval() expected ${sibling} to default export an Agent Definition.` })
  }
  return withSiblingWorkspaceSourceRoot(module.default, sibling)
}

function inferWorkspaceSourceRoot(agentFile: string) {
  const directory = dirname(agentFile)
  const workspaceDirectory = resolve(directory, "workspace")
  try {
    return statSync(workspaceDirectory).isDirectory() ? workspaceDirectory : directory
  }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return directory
    throw error
  }
}

function withSiblingWorkspaceSourceRoot<TRuntimeConfig extends AgentRuntimeConfig>(
  agent: AgentEvalAgent<TRuntimeConfig>,
  agentFile: string,
): AgentEvalAgent<TRuntimeConfig> {
  if (!isWorkspaceAgentDefinition(agent)) return agent

  const options = agent.__vitehubWorkspaceAgentOptions as WorkspaceAgentOptions<TRuntimeConfig>
  if (typeof options.workspace !== "object" || !options.workspace) return agent
  if (Object.hasOwn(options.workspace, "name")
    && typeof (options.workspace as Record<string, unknown>).name === "string") return agent
  if (options.workspace.sourceRootDir) return agent

  // SAFETY: These validated Workspace Agent options retain their runtime, Channel, and Workspace contracts when only sourceRootDir changes.
  return defineAgent<TRuntimeConfig>({
    ...options,
    workspace: {
      ...options.workspace,
      sourceRootDir: inferWorkspaceSourceRoot(agentFile),
    },
  } as never) as AgentEvalAgent<TRuntimeConfig>
}

async function resolveEvalAgent<TRuntimeConfig extends AgentRuntimeConfig>(
  agent: AgentEvalDefinition<TRuntimeConfig>["agent"],
  caller: string | undefined,
): Promise<AgentEvalAgent<TRuntimeConfig>> {
  if (!agent) return await resolveSiblingAgent(caller)
  const resolved = typeof agent === "function" ? await agent() : agent
  return caller ? withSiblingWorkspaceSourceRoot(resolved, caller) : resolved
}

function applyVariant<TRuntimeConfig extends AgentRuntimeConfig>(
  agent: AgentEvalAgent<TRuntimeConfig>,
  variant: AgentEvalVariant,
): AgentEvalAgent<TRuntimeConfig> {
  if (!isVariantOverride(variant)) return agent
  if (isWorkspaceAgentDefinition(agent)) {
    const options = agent.__vitehubWorkspaceAgentOptions as WorkspaceAgentOptions<TRuntimeConfig>
    // SAFETY: These validated Workspace Agent options keep their workspace and runtime contracts; variant application changes only supported driver settings and Capabilities.
    return defineAgent<TRuntimeConfig>(applyVariantSettings(options, variant) as never)
  }
  const settings = (agent as { __vitehubAgentSettings?: AgentSettings<TRuntimeConfig> }).__vitehubAgentSettings
  if (!settings) {
    throw agentDiagnostics.AGENT_R0408({ message: "[vitehub] Agent Evaluation variants with model, instructions, capabilities, or reasoningEffort require an Agent Definition created with defineAgent(...)." })
  }
  // SAFETY: Variant application preserves the validated Agent and driver contracts while replacing only supported driver settings and Capabilities.
  return defineAgent<TRuntimeConfig>(applyVariantSettings(settings, variant) as never)
}

function normalizeScenarios<CALL_OPTIONS>(
  scenarios: Array<AgentEvalScenario<CALL_OPTIONS>>,
  scorers: AgentScorer[] | undefined,
): Array<NormalizedEvalScenario<CALL_OPTIONS>> {
  if (!scenarios.length) {
    throw agentDiagnostics.AGENT_R0409({ message: "[vitehub] defineEval({ scenarios }) requires at least one scenario." })
  }
  const globalScorers = scorers || []
  return scenarios.map(scenario => ({
    ...scenario,
    kind: "scenario",
    scorers: [...globalScorers, ...(scenario.scorers || [])],
  }))
}

function normalizeEvalCases<
  TRuntimeConfig extends AgentRuntimeConfig,
  CALL_OPTIONS,
>(
  definition: AgentEvalDefinition<TRuntimeConfig, CALL_OPTIONS>,
  name: string,
): Array<NormalizedEvalCase<CALL_OPTIONS>> {
  if (definition.scenarios !== undefined) {
    return normalizeScenarios(definition.scenarios, definition.scorers)
  }
  if (definition.test) {
    return [{
      kind: "test",
      name,
      scorers: definition.scorers || [],
      test: definition.test,
    }]
  }
  throw agentDiagnostics.AGENT_R0410({ message: "[vitehub] defineEval() requires scenarios or test." })
}

function normalizeVariants(variants: AgentEvalVariant[] | undefined): AgentEvalVariant[] {
  return variants?.length ? variants : [baselineVariant]
}

function normalizeScore(score: AgentScore): AgentScore {
  const normalizedScore = Number.isFinite(score.score) ? score.score : 0
  return {
    ...score,
    score: Math.max(0, Math.min(1, normalizedScore)),
  }
}

async function scoreObservation(observation: AgentObservation, scorers: AgentScorer[]): Promise<AgentScore[]> {
  return await Promise.all(scorers.map(async (scorer) => {
    const score = await scorer.score(observation)
    return normalizeScore({
      ...score,
      metadata: {
        ...(typeof score.metadata === "object" && score.metadata !== null ? score.metadata as Record<string, unknown> : {}),
        scorer: scorer.name,
      },
    })
  }))
}

function toObservation(result: AgentTestRunResult, messages: Message[], scenario: { metadata?: unknown, name: string }, variant: AgentEvalVariant): AgentObservation {
  return {
    ...(result.extensions ? { extensions: result.extensions } : {}),
    finishReason: result.finishReason,
    messages,
    metadata: scenario.metadata,
    raw: result.raw,
    scenario: scenario.name,
    text: result.text,
    toolSteps: result.toolSteps,
    ...(result.trace ? { trace: result.trace } : {}),
    usage: result.usage,
    variant: variant.name,
    warnings: result.warnings,
  }
}

function completedScorer(): AgentScorer {
  return {
    name: "completed",
    score() {
      return {
        passed: true,
        reason: "Agent invocation completed.",
        score: 1,
      }
    },
  }
}

function normalizeTestSendInput<CALL_OPTIONS>(input: string | AgentRunInput<CALL_OPTIONS>): AgentRunInput<CALL_OPTIONS> {
  return typeof input === "string" ? { prompt: input } : input
}

function messagesFromInput<CALL_OPTIONS>(input: AgentRunInput<CALL_OPTIONS>): Message[] {
  const messages = getRunMessages(input)
  if (messages.length) return [...messages]
  return typeof input.prompt === "string" && input.prompt ? [createMessage({ role: "user", text: input.prompt })] : []
}

function withTestHistory<CALL_OPTIONS>(
  input: AgentRunInput<CALL_OPTIONS>,
  history: Message[],
): AgentRunInput<CALL_OPTIONS> {
  if (!history.length) return input
  const messages = messagesFromInput(input)
  if (!messages.length) return input
  const rest = { ...input }
  delete rest.message
  delete rest.messages
  delete rest.prompt
  return {
    ...rest,
    messages: [...history, ...messages],
  }
}

function appendAssistantMessage(history: Message[], text: string): Message[] {
  if (!text) return history
  return [...history, createMessage({ role: "assistant", text })]
}

async function runEvalTest<CALL_OPTIONS>(
  runner: ReturnType<typeof createAgentTestRunner<AgentRuntimeConfig, CALL_OPTIONS>>,
  testCase: NormalizedEvalTest<CALL_OPTIONS>,
  variant: AgentEvalVariant,
): Promise<AgentObservationWithScores> {
  let observation: AgentObservation | undefined
  let history: Message[] = []
  const assertions: AgentScorer[] = []
  const context: AgentEvalTestContext<CALL_OPTIONS> = {
    get observation() {
      return observation
    },
    get reply() {
      return observation?.text || ""
    },
    calledTool(name) {
      assertions.push(callsTool(name))
    },
    capabilityExtension(capabilityId: string, key?: string) {
      return key === undefined
        ? observation?.extensions?.get(capabilityId)
        : observation?.extensions?.get(capabilityId, key)
    },
    completed() {
      assertions.push(completedScorer())
    },
    doesNotCallTool(name) {
      assertions.push(doesNotCallTool(name))
    },
    hasCapabilityExtension(capabilityId, key) {
      assertions.push(hasCapabilityExtension(capabilityId, key))
    },
    expect(scorer) {
      assertions.push(scorer)
    },
    async send(input) {
      const normalizedInput = normalizeTestSendInput(input)
      const runInput = withTestHistory(normalizedInput, history)
      const result = await runner.run(runInput)
      const messages = messagesFromInput(runInput)
      observation = toObservation(result, messages, testCase, variant)
      history = appendAssistantMessage(messages, result.text)
      return observation
    },
    textContains(expected) {
      assertions.push(textContains(expected))
    },
  }

  await testCase.test(context)
  if (!observation) {
    throw agentDiagnostics.AGENT_R0411({ message: "[vitehub] Agent Eval test() must call t.send(...)." })
  }
  return {
    ...observation,
    scores: await scoreObservation(observation, [...testCase.scorers, ...assertions]),
  }
}

async function runScenario<
  TRuntimeConfig extends AgentRuntimeConfig,
  CALL_OPTIONS,
>(
  definition: AgentEvalDefinition<TRuntimeConfig, CALL_OPTIONS>,
  caller: string | undefined,
  input: AgentEvalInput<CALL_OPTIONS>,
): Promise<AgentObservationWithScores> {
  const agent = applyVariant(await resolveEvalAgent(definition.agent, caller), input.variant)
  const runner = createAgentTestRunner<TRuntimeConfig, CALL_OPTIONS>(agent, {
    name: input.variant.name,
    runtimeConfig: definition.runtimeConfig || ({} as TRuntimeConfig),
    workspace: definition.workspace,
  })
  if (input.scenario.kind === "test") {
    return await runEvalTest(runner, input.scenario, input.variant)
  }
  const result = await runner.run(input.scenario.input)
  const observation = toObservation(result, messagesFromInput(input.scenario.input), input.scenario, input.variant)
  return {
    ...observation,
    scores: await scoreObservation(observation, input.scenario.scorers),
  }
}

function aggregateScore(scores: AgentScore[]): AgentScore {
  if (!scores.length) {
    return {
      metadata: { scores: [] },
      reason: "No scorers configured.",
      score: 1,
    }
  }
  const score = scores.reduce((total, item) => total + item.score, 0) / scores.length
  return {
    metadata: { scores },
    passed: scores.every(item => item.passed !== false),
    score,
  }
}

export function defineEval<
  TRuntimeConfig extends AgentRuntimeConfig = AgentRuntimeConfig,
  CALL_OPTIONS = never,
>(
  definition: AgentEvalDefinition<TRuntimeConfig, CALL_OPTIONS>,
): unknown {
  const caller = getCallerFile()
  const name = definition.name || (caller ? resolveEvalNameFromFile(caller) : "agent")
  const scenarios = normalizeEvalCases(definition, name)
  const variants = normalizeVariants(definition.variants)
  const data = scenarios.map(scenario => ({ input: { scenario } }))
  const opts = {
    data,
    async task(input: { scenario: NormalizedEvalCase<CALL_OPTIONS> }, variant: AgentEvalVariant = baselineVariant) {
      return await runScenario(definition, caller, { scenario: input.scenario, variant })
    },
    scorers: [{
      name: "agent-scorers",
      scorer({ output }: { output: AgentObservationWithScores }) {
        const score = aggregateScore(output.scores)
        return {
          description: score.reason,
          metadata: score.metadata,
          score: score.score,
        }
      },
    }],
  }
  return variants.length === 1 && variants[0]?.name === baselineVariant.name && definition.variants === undefined
    ? evalite(name, opts)
    : evalite.each(variants.map(variant => ({ input: variant, name: variant.name })))(name, opts)
}

export function textContains(expected: string | RegExp): AgentScorer {
  const pattern = typeof expected === "string" ? undefined : new RegExp(expected.source, expected.flags)
  return {
    name: "textContains",
    score(observation) {
      const matched = typeof expected === "string"
        ? observation.text.includes(expected)
        : pattern!.test(observation.text)
      if (pattern) pattern.lastIndex = 0
      return {
        passed: matched,
        reason: matched ? "Output contained the expected text." : "Output did not contain the expected text.",
        score: matched ? 1 : 0,
      }
    },
  }
}

export function doesNotLeakSource(): AgentScorer {
  const sourceLeakPattern = /(?:^|\n)\s*(?:import|export|function|class|const|let|var|interface|type)\s+[\w{*]/m
  return {
    name: "doesNotLeakSource",
    score(observation) {
      const leaked = sourceLeakPattern.test(observation.text)
      return {
        passed: !leaked,
        reason: leaked ? "Output appears to contain source code." : "Output did not appear to contain source code.",
        score: leaked ? 0 : 1,
      }
    },
  }
}

function stepIncludesTool(step: AgentToolStep, name: string): boolean {
  const expected = normalizeObservedToolName(name)
  return Boolean(step.toolCalls?.some(call => normalizeObservedToolName(call.toolName) === expected)
    || step.toolErrors?.some(error => normalizeObservedToolName(error.toolName) === expected)
    || step.toolResults?.some(result => normalizeObservedToolName(result.toolName) === expected))
}

function normalizeObservedToolName(name: unknown): string | undefined {
  if (typeof name !== "string") return
  return name === "bash" ? "shell" : name
}

export function callsTool(name: string): AgentScorer {
  return {
    name: `callsTool:${name}`,
    score(observation) {
      const called = observation.toolSteps.some(step => stepIncludesTool(step, name))
      return {
        passed: called,
        reason: called ? `Tool "${name}" was called.` : `Tool "${name}" was not called.`,
        score: called ? 1 : 0,
      }
    },
  }
}

export function doesNotCallTool(name: string): AgentScorer {
  return {
    name: `doesNotCallTool:${name}`,
    score(observation) {
      const called = observation.toolSteps.some(step => stepIncludesTool(step, name))
      return {
        passed: !called,
        reason: called ? `Tool "${name}" was called.` : `Tool "${name}" was not called.`,
        score: called ? 0 : 1,
      }
    },
  }
}

export function hasCapabilityExtension(capabilityId: string, key?: string): AgentScorer {
  return {
    name: key === undefined ? `hasCapabilityExtension:${capabilityId}` : `hasCapabilityExtension:${capabilityId}.${key}`,
    score(observation) {
      const value = key === undefined
        ? observation.extensions?.get(capabilityId)
        : observation.extensions?.get(capabilityId, key)
      const found = value !== undefined
      return {
        metadata: {
          capabilityId,
          ...(key === undefined ? {} : { key }),
        },
        passed: found,
        reason: found
          ? `Capability "${capabilityId}" reported an extension.`
          : `Capability "${capabilityId}" did not report an extension.`,
        score: found ? 1 : 0,
      }
    },
  }
}

function readTotalTokens(usage: unknown): number | undefined {
  if (typeof usage !== "object" || usage === null) return
  const totalTokens = (usage as { totalTokens?: unknown }).totalTokens
  if (typeof totalTokens === "number") return totalTokens
  const inputTokens = (usage as { inputTokens?: unknown }).inputTokens
  const outputTokens = (usage as { outputTokens?: unknown }).outputTokens
  if (typeof inputTokens === "number" && typeof outputTokens === "number") {
    return inputTokens + outputTokens
  }
}

export function staysUnderTokenBudget(limit: number): AgentScorer {
  return {
    name: `staysUnderTokenBudget:${limit}`,
    score(observation) {
      const totalTokens = readTotalTokens(observation.usage)
      if (totalTokens === undefined) {
        return {
          passed: false,
          reason: "Usage did not include token counts.",
          score: 0,
        }
      }
      const passed = totalTokens <= limit
      return {
        metadata: { limit, totalTokens },
        passed,
        reason: passed ? "Token usage stayed within budget." : "Token usage exceeded budget.",
        score: passed ? 1 : Math.max(0, limit / totalTokens),
      }
    },
  }
}

export interface ChecklistCheck {
  id: string
  text: string
}

export type ChecklistOutcome = "pass" | "fail" | "n/a"

export interface ChecklistCheckResult extends ChecklistCheck {
  evidence: string
  outcome: ChecklistOutcome
}

export interface ChecklistJudgeOptions {
  checks: ChecklistCheck[]
  /** Text the judge reads with the reply, such as a reference answer or facts. A function reads it from the observation. */
  context?: string | ((observation: AgentObservation) => MaybePromise<string | undefined>)
  model: AgentModelInput
  name?: string
}

function stepItemsText(label: string, items: AgentToolStep["toolCalls"], key: "input" | "output"): string[] {
  return (items || []).map((item) => {
    const id = item.toolCallId ?? item.id
    return `- ${label} ${item.toolName ?? item.name ?? "tool"}${id ? ` [${id}]` : ""}: ${JSON.stringify(item[key] ?? null)}`
  })
}

function toolStepsText(steps: AgentToolStep[]): string {
  const lines = steps.flatMap(step => [
    ...stepItemsText("call", step.toolCalls, "input"),
    ...stepItemsText("result", step.toolResults, "output"),
    ...stepItemsText("error", step.toolErrors, "output"),
  ])
  return lines.join("\n") || "(none)"
}

function checklistPrompt(observation: AgentObservation, checks: ChecklistCheck[], context: string | undefined): string {
  const conversation = observation.messages.map(message => `${message.role}: ${getMessageText(message)}`).join("\n\n")
  return `You grade the reply of an AI Agent against a list of checks.

## Input (the Agent answers the last message)

${conversation || "(none)"}
${context ? `\n## Context\n\n${context}\n` : ""}
## The Agent's reply

${observation.text || "(The Agent gave no reply.)"}

## The Agent's tool calls

${toolStepsText(observation.toolSteps)}

## Checks

${checks.map(check => `- ${check.id}: ${check.text}`).join("\n")}

## How to grade

Give an outcome and evidence for every check id. "pass": you saw the check hold. "fail": it does not hold, or you cannot see that it holds. "n/a": the check cannot apply to this reply. Evidence: one or two sentences that quote the reply or the tool calls. Grade substance, not phrasing.`
}

/**
 * A scorer where a model marks each check pass, fail, or n/a with evidence. The score is passed checks over applicable
 * checks, computed here, not by the model. A check that the model leaves out fails. When every check is n/a, the score
 * is 0, so a judge that applies no check never passes an Eval.
 */
export function checklistJudge(options: ChecklistJudgeOptions): AgentScorer {
  const ids = options.checks.map(check => check.id)
  if (!ids.length || new Set(ids).size !== ids.length) {
    throw agentDiagnostics.AGENT_EVAL_CHECKLIST_INVALID()
  }
  const answer: JSONSchema7 = {
    additionalProperties: false,
    properties: {
      evidence: { type: "string" },
      outcome: { enum: ["pass", "fail", "n/a"], type: "string" },
    },
    required: ["outcome", "evidence"],
    type: "object",
  }
  const schema: JSONSchema7 = {
    additionalProperties: false,
    properties: {
      results: {
        additionalProperties: false,
        properties: Object.fromEntries(ids.map(id => [id, answer])),
        required: ids,
        type: "object",
      },
    },
    required: ["results"],
    type: "object",
  }
  return {
    name: options.name || "checklistJudge",
    async score(observation) {
      const context = typeof options.context === "function" ? await options.context(observation) : options.context
      const [model, { generateText, jsonSchema, Output }] = await Promise.all([materializeAgentModel(options.model, {}), loadAiSdk()])
      const { output } = await generateText({
        model,
        output: Output.object({ schema: jsonSchema<{ results?: Record<string, unknown> }>(schema) }),
        prompt: checklistPrompt(observation, options.checks, context),
      })
      const checks = options.checks.map((check): ChecklistCheckResult => {
        const result = output.results?.[check.id]
        if (!result) return { ...check, evidence: "The judge returned no result for this check.", outcome: "fail" }
        if (!isRuntimeRecord(result) || typeof result.evidence !== "string") {
          return { ...check, evidence: "The judge returned no valid result for this check.", outcome: "fail" }
        }
        return { ...check, evidence: result.evidence, outcome: result.outcome === "pass" || result.outcome === "n/a" ? result.outcome : "fail" }
      })
      const applicable = checks.filter(check => check.outcome !== "n/a")
      const passed = applicable.filter(check => check.outcome === "pass").length
      return {
        metadata: { applicable: applicable.length, checks, passed },
        passed: applicable.length > 0 && passed === applicable.length,
        reason: applicable.length ? `${passed} of ${applicable.length} applicable checks passed.` : "No check applied.",
        score: applicable.length ? passed / applicable.length : 0,
      }
    },
  }
}
