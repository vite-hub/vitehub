import generatedRegistry, { activityRetention as generatedActivityRetention, database as generatedDatabase, docs as generatedDocs } from "#vitehub/connections/registry"
import { getActiveCloudflareEnv } from "@vite-hub/internal/runtime/cloudflare-env"
import * as v from "valibot"

import { connectionsErrorDiagnostics } from "../error-diagnostics.ts"
import { connectionResult, isConnectionError } from "../errors.ts"
import { createConnectionsRuntime } from "../runtime.ts"

import type { ConnectionDefinitionName, ConnectionRegistryClient } from "../registry-types.ts"
import type { ConnectionRuntimeClient, ConnectionsRuntime, ConnectionsRuntimeOptions } from "../runtime.ts"
import type { ConnectionStore } from "../store.ts"
import { connectionNameSchema } from "../types.ts"
import type { ConnectionClient, ConnectionFetchInit, ConnectionStatus, UseConnectionOptions } from "../types.ts"

let discoveredRegistry = generatedRegistry
let activityRetention = generatedActivityRetention
let database = generatedDatabase
let docs = generatedDocs
let runtime: ConnectionsRuntime | undefined
let defaultRuntime: ConnectionsRuntime | undefined

/** Replace the Connections runtime, for example with a custom store in tests. Pass `undefined` to reset it. */
export function setConnectionsRuntimeConfig(options: ConnectionsRuntimeOptions | undefined): void {
  runtime = options ? createConnectionsRuntime(options) : undefined
  defaultRuntime = undefined
}

/**
 * Hands the generated registry to this package. Node loads the package without Vite in `vite dev`, so
 * `#vitehub/connections/registry` resolves to the empty fallback, and the `vite dev` Nitro plugin calls this at
 * startup and after each reload.
 */
export function installConnectionsRegistry(module: typeof import("#vitehub/connections/registry")): void {
  discoveredRegistry = module.default
  activityRetention = module.activityRetention
  database = module.database
  docs = module.docs
  defaultRuntime = undefined
}

function decodeKey(value: string): Uint8Array {
  if (/^[a-f0-9]{64}$/i.test(value)) return Uint8Array.from(value.match(/../g)!, byte => Number.parseInt(byte, 16))
  try {
    return Uint8Array.from(atob(value.replace(/-/g, "+").replace(/_/g, "/")), character => character.charCodeAt(0))
  }
  catch {
    return new Uint8Array()
  }
}

function readVariable(name: "VITEHUB_CONNECTIONS_KEY" | "VITEHUB_CONNECTIONS_KEYS"): string | undefined {
  const processEnv = v.safeParse(v.object({ process: v.optional(v.object({ env: v.optional(v.record(v.string(), v.optional(v.string()))) })) }), globalThis)
  const cloudflareValue = v.safeParse(v.string(), getActiveCloudflareEnv()?.[name])
  return (processEnv.success ? processEnv.output.process?.env?.[name] : undefined) ?? (cloudflareValue.success ? cloudflareValue.output : undefined)
}

function readEncryptionKeys(): Uint8Array[] {
  const values = [...(readVariable("VITEHUB_CONNECTIONS_KEYS")?.split(",") ?? []), readVariable("VITEHUB_CONNECTIONS_KEY") ?? ""]
    .map(value => value.trim())
    .filter(Boolean)
  const keys = [...new Set(values)].map(decodeKey)
  if (!keys.length) {
    throw connectionsErrorDiagnostics.CONNECTIONS_NOT_CONFIGURED({ missing: "key" })
  }
  if (keys.some(key => key.byteLength !== 32)) {
    throw connectionsErrorDiagnostics.CONNECTIONS_NOT_CONFIGURED({ missing: "invalid-key" })
  }
  return keys
}

async function defaultStore(): Promise<ConnectionStore> {
  if (!database) {
    throw connectionsErrorDiagnostics.CONNECTIONS_NOT_CONFIGURED({ missing: "database" })
  }
  const encryptionKeys = readEncryptionKeys()
  const { createDatabaseConnectionStore } = await import("../store.ts")
  return createDatabaseConnectionStore({ activityRetention, db: await database(), encryptionKeys })
}

/** The active Connections runtime. */
export function getConnectionsRuntime(): ConnectionsRuntime {
  return runtime ?? (defaultRuntime ??= createConnectionsRuntime({ definitions: discoveredRegistry, docs, store: defaultStore }))
}

function methodProxy(client: Pick<ConnectionRuntimeClient, "call">, path: string): unknown {
  const call = (input?: unknown, options?: { signal?: AbortSignal }) => connectionResult(() => client.call(path, input, options))
  return new Proxy(call, {
    get(_target, property) {
      const key = v.safeParse(v.string(), property)
      if (!key.success || key.output === "then" || key.output === "toJSON") return undefined
      return methodProxy(client, `${path}.${key.output}`)
    },
  })
}

async function connectionStatus(name: string): Promise<ConnectionStatus> {
  try {
    return (await getConnectionsRuntime().inspect(name)).status
  }
  catch (error) {
    if (isConnectionError(error, ["CONNECTIONS_NOT_CONFIGURED", "CONNECTIONS_NOT_FOUND"])) return "disconnected"
    throw error
  }
}

/**
 * Use a Connection. The client calls provider API methods with the stored token,
 * applies the Connection access policy, and records activity.
 * Each method and `fetch()` return `[error, data]`. Config errors, for example an unknown name, throw.
 */
export function useConnection<const TName extends ConnectionDefinitionName, const TDryRun extends boolean = false>(name: TName, options?: Omit<UseConnectionOptions, "dryRun"> & { dryRun?: TDryRun }): ConnectionRegistryClient<TName, TDryRun>
export function useConnection<TName extends string>(name: string extends TName ? TName : never, options?: UseConnectionOptions): ConnectionClient
export function useConnection(name: string, options: UseConnectionOptions = {}): ConnectionClient {
  const parsedName = v.safeParse(connectionNameSchema, name)
  if (!parsedName.success) throw connectionsErrorDiagnostics.CONNECTIONS_INVALID_NAME({ problem: "use-connection" })
  name = parsedName.output
  let client: ConnectionRuntimeClient | undefined
  const resolveClient = () => (client ??= getConnectionsRuntime().client(name, options))
  // SAFETY: The get trap supplies fetch and every dynamic API method required by ConnectionClient.
  return new Proxy({ name } as ConnectionClient, {
    get(target, property) {
      if (property === "name") return target.name
      if (property === "fetch") return (input: string | URL, init?: ConnectionFetchInit) => connectionResult(() => resolveClient().fetch(input, init))
      if (property === "status") return () => connectionResult(() => connectionStatus(name))
      const key = v.safeParse(v.string(), property)
      if (!key.success || key.output === "then" || key.output === "toJSON") return undefined
      return methodProxy({
        call: (action, input, callOptions) => resolveClient().call(action, input, callOptions),
      }, key.output)
    },
  })
}
