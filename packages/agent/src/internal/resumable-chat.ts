import { invariant } from "@vite-hub/internal/invariant"
import { agentDiagnostics } from "../agent-diagnostics.ts"
import { createSharedChatStreams } from "./resumable-chat-shared.ts"
import { agentChatSubmissionIdHeader } from "./routes.ts"

interface ResumableChatConfig<TContext> {
  owner: (context: TContext) => string | Promise<string>
  scope: "process" | "shared"
  ttlMs?: number
}

interface ResumableChatProcessConfig<TContext> extends ResumableChatConfig<TContext> {
  scope: "process"
}

interface ResumableChatProcessIdentity {
  agentName: string
  channelId: string
  chatId: string
}

export interface ResumableChatProcessCompletion {
  messageId?: string
  runId?: string
  submissionId?: string
  waitUntil: (promise: Promise<unknown>) => void
}

interface ResumableChatProcessRun {
  abort: AbortController
  bufferTruncated: boolean
  bufferedBytes: number
  chunks: Uint8Array[]
  cleanup?: ReturnType<typeof setTimeout>
  done: boolean
  failed: boolean
  hasBody: boolean
  headers: Headers
  invocationKey: string
  latestKey: string
  reader?: ReadableStreamDefaultReader<Uint8Array>
  ready: Promise<void>
  removed: boolean
  resolveReady: () => void
  setupError?: unknown
  setupFailed: boolean
  setupSettled: boolean
  status: number
  statusText: string
  subscribers: Set<ReadableStreamDefaultController<Uint8Array>>
  terminalError?: unknown
}

export interface ResumableChatClaim {
  sharedId?: string
  kind: "claimed"
  signal?: AbortSignal
  complete(response: Response, completion: ResumableChatProcessCompletion): Response | Promise<Response>
  fail(error: unknown): void | Promise<void>
}

export interface ResumableChatProcessClaim extends ResumableChatClaim {
  complete(response: Response, completion: ResumableChatProcessCompletion): Response
  fail(error: unknown): void
}

interface ResumableChatExistingClaim {
  kind: "existing"
  response: Promise<Response>
}

export type ResumableChatClaimResult =
  | ResumableChatClaim
  | ResumableChatExistingClaim

type ResumableChatProcessClaimResult =
  | ResumableChatProcessClaim
  | ResumableChatExistingClaim

export interface ResumableChatSession {
  claim(invocationId: string): ResumableChatClaimResult | Promise<ResumableChatClaimResult>
  latest(): Promise<Response | undefined>
  stop(invocationId: string): Promise<void>
}

interface ResumableChatProcessSession extends ResumableChatSession {
  claim(invocationId: string): ResumableChatProcessClaimResult
}

export interface ResumableChatCustody<TContext> {
  session(context: TContext, identity: ResumableChatProcessIdentity): Promise<ResumableChatSession>
}

export interface ResumableChatProcessCustody<TContext> extends ResumableChatCustody<TContext> {
  /** Resolves one process-local session. Claims and bytes never cross this factory instance. */
  session(
    context: TContext,
    identity: ResumableChatProcessIdentity,
  ): Promise<ResumableChatProcessSession>
}

const resumableChatDefaultTtlMs = 10 * 60 * 1000
const resumableChatDiscoveryAttempts = 30
const resumableChatDiscoveryIntervalMs = 100
const resumableChatMaxBufferedBytes = 16 * 1024 * 1024
const resumableChatCancellationReason = "Cancelled by the web chat client."

function resumableChatKey(...parts: string[]): string {
  return JSON.stringify(parts)
}

function resumableChatTtlMs(config: { ttlMs?: number } | undefined): number {
  return typeof config?.ttlMs === "number" && config.ttlMs > 0 ? config.ttlMs : resumableChatDefaultTtlMs
}

async function resumableChatLatestKey<TContext>(
  config: ResumableChatConfig<TContext>,
  context: TContext,
  identity: ResumableChatProcessIdentity,
  scopes: readonly string[],
): Promise<string> {
  if (!config || typeof config !== "object" || typeof config.owner !== "function") {
    throw agentDiagnostics.AGENT_R0569({ message: "[vitehub] Resumable web chat requires route.resumable.owner()." })
  }
  if (!scopes.includes(config.scope)) {
    throw agentDiagnostics.AGENT_R0570({ message: '[vitehub] Resumable web chat requires route.resumable.scope to be "process" or "shared". Streams with "process" do not survive process replacement or cross-instance routing.' })
  }
  const owner = await config.owner(context)
  if (typeof owner !== "string" || !owner.trim()) {
    throw agentDiagnostics.AGENT_R0571({ message: "[vitehub] Resumable web chat owner must be a non-empty string." })
  }
  return resumableChatKey(identity.agentName, identity.channelId, owner.trim(), identity.chatId)
}

function resumableChatResponse(run: ResumableChatProcessRun): Response {
  if (!run.hasBody) {
    return new Response(null, {
      headers: run.headers,
      status: run.status,
      statusText: run.statusText,
    })
  }
  let subscriber: ReadableStreamDefaultController<Uint8Array> | undefined
  return new Response(
    new ReadableStream<Uint8Array>({
      start(controller) {
        for (const chunk of run.chunks) controller.enqueue(chunk)
        if (run.failed) controller.error(run.terminalError)
        else if (run.done) controller.close()
        else {
          subscriber = controller
          run.subscribers.add(controller)
        }
      },
      cancel() {
        if (subscriber) run.subscribers.delete(subscriber)
      },
    }),
    {
      headers: run.headers,
      status: run.status,
      statusText: run.statusText,
    },
  )
}

function closeResumableChatRun(run: ResumableChatProcessRun, failed = false, error?: unknown): void {
  if (run.done) return
  run.done = true
  run.failed = failed
  run.terminalError = error
  for (const subscriber of run.subscribers) {
    if (failed) subscriber.error(error)
    else subscriber.close()
  }
  run.subscribers.clear()
}

function createResumableChatRun(latestKey: string, invocationKey: string): ResumableChatProcessRun {
  let resolveReady!: () => void
  const ready = new Promise<void>((resolve) => {
    resolveReady = resolve
  })
  return {
    abort: new AbortController(),
    bufferTruncated: false,
    bufferedBytes: 0,
    chunks: [],
    done: false,
    failed: false,
    hasBody: false,
    headers: new Headers(),
    invocationKey,
    latestKey,
    ready,
    removed: false,
    resolveReady,
    setupFailed: false,
    setupSettled: false,
    status: 200,
    statusText: "",
    subscribers: new Set(),
  }
}

async function waitForResumableChatRun(
  runs: Map<string, ResumableChatProcessRun>,
  key: string,
): Promise<ResumableChatProcessRun | undefined> {
  for (let attempt = 0; attempt < resumableChatDiscoveryAttempts; attempt++) {
    const run = runs.get(key)
    if (run) return run
    await new Promise<void>(resolve => setTimeout(resolve, resumableChatDiscoveryIntervalMs))
  }
}

async function readyResumableChatResponse(run: ResumableChatProcessRun): Promise<Response> {
  await run.ready
  if (run.setupFailed) throw run.setupError
  if (run.bufferTruncated) return new Response(null, { status: 410 })
  return resumableChatResponse(run)
}

/**
 * Owns resumable Chat streams in one generated route process. The returned custody does not
 * provide durability across process replacement or routing to another handler instance.
 */
export function createResumableChatProcessCustody<TContext>(
  config: ResumableChatProcessConfig<TContext>,
): ResumableChatProcessCustody<TContext> {
  const invocationRuns = new Map<string, ResumableChatProcessRun>()
  const latestRuns = new Map<string, ResumableChatProcessRun>()

  const ttlMs = resumableChatTtlMs(config)

  function removeRun(run: ResumableChatProcessRun): void {
    if (run.removed) return
    run.removed = true
    if (run.cleanup) clearTimeout(run.cleanup)
    if (invocationRuns.get(run.invocationKey) === run) invocationRuns.delete(run.invocationKey)
    if (latestRuns.get(run.latestKey) === run) latestRuns.delete(run.latestKey)
  }

  function scheduleCleanup(run: ResumableChatProcessRun): void {
    if (run.removed || run.cleanup) return
    run.cleanup = setTimeout(() => removeRun(run), ttlMs)
    run.cleanup.unref?.()
  }

  async function consumeRun(run: ResumableChatProcessRun): Promise<void> {
    try {
      while (!run.done) {
        const chunk = await run.reader!.read()
        if (chunk.done) break
        const value = chunk.value.slice()
        if (!run.bufferTruncated && run.bufferedBytes + value.byteLength <= resumableChatMaxBufferedBytes) {
          run.chunks.push(value)
          run.bufferedBytes += value.byteLength
        } else {
          run.bufferTruncated = true
          run.chunks.length = 0
        }
        for (const subscriber of run.subscribers) subscriber.enqueue(value)
      }
      closeResumableChatRun(run)
    } catch (error) {
      closeResumableChatRun(run, true, error)
    } finally {
      scheduleCleanup(run)
    }
  }

  function claimedRun(run: ResumableChatProcessRun): ResumableChatProcessClaim {
    return {
      kind: "claimed",
      signal: run.abort.signal,
      complete(response, completion) {
        if (run.abort.signal.aborted) {
          void response.body?.cancel(run.abort.signal.reason).catch(() => undefined)
          return new Response(null, { status: 204 })
        }
        invariant(!run.setupSettled, "the web chat route calls complete() once, before it settles the Resumable Chat claim in another way")
        const headers = new Headers(response.headers)
        headers.set("x-vitehub-message-id", completion.messageId || "")
        headers.set("x-vitehub-run-id", completion.runId || "")
        if (completion.submissionId) headers.set(agentChatSubmissionIdHeader, completion.submissionId)
        headers.delete("content-length")
        run.headers = headers
        run.status = response.status
        run.statusText = response.statusText
        run.hasBody = Boolean(response.body)
        run.reader = response.body?.getReader()
        if (!run.reader) {
          run.setupSettled = true
          run.resolveReady()
          closeResumableChatRun(run)
          scheduleCleanup(run)
        } else {
          const consume = consumeRun(run)
          try {
            completion.waitUntil(consume)
            run.setupSettled = true
            run.resolveReady()
          } catch (error) {
            run.setupSettled = true
            run.setupFailed = true
            run.setupError = error
            run.resolveReady()
            removeRun(run)
            void run.reader.cancel(error).catch(() => {})
            throw error
          }
        }
        return resumableChatResponse(run)
      },
      fail(error) {
        if (run.setupSettled) return
        run.setupSettled = true
        run.setupFailed = true
        run.setupError = error
        run.resolveReady()
        removeRun(run)
      },
    }
  }

  return {
    async session(context, identity) {
      const latestKey = await resumableChatLatestKey(config, context, identity, ["process"])

      return {
        claim(invocationId) {
          const invocationKey = resumableChatKey(latestKey, invocationId)
          const existing = invocationRuns.get(invocationKey)
          if (existing) {
            return { kind: "existing", response: readyResumableChatResponse(existing) }
          }
          const run = createResumableChatRun(latestKey, invocationKey)
          invocationRuns.set(invocationKey, run)
          latestRuns.set(latestKey, run)
          return claimedRun(run)
        },
        async latest() {
          const run = latestRuns.get(latestKey) || await waitForResumableChatRun(latestRuns, latestKey)
          return run ? await readyResumableChatResponse(run) : undefined
        },
        async stop(invocationId) {
          const run = invocationRuns.get(resumableChatKey(latestKey, invocationId))
          if (!run) return
          removeRun(run)
          closeResumableChatRun(run)
          if (!run.setupSettled) {
            run.status = 204
            run.setupSettled = true
            run.resolveReady()
          }
          run.abort.abort(resumableChatCancellationReason)
          void run.reader?.cancel(resumableChatCancellationReason).catch(() => undefined)
        },
      }
    },
  }
}

/**
 * Owns resumable Chat streams by `config.scope`. `"process"` keeps them in this route process. `"shared"` keeps them in
 * the database of the Agent journal, so another process can resume them.
 */
export function createResumableChatCustody<TContext>(
  config: ResumableChatConfig<TContext>,
  options: { journal: () => unknown },
): ResumableChatCustody<TContext> {
  if (config?.scope !== "shared") {
    // SAFETY: The process custody rejects every scope but "process" when a session starts.
    return createResumableChatProcessCustody(config as ResumableChatProcessConfig<TContext>)
  }
  const shared = createSharedChatStreams({ journal: options.journal, ttlMs: resumableChatTtlMs(config) })
  return {
    async session(context, identity) {
      return await shared.session(await resumableChatLatestKey(config, context, identity, ["process", "shared"]))
    },
  }
}
