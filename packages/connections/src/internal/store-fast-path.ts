/**
 * Internal fast-path registration between DatabaseConnectionStore, ConnectionsRuntime, and HTTP routes.
 * Entries are keyed by original method closures so custom stores, wrappers, mocks, and spies fall back
 * to public methods without adding properties to public objects.
 */
import type { EnvActor } from "@vite-hub/env/bridge"
import type { ConnectionsRuntime } from "../runtime.ts"
import type { ConnectionStore } from "../store.ts"
import type { ConnectionApproval, ConnectionApprovalStatus } from "../types.ts"

export interface ConnectedUseInput<T> {
  readonly actor: EnvActor
  readonly apiKey?: boolean
  readonly invocationId?: string
  readonly name: string
  readonly operation: string
  readonly run: (secret: { readonly revision: string, readonly value: string }) => Promise<T>
  readonly traceId?: string
}

export type ConnectedUseResult<T> =
  | { readonly handled: false }
  | { readonly handled: true, readonly value: T }

export type ConnectedUse = <T>(input: ConnectedUseInput<T>) => Promise<ConnectedUseResult<T>>

export type ConnectionApprovalSummary = Omit<ConnectionApproval, "input">

export interface ConnectionApprovalSummaryPage {
  approvals: ConnectionApprovalSummary[]
  nextCursor?: string
}

export type ApprovalSummariesList = (input: { before?: string, name?: string, status?: ConnectionApprovalStatus }) => Promise<ConnectionApprovalSummaryPage>

interface RegisteredConnectedUse {
  readonly accessAppend: ConnectionStore["access"]["append"]
  readonly bridgeUse: ConnectionStore["bridge"]["use"]
  readonly run: ConnectedUse
  readonly secretsRead: ConnectionStore["secrets"]["read"]
  readonly stateGet: ConnectionStore["state"]["get"]
}

interface RegisteredApprovalSummaries {
  readonly list: ConnectionStore["approvals"]["list"]
  readonly run: ApprovalSummariesList
}

interface RegisteredRuntimeApprovalSummaries {
  readonly approvals: ConnectionsRuntime["approvals"]
  readonly run: ApprovalSummariesList
}

const connectedUses = new WeakMap<ConnectionStore, RegisteredConnectedUse>()
const storeApprovalSummaries = new WeakMap<ConnectionStore, RegisteredApprovalSummaries>()
const runtimeApprovalSummaries = new WeakMap<ConnectionsRuntime, RegisteredRuntimeApprovalSummaries>()

export function registerConnectedUse(store: ConnectionStore, entry: RegisteredConnectedUse): void {
  connectedUses.set(store, entry)
}

export function lookupConnectedUse(store: ConnectionStore): ConnectedUse | undefined {
  const entry = connectedUses.get(store)
  if (
    !entry
    || store.state.get !== entry.stateGet
    || store.bridge.use !== entry.bridgeUse
    || store.access.append !== entry.accessAppend
    || store.secrets.read !== entry.secretsRead
  ) {
    return undefined
  }
  return entry.run
}

export function hasCustomSecretsRead(store: ConnectionStore): boolean {
  const entry = connectedUses.get(store)
  return entry !== undefined && store.secrets.read !== entry.secretsRead
}

export function registerApprovalSummaries(store: ConnectionStore, entry: RegisteredApprovalSummaries): void {
  storeApprovalSummaries.set(store, entry)
}

export function lookupApprovalSummaries(store: ConnectionStore): ApprovalSummariesList | undefined {
  const entry = storeApprovalSummaries.get(store)
  if (!entry || store.approvals.list !== entry.list) return undefined
  return entry.run
}

export function registerRuntimeApprovalSummaries(
  runtime: ConnectionsRuntime,
  options: {
    readonly approvals: ConnectionsRuntime["approvals"]
    readonly getStore: () => Promise<ConnectionStore>
    readonly isoNow: () => string
    readonly legacyTool: Parameters<ConnectionStore["approvals"]["recover"]>[1]
  },
): void {
  runtimeApprovalSummaries.set(runtime, {
    approvals: options.approvals,
    async run(input = {}) {
      const connections = await options.getStore()
      await connections.approvals.recover(options.isoNow(), options.legacyTool)
      const fastList = lookupApprovalSummaries(connections)
      if (fastList) return await fastList(input)
      const page = await connections.approvals.list(input)
      return { ...page, approvals: page.approvals.map(({ input: _input, ...summary }) => summary) }
    },
  })
}

export function lookupRuntimeApprovalSummaries(runtime: ConnectionsRuntime): ApprovalSummariesList | undefined {
  const entry = runtimeApprovalSummaries.get(runtime)
  if (!entry || runtime.approvals !== entry.approvals) return undefined
  return entry.run
}
