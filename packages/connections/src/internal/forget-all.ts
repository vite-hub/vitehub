/**
 * Removes everything that a store holds for its owner. A Connection that no Connection Definition names any more
 * has no provider to ask, so it is removed from the store only.
 */
import { mapWithLimit } from "@vite-hub/internal/concurrency"

import { connectionsErrorDiagnostics } from "../error-diagnostics.ts"
import { isConnectionError } from "../errors.ts"
import { isFederatedProvider } from "../federated.ts"
import { forgetChatgptHostId } from "./chatgpt-host.ts"

import type { ConnectionStore } from "../store.ts"
import type { ConnectionDefinition } from "../types.ts"

const FORGET_ALL_CONCURRENCY = 5

export async function forgetAll(connections: ConnectionStore, options: {
  definition: (name: string) => Promise<ConnectionDefinition>
  forget: (name: string, definition: ConnectionDefinition | undefined) => Promise<boolean>
}): Promise<Array<{ confirmed: boolean, name: string }>> {
  const { removal, secrets } = connections
  if (!removal?.clear || !removal.names) throw connectionsErrorDiagnostics.CONNECTIONS_NOT_CONFIGURED({ missing: "removal" })

  async function storedDefinition(name: string): Promise<ConnectionDefinition | undefined> {
    try {
      const definition = await options.definition(name)
      return isFederatedProvider(definition.provider) ? undefined : definition
    }
    catch (error) {
      if (isConnectionError(error, ["CONNECTIONS_INVALID_REQUEST", "CONNECTIONS_NOT_FOUND"])) return undefined
      throw error
    }
  }

  const entries = await removal.names()
  const outcomes = await mapWithLimit(entries, FORGET_ALL_CONCURRENCY, async ({ name }) => {
    try {
      return { confirmed: await options.forget(name, await storedDefinition(name)), name, ok: true as const }
    }
    catch (error) {
      return { error, ok: false as const }
    }
  })
  const forgotten: Array<{ confirmed: boolean, name: string }> = []
  let failure: { error: unknown } | undefined
  for (const outcome of outcomes) {
    if (outcome.ok) forgotten.push({ confirmed: outcome.confirmed, name: outcome.name })
    else failure ??= { error: outcome.error }
  }
  if (failure) throw failure.error
  const names = removal.names
  const assertEmpty = async () => {
    if ((await names()).some(({ emptied }) => !emptied)) throw connectionsErrorDiagnostics.CONNECTIONS_STATE_CONFLICT({ problem: "revocation" })
  }
  await assertEmpty()
  await removal.clear()
  forgetChatgptHostId(secrets)
  await assertEmpty()
  return forgotten
}
