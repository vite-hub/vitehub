/**
 * Choose the transport for each Driver before inspection or startup.
 * The compatibility adapter keeps T3 IDs and steering semantics here.
 * The Agent registers cleanup as soon as a runtime exists, even if opening
 * the session then fails or times out.
 */
import type { Harness, Session } from "@vite-hub/harness"
import { createProviderRuntime, inspectProvider } from "@t3tools/provider-runtime"
import type { ProviderRuntime, ProviderUserInputAnswers, ThreadId } from "@t3tools/provider-runtime"
import type { AgentProviderUsageLimits } from "../types.ts"
import { providerHarnessProfile, type ProviderHarness } from "./provider-profiles.ts"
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
  return (driver: ProviderHarness) => overrides[driver] ?? t3Harness(driver)
}

export const driverHarness = createDriverHarnessResolver({})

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
