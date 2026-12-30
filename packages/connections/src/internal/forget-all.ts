/**
 * Removes everything that a store holds for its owner. A Connection that no Connection Definition names any more
 * has no provider to ask, so it is removed from the store only.
 */
import { connectionsErrorDiagnostics } from "../error-diagnostics.ts"
import { isConnectionError } from "../errors.ts"
import { isFederatedProvider } from "../federated.ts"
import { forgetChatgptHostId } from "./chatgpt-host.ts"

import type { ConnectionStore } from "../store.ts"
import type { ConnectionDefinition } from "../types.ts"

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

  const forgotten: Array<{ confirmed: boolean, name: string }> = []
  let failure: { error: unknown } | undefined
  for (const { name } of await removal.names()) {
    try {
      forgotten.push({ confirmed: await options.forget(name, await storedDefinition(name)), name })
    }
    catch (error) {
      failure ??= { error }
    }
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
