/**
 * Finishes an Invocation: runs the finish and error hooks, finish delivery effects, Workspace auto-commit, final
 * output renderers and structured output, then closes the Invocation lifecycle with one outcome.
 * A result that holds a stream finishes only after the caller reads the stream to its end.
 * This module does not prepare or run an Invocation. `index.ts` does.
 */
import { filteredStreamText, hasNonAssistantContent } from "../internal/output-content.ts"
import { isRuntimeRecord, isRuntimeObject } from "../internal/runtime-type.ts"
import type {
  AgentRuntimeConfig,
  AgentUsageRecord,
  MaybePromise,
  AgentFinishEvent,
  AgentChannelDeliveryFinishEffectResult,
  AgentChannelDeliveryEffectIntent,
  AgentOutputDefinition,
  AgentToolSet,
  AgentCapabilityDefinition,
} from "../types.ts"
import { toTraceContext } from "./context.ts"
import type { InvocationRunContext, AgentInvocationContext } from "./context.ts"
import type { AgentInvocationLifecycle } from "../internal/invocation-lifecycle.ts"
import {
  resolveAgentUsageRecord,
  toAgentRunResult,
  agentResultKind,
  isAsyncIterable,
  hasTraceableStreamResult,
  streamAgentOutputToEvents,
  agentStreamErrorSymbol,
} from "../agent-output.ts"
import { validateAgentOutput } from "../internal/agent-structured-output.ts"
import type { StreamEvent } from "../messages.ts"
import type { WritableWorkspaceFacade } from "@vite-hub/workspace"
import { workspaceAutoCommitDisabled, workspaceDefinitionWithAutoCommitRules } from "../workspace-agent-options.ts"
import { applyOutputRenderers, createAgentInvocationExtensions, withResponseCleanup, withCapabilityCleanup } from "../capability-runtime.ts"
import type { TraceActivityContext } from "@vite-hub/runtime"
import { traceAgentInvocationError, traceAgentChannelDeliveryEffect, traceAgentInvocationCancelled, traceAgentInvocationFinish } from "../trace.ts"
import { invocationUsageWithAuxiliaryCalls } from "../internal/auxiliary-usage.ts"
import { agentErrorDetails } from "../agent-error.ts"
import { hasChatMessageHeaders, stripEchoedChatMessageMetadata } from "../internal/chat-message-header.ts"
import { isDurableChatErrorFallbackEffect } from "../chat-trigger.ts"
import { invariant } from "@vite-hub/internal/invariant"
import { setChatFinishDirectReplyTrace, setChatFinishPrimaryReplyTrace, setChatFinalReplyText } from "../internal/chat-finish-delivery.ts"
import { applyChannelDeliveryEffectIntents } from "./channel-delivery.ts"
import { runObservedAgentHook } from "../hooks.ts"
import { runInAgentInvocationScope } from "../internal/invocation-scope.ts"
import { normalizeUIMessageStreamResponse, cancellableAsyncIterableSource } from "../stream-output.ts"
import { isResponse } from "../internal/response.ts"
import { responseTitleFallbackContextKey } from "../internal/final-channel-output.ts"
import { createBoundedTextAccumulator } from "../internal/bounded-text.ts"
import { toReadableAsyncIterableStream, cloneWithPropertyDescriptors } from "../internal/stream-result.ts"
import type { AgentOutputEventObserver } from "../internal/agent-output-events.ts"
import { agentDiagnostics } from "../runtime-diagnostics.ts"
import { registerAgentBackgroundTask } from "./telemetry.ts"
import { resultWithResolvedUsageRecord, resultWithUsageRecord, assignResolvedUsageRecord, withStreamedResult } from "./stream-results.ts"
import { invocationFailureWasCancelled } from "./failure-cancellation.ts"
import {
  provisionalFinishEvent,
  activeFinishDeliveryEffectProviders,
  createDurableFailureDeadline,
  prepareProvisionalTitleDeliverySupport,
  hasDeferredFinishDeliveryEffectProvider,
  applyDurableFailureDeliveryEffects,
  resolveDurableFailureFinishExtensions,
  resolveFinishDeliveryEffectIntents,
  createAgentErrorHookEvent,
  createAgentFinishHookEvent,
  appendDeliveryEffectIntent,
  runWithinDurableFailureDeadline,
} from "./finish-delivery.ts"
import { agentInvocationScope, traceAgentInvocationChildFinish } from "./parent-scope.ts"
import { immediateAgentUsageRecord, withEagerStreamUsageExtensions } from "./stream-usage.ts"

function agentStructuredResult(result: unknown, text: string | undefined): unknown {
  if (text !== undefined || result === undefined) return undefined
  if (Array.isArray(result)) return result
  if (!isRuntimeRecord(result)) return undefined
  const seen = new Set<object>()
  let source: unknown = result
  while (isRuntimeRecord(source) && !seen.has(source)) {
    seen.add(source)
    if (hasNonAssistantContent(source) || source[filteredStreamText]) return
    source = Object.getOwnPropertyDescriptor(source, "raw")?.value
  }
  const prototype: unknown = Object.getPrototypeOf(result)
  return prototype === Object.prototype || prototype === null ? result : undefined
}

export async function finishStreamAgentInvocation<
  TRuntimeConfig extends AgentRuntimeConfig,
  CALL_OPTIONS,
>(
  context: InvocationRunContext<TRuntimeConfig, CALL_OPTIONS>,
  lifecycle: AgentInvocationLifecycle<AgentInvocationFinishOutcome>,
  result: unknown,
  outcome: AgentInvocationFinishOutcome,
  failureMessage: string,
  outputExtensions = new Map<string, unknown>(),
): Promise<void> {
  if (outcome.status !== "success") {
    await lifecycle.finish({ ...outcome, result })
    return
  }
  const beforeReminder = result
  let finishResult: unknown
  let finishUsage: AgentUsageRecord | undefined
  try {
    if (context.deliveryReminderRunner) result = await context.deliveryReminderRunner(result)
    const usageRecord = outcome.usageResolved && result === beforeReminder
      ? outcome.usage && await resolveAgentUsageRecord({ usageRecord: outcome.usage }, context.run)
      : await resolveFinishUsageRecord(context, result)
    finishUsage = usageRecord
    const resolvedResult = context.output ? result : resultWithResolvedUsageRecord(result, usageRecord)
    if (usageRecord && resolvedResult !== result && result && typeof result === "object" && Object.isExtensible(result)) {
      try {
        Object.defineProperty(result, "usageRecord", {
          configurable: true,
          enumerable: true,
          value: usageRecord,
          writable: true,
        })
      }
      catch {
        // The resolved wrapper still carries usage when the original result cannot.
      }
    }
    finishResult = await applyFinalOutputRenderers(resolvedResult, context, outputExtensions)
    finishResult = context.output
      ? await validateAgentOutput(context.output, await materializeAgentStructuredOutput(finishResult, context.input.abortSignal, undefined, context.output), { allowMaterializedObject: finishResult !== result })
      : resultWithUsageRecord(finishResult, usageRecord)
  }
  catch (finishError) {
    await lifecycle.fail({ error: finishError, status: "error", usage: finishUsage }, finishError, failureMessage)
  }
  const finishOutcome: Parameters<typeof lifecycle.finish>[0] = {
    result: finishResult,
    status: "success",
    usage: finishUsage,
  }
  if (outcome.usageResolved) finishOutcome.usageResolved = true
  await lifecycle.finish(finishOutcome)
  assignResolvedUsageRecord(result, finishUsage)
  const rawDescriptor = result && typeof result === "object"
    ? Object.getOwnPropertyDescriptor(result, "raw")
    : undefined
  if (rawDescriptor && "value" in rawDescriptor && rawDescriptor.value !== result) {
    assignResolvedUsageRecord(rawDescriptor.value, finishUsage)
  }
}

export function hasFinishConsumer<
  TRuntimeConfig extends AgentRuntimeConfig,
  CALL_OPTIONS,
>(context: InvocationRunContext<TRuntimeConfig, CALL_OPTIONS>): boolean {
  return Boolean(context.finishHook || context.finishDeliveryEffectProviders.length)
}

export function hasFinishWork<
  TRuntimeConfig extends AgentRuntimeConfig,
  CALL_OPTIONS,
>(context: InvocationRunContext<TRuntimeConfig, CALL_OPTIONS>): boolean {
  return Boolean(context.settleQuota || context.errorHook) || hasFinishConsumer(context) || context.finishExtensionProviders.some(provider => provider.eager)
}

export async function resolveFinishUsageRecord<
  TRuntimeConfig extends AgentRuntimeConfig,
  CALL_OPTIONS,
>(
  context: InvocationRunContext<TRuntimeConfig, CALL_OPTIONS>,
  result: unknown,
): Promise<Extract<StreamEvent, { type: "usage" }>["usageRecord"] | undefined> {
  if (hasFinishConsumer(context)) return await resolveAgentUsageRecord(result, context.run)
  if (!context.settleQuota && !context.runtimeContext.traceLog && !context.finishExtensionProviders.some(provider => provider.eager)) return undefined
  try {
    return await resolveAgentUsageRecord(result, context.run)
  }
  catch {
    return undefined
  }
}

export type AgentInvocationFinishOutcome = {
  result?: unknown
  usage?: AgentUsageRecord
  usageResolved?: boolean
} & ({ status: "cancelled" } | { status: "success" } | { error: unknown, status: "error" })

export function finishOutcomeFromCleanup(outcome: { completed?: boolean, failed: false } | { error: unknown, failed: true }, result?: unknown): AgentInvocationFinishOutcome {
  if (outcome.failed) return { error: outcome.error, result, status: "error" }
  if (outcome.completed !== false) return { result, status: "success" }
  const usage = result && typeof result === "object"
    ? toAgentRunResult(result).usageRecord
    : undefined
  return { result, status: "cancelled", usage, usageResolved: true }
}

function isWritableWorkspaceFacade(workspace: unknown): workspace is WritableWorkspaceFacade {
  return Boolean(workspace && typeof workspace === "object" && "diff" in workspace && "snapshot" in workspace)
}

function hasWorkspaceAutoCommit<
  TRuntimeConfig extends AgentRuntimeConfig,
  CALL_OPTIONS,
>(context: InvocationRunContext<TRuntimeConfig, CALL_OPTIONS>): boolean {
  return context.workspaceMode === "write"
    && Boolean(context.workspaceDefinition && isWritableWorkspaceFacade(context.workspace))
}

function shouldDeferFinish<
  TRuntimeConfig extends AgentRuntimeConfig,
  CALL_OPTIONS,
>(context: InvocationRunContext<TRuntimeConfig, CALL_OPTIONS> & { hasCapabilityCleanup: boolean }): boolean {
  return context.hasCapabilityCleanup || hasFinishWork(context) || Boolean(context.finalOutputRenderers.length) || Boolean(context.output) || hasWorkspaceAutoCommit(context)
}

export function shouldWrapInvocationOutput<
  TRuntimeConfig extends AgentRuntimeConfig,
  CALL_OPTIONS,
>(context: InvocationRunContext<TRuntimeConfig, CALL_OPTIONS> & { hasCapabilityCleanup: boolean }): boolean {
  return shouldDeferFinish(context) || Boolean(context.runtimeContext.traceLog) || Boolean(context.activity)
}

async function commitWorkspaceChanges<
  TRuntimeConfig extends AgentRuntimeConfig,
  CALL_OPTIONS,
>(context: InvocationRunContext<TRuntimeConfig, CALL_OPTIONS>): Promise<void> {
  if (!context.workspaceDefinition || !isWritableWorkspaceFacade(context.workspace)) return
  if (workspaceAutoCommitDisabled(context.workspaceDefinition, context.workspaceAutoCommit)) return

  const diff = await context.workspace.diff()
  const [{ isWorkspaceConflict }, { resolveWorkspaceAutoCommit }] = await Promise.all([import("@vite-hub/workspace"), import("@vite-hub/workspace/internal/workspace")])
  const commit = resolveWorkspaceAutoCommit(
    workspaceDefinitionWithAutoCommitRules(context.workspaceDefinition, context.workspaceAutoCommit),
    diff,
  )
  if (!commit) return
  for (let attempt = 0; ; attempt++) {
    try {
      await context.workspace.snapshot({ name: commit.message })
      return
    }
    catch (error) {
      if (!isWorkspaceConflict(error) || attempt >= 2) throw error
      await context.workspace.history.rebase()
    }
  }
}

export async function applyFinalOutputRenderers<
  TRuntimeConfig extends AgentRuntimeConfig,
  CALL_OPTIONS,
>(
  result: unknown,
  context: InvocationRunContext<TRuntimeConfig, CALL_OPTIONS>,
  outputExtensions = new Map<string, unknown>(),
): Promise<unknown> {
  return await applyOutputRenderers(result, context.finalOutputRenderers, context.outputExtensionProviders, outputExtensions)
}

export async function finishAgentInvocation<
  TRuntimeConfig extends AgentRuntimeConfig,
  CALL_OPTIONS,
>(
  context: InvocationRunContext<TRuntimeConfig, CALL_OPTIONS>,
  outcome: AgentInvocationFinishOutcome,
): Promise<void> {
  const durationMs = Date.now() - context.startedAt
  let outcomeCancelled = outcome.status === "cancelled"
  const outcomeFailed = outcome.status === "error"
  let failed = outcomeFailed
  let error = outcome.status === "error" ? outcome.error : undefined
  if (outcomeFailed) invocationFailureWasCancelled(error, context.input.abortSignal)
  let result = outcome.status === "error" ? undefined : outcome.result
  let usage = outcome.status === "error" ? undefined : outcome.usage
  const usageResolved = outcome.status !== "error" && outcome.usageResolved
  const settleQuota = async (status: "completed" | "failed" | "cancelled") => {
    const settle = context.settleQuota
    if (!settle) return
    context.settleQuota = undefined
    try {
      let primary = usage ?? outcome.usage ?? immediateAgentUsageRecord(outcome.result, context.run)
      if (!usage && !primary?.usage && !primary?.calls?.length && error !== undefined) {
        primary = await Promise.race([
          resolveAgentUsageRecord(outcome.result, context.run).catch(() => undefined)
            .then(record => record?.usage || record?.calls?.length ? record : resolveAgentUsageRecord(error, context.run).catch(() => undefined)),
          new Promise<undefined>(resolve => setTimeout(() => resolve(undefined), 0)),
        ]) ?? primary
      }
      const reported = usage ?? invocationUsageWithAuxiliaryCalls(context.context, primary)
      const previous = context.pendingReminderUsage
      const record = previous && reported ? { calls: [previous, reported] } : previous ?? reported
      await settle(context.input.abortSignal?.aborted ? "cancelled" : status, record)
    }
    catch {
      console.warn("[vitehub] Could not settle the Agent quota. The hold will expire.")
    }
  }
  let runResult = failed || result === undefined ? undefined : toAgentRunResult(result)
  let text = runResult?.text
  let closeError: unknown
  let finishFailureActivity: TraceActivityContext | undefined
  let throwingCloseError = false
  const tracedFailureStages = new Set<"finish" | "outcome" | "teardown">()
  const traceFinishError = async (
    failure: unknown,
    stage: "finish" | "outcome" | "teardown",
    activity?: TraceActivityContext,
  ) => {
    if (tracedFailureStages.has(stage)) return
    tracedFailureStages.add(stage)
    await traceAgentInvocationError(toTraceContext(context), failure, activity)
  }
  const runFinishActivity = async <T>(activity: TraceActivityContext, operation: () => MaybePromise<T>): Promise<T> => {
    try {
      return await operation()
    }
    catch (failure) {
      finishFailureActivity = activity
      throw failure
    }
  }
  const deliveryActivity = { owner: "agent", phase: "delivery" } as const
  const teardownActivity = { owner: "vitehub", phase: "teardown" } as const
  try {
    await context.startTask
    try {
      await context.close()
    }
    catch (cleanupError) {
      closeError = cleanupError
      if (!failed) {
        outcomeCancelled = false
        failed = true
        result = undefined
        runResult = undefined
        text = undefined
        error = cleanupError
      }
    }
    let resultKind: string | undefined
    if (failed) usage = undefined
    if (!failed) {
      try {
        resultKind = agentResultKind(result)
        if (!usageResolved) usage ??= await resolveAgentUsageRecord(result, context.run)
      }
      catch {
        // Invocation data must not change Agent output or mask the original failure.
      }
      usage = invocationUsageWithAuxiliaryCalls(context.context, usage)
    }
    if (hasFinishWork(context)) {
      await context.invocationJournal?.ready()
      if (!failed && context.finishHook && context.invocationJournal?.gmailResult) await context.invocationJournal.gmailResult.save(result)
      const details = failed ? agentErrorDetails(error) : undefined
      const eventBase = {
        ...(failed ? { error } : {}),
        ...(details ? { errorMessage: details.message } : {}),
        input: context.input,
        invoker: context.invoker,
        invocation: {
          ...(outcomeCancelled ? { cancelled: true } : {}),
          durationMs,
          ...(resultKind !== undefined ? { resultKind } : {}),
          ...(context.run ? { run: context.run } : {}),
          ...(context.invocationJournal?.traceId !== undefined ? { traceId: context.invocationJournal.traceId } : {}),
          ...(usage ? { usage } : {}),
        },
        ...(result !== undefined ? { result } : {}),
        runtime: context.runtimeContext,
        ...(text !== undefined ? { text: hasChatMessageHeaders(context.input.messages) ? stripEchoedChatMessageMetadata(text) : text } : {}),
        toolResults: context.toolResults.snapshot(),
      } satisfies Omit<AgentFinishEvent<TRuntimeConfig, CALL_OPTIONS>, "extensions">
      const provisionalEvent = provisionalFinishEvent(context, eventBase)
      const provisionallyActiveDeliveryProviders = await runFinishActivity(
        deliveryActivity,
        () => activeFinishDeliveryEffectProviders(context, provisionalEvent),
      )
      const hasDurableFailureDelivery = failed
        && context.durableErrorFallbackTimeout !== undefined
        && provisionallyActiveDeliveryProviders.some(isDurableChatErrorFallbackEffect)
      const durableFailureDeadline = hasDurableFailureDelivery
        ? createDurableFailureDeadline(context.durableErrorFallbackTimeout!)
        : undefined
      const provisionalActiveDeliveryProviders = hasDurableFailureDelivery
        ? provisionallyActiveDeliveryProviders
        : await runFinishActivity(deliveryActivity, async () => await prepareProvisionalTitleDeliverySupport(context, eventBase))
      const cleanupOnlyFailure = outcome.status === "success" && closeError !== undefined
      const outcomeHook = failed
        ? cleanupOnlyFailure ? undefined : context.errorHook
        : context.finishHook
      const hookName = failed ? "agent:error" : "agent:finish"
      const hasOutcomeConsumer = Boolean(outcomeHook || provisionalActiveDeliveryProviders.length || hasDeferredFinishDeliveryEffectProvider(context.finishDeliveryEffectProviders))
      const finishExtensionProviders = hasOutcomeConsumer
        ? context.finishExtensionProviders
        : context.finishExtensionProviders.filter(provider => provider.eager)
      if (hasOutcomeConsumer || finishExtensionProviders.length) {
        if (hasDurableFailureDelivery) {
          invariant(durableFailureDeadline, "durableFailureDeadline is set whenever hasDurableFailureDelivery is true")
          const fallbackEvent = provisionalFinishEvent(context, eventBase)
          const fallbackProviders = await runFinishActivity(
            deliveryActivity,
            () => activeFinishDeliveryEffectProviders(context, fallbackEvent).filter(isDurableChatErrorFallbackEffect),
          )
          await runFinishActivity(
            deliveryActivity,
            async () => {
              await applyDurableFailureDeliveryEffects(fallbackProviders, fallbackEvent, context, durableFailureDeadline)
            },
          )
        }
        const extensions = hasDurableFailureDelivery
          ? await runFinishActivity(
              teardownActivity,
              () => resolveDurableFailureFinishExtensions(eventBase, finishExtensionProviders, durableFailureDeadline!),
            )
          : await runFinishActivity(
              teardownActivity,
              // SAFETY: Finish extension providers erase TRuntimeConfig and CALL_OPTIONS on the finish event base.
              () => createAgentInvocationExtensions(eventBase as never, finishExtensionProviders),
            )
        // SAFETY: Combining eventBase with resolved extensions satisfies AgentFinishEvent for this invocation.
        const finishEvent = { ...eventBase, extensions } as AgentFinishEvent<TRuntimeConfig, CALL_OPTIONS>
        const chatFinish = extensions.get("chat")
        if (chatFinish && isRuntimeObject(chatFinish)) {
          setChatFinishDirectReplyTrace(chatFinish, message => async (capture) => {
            await traceAgentChannelDeliveryEffect(toTraceContext(context), {
              kind: "reply",
              payload: message,
            }, {
              "channel.effect.content": capture.content,
              "channel.effect.supported": true,
              ...(capture.error ? { "error.message": capture.error } : {}),
              ...(capture.skipped ? { "channel.effect.skipped": capture.skipped } : {}),
              ...(capture.truncated ? { "vitehub.observation.truncated": true } : {}),
            })
          })
          setChatFinishPrimaryReplyTrace(chatFinish, async (capture) => {
            if (!capture.error && !capture.skipped && finishEvent.text?.trim()) setChatFinalReplyText(context.context, finishEvent.text.trim())
            await traceAgentChannelDeliveryEffect(toTraceContext(context), {
              kind: "reply",
              payload: "",
            }, {
              "channel.effect.content": capture.content,
              "channel.effect.primary": true,
              "channel.effect.supported": true,
              ...(capture.error ? { "error.message": capture.error } : {}),
              ...(capture.skipped ? { "channel.effect.skipped": capture.skipped } : {}),
              ...(capture.truncated ? { "vitehub.observation.truncated": true } : {}),
            })
          })
        }
        const activeDeliveryProviders = await runFinishActivity(
          deliveryActivity,
          () => {
            return activeFinishDeliveryEffectProviders(context, finishEvent)
              .filter(provider => !hasDurableFailureDelivery || !isDurableChatErrorFallbackEffect(provider))
          },
        )
        if (hasDurableFailureDelivery) {
          invariant(durableFailureDeadline, "durableFailureDeadline is set whenever hasDurableFailureDelivery is true")
          await runFinishActivity(
            deliveryActivity,
            async () => {
              await applyDurableFailureDeliveryEffects(activeDeliveryProviders, finishEvent, context, durableFailureDeadline)
            },
          )
        }
        else {
          await runFinishActivity(deliveryActivity, async () => {
            const finishIntents = await resolveFinishDeliveryEffectIntents(activeDeliveryProviders, finishEvent, context)
            for (const intent of finishIntents) {
              await applyChannelDeliveryEffectIntents(context, [intent], finishEvent)
            }
          })
        }
        const runOutcomeHook = async (hookContext: typeof context) => {
          const hookFinishEvent = { ...finishEvent, input: hookContext.input }
          let outcomeHookResult: void | AgentChannelDeliveryFinishEffectResult
          await runObservedAgentHook(context.hooks, {
            ids: { runId: context.run?.runId },
            name: hookName,
            owner: "agent",
            phase: failed ? "error" : "finish",
          }, async () => {
            outcomeHookResult = await runInAgentInvocationScope(agentInvocationScope(context), async () => failed
              // SAFETY: outcomeHook accepts the error hook event when failed is true.
              ? await outcomeHook?.(await createAgentErrorHookEvent(hookFinishEvent, hookContext) as never)
              // SAFETY: outcomeHook accepts the finish hook event when failed is false.
              : await outcomeHook?.(await createAgentFinishHookEvent(hookFinishEvent, hookContext) as never))
          })
          if (outcomeHookResult && !hookContext.input.abortSignal?.aborted) {
            const outcomeHookIntents: AgentChannelDeliveryEffectIntent[] = []
            appendDeliveryEffectIntent(outcomeHookIntents, outcomeHookResult)
            await runFinishActivity(
              deliveryActivity,
              async () => await applyChannelDeliveryEffectIntents(hookContext, outcomeHookIntents, hookFinishEvent),
            )
          }
        }
        if (durableFailureDeadline) {
          await runWithinDurableFailureDeadline(durableFailureDeadline, async (abortSignal) => {
            await runOutcomeHook({ ...context, input: { ...context.input, abortSignal } })
          }, context.input.abortSignal)
        }
        else {
          await runOutcomeHook(context)
        }
      }
    }
    if (!failed) {
      await runFinishActivity(teardownActivity, async () => await commitWorkspaceChanges(context))
    }
    const status = outcomeCancelled || (failed && invocationFailureWasCancelled(error, context.input.abortSignal)) ? "cancelled" : failed ? "failed" : "completed"
    if (status === "cancelled") {
      await traceAgentInvocationCancelled(toTraceContext(context))
    }
    else if (!failed) {
      await traceAgentInvocationFinish(toTraceContext(context), {
        "invocation.durationMs": durationMs,
        ...(context.intercepted ? { "agent.intercepted": true, "result.output": context.intercepted.value } : {}),
        ...(!context.intercepted && agentStructuredResult(result, text) !== undefined ? { "result.output": result } : {}),
        "result.hasValue": result !== undefined,
        "result.text": text,
        ...(resultKind !== undefined ? { "result.kind": resultKind } : {}),
        ...(usage ? { "usage.record": usage } : {}),
      })
    }
    else {
      if (outcomeFailed) await traceFinishError(error, "outcome")
      if (closeError !== undefined) await traceFinishError(closeError, "teardown", teardownActivity)
    }
    await traceAgentInvocationChildFinish(context, status, durationMs, failed ? error : undefined)
    await context.activity?.update(status, error, text)
    await settleQuota(status)
    await context.invocationJournal?.finish(status, error)
    if (closeError !== undefined) {
      throwingCloseError = true
      throw closeError
    }
  }
  catch (finishError) {
    if (outcomeFailed) await traceFinishError(error, "outcome")
    if (closeError !== undefined) await traceFinishError(closeError, "teardown", teardownActivity)
    if (!throwingCloseError) await traceFinishError(finishError, "finish", finishFailureActivity)
    const status = outcomeCancelled
      || (failed && invocationFailureWasCancelled(error, context.input.abortSignal))
      || (!failed && invocationFailureWasCancelled(finishError, context.input.abortSignal))
      ? "cancelled"
      : "failed"
    if (status === "cancelled") {
      await traceAgentInvocationCancelled(toTraceContext(context))
    }
    await traceAgentInvocationChildFinish(context, status, durationMs, failed ? error : finishError)
    await context.activity?.update(status, failed ? error : finishError)
    await settleQuota(status)
    await context.invocationJournal?.finish(status, failed ? error : finishError)
    if (closeError !== undefined && !throwingCloseError) {
      throw new AggregateError([closeError, finishError], "[vitehub] Capability cleanup and Agent finish lifecycle both failed.")
    }
    throw finishError
  }
  finally {
    context.telemetryScheduler.finish()
  }
}

export async function finalizeAgentInvocationResult<
  TRuntimeConfig extends AgentRuntimeConfig,
  CALL_OPTIONS,
  TResult,
>(
  context: InvocationRunContext<TRuntimeConfig, CALL_OPTIONS> & { hasCapabilityCleanup: boolean },
  lifecycle: AgentInvocationLifecycle<AgentInvocationFinishOutcome>,
  result: unknown,
  finalizeObject: (result: unknown) => MaybePromise<{ deferFinish?: boolean, finishResult: unknown, finishUsage?: AgentUsageRecord, value: TResult }>,
  failureMessage: string,
  options: {
    fallbackUsageRecord?: AgentUsageRecord | ((resolveUsage: boolean) => MaybePromise<AgentUsageRecord | undefined>)
    finalizeResponse?: (response: Response) => MaybePromise<{ deferFinish?: boolean, finishResult: unknown, finishUsage?: AgentUsageRecord, value: Response | TResult } | undefined>
    finalizeRawStreams?: boolean
    holdOutput?: boolean
    outputExtensions?: Map<string, unknown>
    wrapStream?: (stream: AsyncIterable<unknown>) => AsyncIterable<unknown>
  } = {},
): Promise<Response | AsyncIterable<unknown> | TResult> {
  const shouldWrapOutput = options.holdOutput === true || shouldWrapInvocationOutput(context)
  try {
    result = normalizeUIMessageStreamResponse(result) ?? result
    if (isResponse(result)) {
      const finalized = await options.finalizeResponse?.(result)
      if (finalized) {
        if (!finalized.deferFinish) {
          await lifecycle.finish({ result: finalized.finishResult, status: "success", usage: finalized.finishUsage })
        }
        return finalized.value
      }
      const responseMediaType = result.headers.get("content-type")?.split(";", 1)[0]?.trim().toLowerCase()
      const responseIsText = responseMediaType !== "text/event-stream" && (responseMediaType?.startsWith("text/")
        || responseMediaType === "application/json"
        || responseMediaType?.endsWith("+json")
        || responseMediaType === "application/xml"
        || responseMediaType?.endsWith("+xml"))
      const responseDecoder = (context.context.get(responseTitleFallbackContextKey) === true || Boolean(context.activity)) && responseIsText
        ? new TextDecoder()
        : undefined
      const responseTextLimit = context.context.get(responseTitleFallbackContextKey) === true ? Number.POSITIVE_INFINITY : 12_000
      const responseText = createBoundedTextAccumulator(responseTextLimit)
      const response = shouldWrapOutput ? await withResponseCleanup(result, async (outcome) => {
        responseText.append(responseDecoder?.decode() ?? "")
        const retainedResponseText = responseText.value()
        const finishResult = retainedResponseText && !outcome.failed
          ? { raw: result, text: retainedResponseText }
          : result
        await lifecycle.finish(finishOutcomeFromCleanup(outcome, finishResult))
      }, {
        abortSignal: context.input.abortSignal,
        onChunk: chunk => responseText.append(responseDecoder?.decode(chunk, { stream: true }) ?? ""),
      }) : result
      return response
    }
    if (isAsyncIterable(result) && !hasTraceableStreamResult(result) && !options.finalizeRawStreams) {
      if (!shouldWrapOutput) {
        const enrichedStream = withEagerStreamUsageExtensions(result, context, result)
        return options.wrapStream?.(enrichedStream) || enrichedStream
      }
      const source = cancellableAsyncIterableSource(result)
      const enrichedStream = withEagerStreamUsageExtensions(source.stream, context, result)
      const stream = options.wrapStream?.(enrichedStream) || enrichedStream
      if (shouldWrapOutput) {
        const streamed = withStreamedResult(stream, result, options.fallbackUsageRecord, context.toolResults, context.tools)
        if (!context.finalOutputRenderers.length && (!context.output || !options.finalizeRawStreams)) {
          const value = withCapabilityCleanup(streamed.stream, async (outcome) => {
            const finishResult = await streamed.finishResult(result, !outcome.failed && outcome.completed === true)
            const finishOutcome = finishOutcomeFromCleanup(outcome, finishResult)
            const usage = streamed.finishUsage()
            return lifecycle.finish(finishOutcome.status === "success"
              ? {
                  ...finishOutcome,
                  usage: usage ? await resolveAgentUsageRecord({ usageRecord: usage }, context.run) : undefined,
                  usageResolved: true,
                }
              : finishOutcome)
          }, {
            abortSignal: context.input.abortSignal,
            cancelOnAbort: source.cancel,
          })
          return "getReader" in result && typeof result.getReader === "function"
            ? toReadableAsyncIterableStream(value)
            : value
        }
        const value = withCapabilityCleanup(streamed.stream, async (outcome) => {
          const finishResult = await streamed.finishResult(result, !outcome.failed && outcome.completed === true)
          const finishOutcome = finishOutcomeFromCleanup(outcome, finishResult)
          return finishStreamAgentInvocation(context, lifecycle, finishResult, finishOutcome.status === "success"
            ? { ...finishOutcome, usage: streamed.finishUsage(), usageResolved: true }
            : finishOutcome, failureMessage, options.outputExtensions)
        }, {
          abortSignal: context.input.abortSignal,
          cancelOnAbort: source.cancel,
        })
        return "getReader" in result && typeof result.getReader === "function"
          ? toReadableAsyncIterableStream(value)
          : value
      }
      return stream
    }
    const finalized = await finalizeObject(result)
    if (!finalized.deferFinish) {
      await lifecycle.finish({ result: finalized.finishResult, status: "success", usage: finalized.finishUsage })
    }
    return finalized.value
  }
  catch (error) {
    return await lifecycle.fail({ error, result, status: "error" }, error, failureMessage)
  }
}

export async function materializeAgentStructuredOutput(
  result: unknown,
  abortSignal?: AbortSignal,
  onEvent?: AgentOutputEventObserver,
  output?: AgentOutputDefinition,
): Promise<unknown> {
  let streamResult = result
  const streamSources = new Map<AsyncIterable<unknown>, ReturnType<typeof cancellableAsyncIterableSource>>()
  if (!isAsyncIterable(streamResult)) {
    if (!streamResult || typeof streamResult !== "object") return result
    const descriptors: PropertyDescriptorMap = {}
    let hasStream = false
    try {
      for (const property of ["stream", "fullStream", "textStream"] as const) {
        let descriptor: PropertyDescriptor | undefined
        for (let owner: object | null = streamResult; owner && !descriptor; owner = Object.getPrototypeOf(owner))
          descriptor = Object.getOwnPropertyDescriptor(owner, property)
        if (!descriptor) continue
        if ("get" in descriptor && hasStream) continue
        const value = "get" in descriptor ? descriptor.get?.call(streamResult) : descriptor.value
        const source = isAsyncIterable(value)
          ? streamSources.get(value) ?? cancellableAsyncIterableSource(value)
          : undefined
        if (source) streamSources.set(value, source)
        descriptors[property] = {
          configurable: true,
          enumerable: descriptor.enumerable ?? false,
          value: source?.stream ?? value,
          writable: true,
        }
        if (source) hasStream = true
      }
    }
    catch (error) {
      await Promise.allSettled([...streamSources.values()].map(({ cancel }) => cancel(error)))
      throw error
    }
    if (!hasStream) return result
    streamResult = cloneWithPropertyDescriptors(streamResult, descriptors)
  }
  if (toAgentRunResult(streamResult).text !== undefined) {
    await Promise.allSettled([...streamSources.values()].map(({ cancel }) => cancel()))
    return result
  }
  let text = ""
  let usageRecord: Extract<StreamEvent, { type: "usage" }>["usageRecord"] | undefined
  const source = cancellableAsyncIterableSource(streamAgentOutputToEvents(streamResult))
  // SAFETY: source.stream yields StreamEvent items and withCapabilityCleanup preserves element types.
  const events = withCapabilityCleanup(source.stream, async (outcome) => {
    const cancellations = await Promise.allSettled([...streamSources.values()].map(({ cancel }) => cancel(outcome.failed ? outcome.error : undefined)))
    const rejected = cancellations.find((result): result is PromiseRejectedResult => result.status === "rejected")
    if (rejected) throw rejected.reason
  }, {
    abortSignal,
    cancelOnAbort: source.cancel,
  }) as AsyncIterable<StreamEvent>
  for await (const event of events) {
    onEvent?.(event)
    if (event.type === "error") {
      // SAFETY: streamAgentOutputToEvents attaches the original Error under agentStreamErrorSymbol on error events.
      const streamError = (event as typeof event & { [agentStreamErrorSymbol]?: Error & { text?: unknown } })[agentStreamErrorSymbol]
      const rejectedText = typeof streamError?.text === "string" ? streamError.text : text
      if (output && rejectedText !== undefined && streamError?.name === "AI_NoObjectGeneratedError") await validateAgentOutput(output, rejectedText)
      throw streamError ?? agentDiagnostics.AGENT_R0438({ message: event.error })
    }
    if (event.type === "text-delta" && (event.role ?? "assistant") === "assistant") text += event.text
    if (event.type === "usage") usageRecord = event.usageRecord
  }
  return resultWithUsageRecord(text, usageRecord)
}

export type AgentInvocationExecutionOptions =
  & (
    | { kind: "run", renderOutput: boolean }
    | { kind: "stream", output: "events" | "ui-message-stream" }
  )
  & {
    holdCapacity?: boolean
    onCapacityBypass?: () => void
    onFinish?: (outcome: AgentInvocationFinishOutcome) => void
    onSessionLog?: (path: string) => void
    tools?: AgentToolSet
    capabilities?: readonly AgentCapabilityDefinition[]
  }

export async function finishPreparedInvocationFailure<
  TRuntimeConfig extends AgentRuntimeConfig,
  CALL_OPTIONS,
>(
  preparedInvocation: AgentInvocationContext<TRuntimeConfig, CALL_OPTIONS>,
  error: unknown,
  waitForFinish: boolean,
): Promise<void> {
  const finishTask = finishAgentInvocation(preparedInvocation, { error, status: "error" })
  if (!waitForFinish) {
    registerAgentBackgroundTask(preparedInvocation.runtimeContext, finishTask)
    return
  }
  try {
    await finishTask
  }
  catch (finishError) {
    throw new AggregateError([error, finishError], "[vitehub] Agent capacity acquisition and finish lifecycle both failed.")
  }
}
