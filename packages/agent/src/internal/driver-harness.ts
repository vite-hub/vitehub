/**
 * Choose the transport for each Driver before inspection or startup.
 * Wrap native thread IDs in T3's v2 cursor shape for SQLite and rollback.
 * Only the compatibility adapter needs to know the embedded runtime's IDs.
 * The Agent registers cleanup as soon as a runtime exists, even if opening
 * the session then fails or times out.
 */
import { nativeCodex, type Harness, type Session } from "@vite-hub/harness"
import { createProviderRuntime, DEFAULT_PROVIDER_RUNTIME_MODELS, inspectProvider } from "@t3tools/provider-runtime"
import type { ProviderRuntime, ProviderUserInputAnswers, ThreadId } from "@t3tools/provider-runtime"
import type { AgentProviderUsageLimits } from "../types.ts"
import { parseCodexArgs } from "./codex-launch-args.ts"
import { codexLaunchArgsEnv, providerHarnessProfile, type ProviderHarness } from "./provider-profiles.ts"
import { providerNativeThreadId } from "./provider-session-cursor.ts"
import { subscribeToT3Events } from "./t3-events.ts"

interface Inspection {
  enabled: boolean
  installed: boolean
  status: string
  auth: { status: string }
  checkedAt: string
  message?: string
  usageLimits?: AgentProviderUsageLimits
  workspaceCapacity?: unknown
  modelCompatibility?: unknown
  models?: unknown
}

interface Launch {
  settings: Record<string, unknown>
  environment: Record<string, string | undefined>
  readCursor?: () => Promise<{ cursor: unknown } | undefined>
}

type DriverHarness = Harness<Launch, Inspection>

export function createDriverHarnessResolver(overrides: Partial<Record<ProviderHarness, DriverHarness>>) {
  return (driver: ProviderHarness, harness?: "native" | "t3") =>
    driver === "codex" && harness === "native" ? codex : overrides[driver] ?? t3Harness(driver)
}

export const driverHarness = createDriverHarnessResolver({})

function codexResumeCursor(threadId: string, nativeId: unknown) {
  const now = new Date().toISOString()
  return {
    version: 2,
    providerThread: {
      id: `provider-thread:provider:codex:native-thread:${nativeId}`, driver: "codex", providerInstanceId: "codex",
      providerSessionId: `provider-session:provider-instance:codex:thread:${threadId}:${crypto.randomUUID()}`, appThreadId: threadId, ownerNodeId: null,
      nativeThreadRef: { driver: "codex", nativeId, strength: "strong" },
      nativeConversationHeadRef: null, status: "idle", firstRunOrdinal: null, lastRunOrdinal: null,
      handoffIds: [], forkedFrom: null, createdAt: now, updatedAt: now,
    },
  }
}

function codexLaunch({ settings, environment }: Launch) {
  const { binaryPath, homePath, launchArgs } = settings
  const args = environment[codexLaunchArgsEnv]?.trim() || (typeof launchArgs === "string" ? launchArgs : "")
  return {
    command: typeof binaryPath === "string" && binaryPath.trim() ? binaryPath : "codex",
    args: parseCodexArgs(args).tokens,
    environment: typeof homePath === "string" && homePath.trim() ? { ...environment, CODEX_HOME: homePath } : environment,
  }
}

const codex: DriverHarness = {
  async inspect(options) {
    if (options.settings.shadowHomePath) return t3Harness("codex").inspect(options)
    try {
      return await nativeCodex.inspect({ ...codexLaunch(options), signal: options.signal })
    }
    catch (error) {
      options.signal?.throwIfAborted()
      return {
        enabled: true, installed: !(error instanceof Error && "code" in error && error.code === "ENOENT"),
        status: "error", auth: { status: "unknown" }, checkedAt: new Date().toISOString(),
        message: error instanceof Error ? error.message : "Codex inspection failed.",
      }
    }
  },
  async open(options) {
    if (options.settings.shadowHomePath) return t3Harness("codex").open(options)
    const session = await nativeCodex.open({
      ...options, ...codexLaunch(options), cursor: providerNativeThreadId(options.cursor),
      model: options.model ?? DEFAULT_PROVIDER_RUNTIME_MODELS.codex,
    })
    return { ...session, cursor: codexResumeCursor(options.threadId, session.cursor) }
  },
}

function t3Harness(driver: ProviderHarness): DriverHarness {
  const { runtimeKind: provider, usage } = providerHarnessProfile(driver)
  return {
    inspect: options => inspectProvider({ provider, ...options }),
    async open({ settings, environment, readCursor, signal, onConnect, mcp, cursor: resumeCursor, threadId: id, ...options }) {
      const runtime = await createProviderRuntime({
        provider, environment, cwd: options.cwd,
        ...(readCursor ? { sessionStore: {
          async delete() {},
          get: async () => (await readCursor())?.cursor,
          async set() {},
        } } : {}),
        ...(Object.keys(settings).length ? { settings } : {}),
      })
      onConnect(runtime)
      signal?.throwIfAborted()
      const server = await mcp?.()
      signal?.throwIfAborted()
      const events = subscribeToT3Events(runtime.events)
      // SAFETY: The Agent supplies a transport thread ID or a non-empty generated UUID.
      const threadId = id as ThreadId
      const session = await runtime.startSession({ ...options, mcp: server, resumeCursor, threadId })
      const requested = providerNativeThreadId(resumeCursor)
      let cursor = session.resumeCursor
      const connection: Session = {
        id: session.threadId,
        resumed: resumeCursor !== undefined && (requested === undefined || requested === providerNativeThreadId(cursor)),
        get cursor() { return cursor },
        capabilities: { steer: true },
        cwd: session.cwd,
        createdAt: session.createdAt,
        model: session.model,
        attachmentsDirectory: runtime.attachmentsDirectory,
        async close() {
          try {
            if (signal?.aborted) await runtime.stopSession(session.threadId)
          }
          finally {
            await runtime.close()
          }
        },
        async start({ text, attachments }) {
          const turn = await runtime.sendTurn({ threadId, input: text, attachments })
          if (turn.resumeCursor !== undefined) cursor = turn.resumeCursor
          return {
            id: turn.turnId,
            events: events(threadId, turn.turnId, usage === "cumulative-partitions"),
            interrupt: () => runtime.interruptTurn(threadId, turn.turnId),
            async steer(input) {
              const result = await runtime.sendTurn({ threadId, input })
              if (result.turnId === turn.turnId) return "accepted"
              await runtime.interruptTurn(threadId, result.turnId).catch(() => undefined)
              return "unsupported"
            },
            async respond(requestId, response) {
              // SAFETY: An answer echoes the runtime request ID from the turn's event stream.
              const request = requestId as Parameters<ProviderRuntime["respondToRequest"]>[1]
              if ("approved" in response) return runtime.respondToRequest(threadId, request, response.approved ? "accept" : "decline")
              // SAFETY: The Agent passes the provider's opaque answer object back to the same runtime.
              return runtime.respondToUserInput(threadId, request, response.answers as ProviderUserInputAnswers)
            },
          }
        },
      }
      onConnect(connection)
      return connection
    },
  }
}
