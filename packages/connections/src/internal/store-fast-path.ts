/*
 * Internal fast-path registration between DatabaseConnectionStore and ConnectionsRuntime.
 * Entries are keyed by the original store method closures so custom stores, wrappers, mocks,
 * and spies fall back to the standard public requireConnected + bridge.use path without
 * adding properties to public objects.
 */
import type { EnvActor } from "@vite-hub/env/bridge"
import type { ConnectionStore } from "../store.ts"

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

interface RegisteredConnectedUse {
  readonly accessAppend: ConnectionStore["access"]["append"]
  readonly bridgeUse: ConnectionStore["bridge"]["use"]
  readonly run: ConnectedUse
  readonly secretsRead: ConnectionStore["secrets"]["read"]
  readonly stateGet: ConnectionStore["state"]["get"]
}

const connectedUses = new WeakMap<ConnectionStore, RegisteredConnectedUse>()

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
