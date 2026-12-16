/**
 * The one call of the Console page to the operations of the Console server, `POST /api/operations/:name`. The ViteHub
 * MCP and the `vitehub` CLI call the same route, with the same rules. The browser session cookie signs the call.
 *
 * A failed call throws a `ConsoleRequestError` with the `code`, `why`, and `fix` of the whocalls failure that the route
 * returned. The page
 * never sends `confirm`: the caller sends it after the person agreed in a dialog.
 */
import { createClient } from "@vite-hub/internal/operation-rpc"

import { consoleFailureError, consoleNetworkError } from "./request"

import type { ConsoleOperationInput, ConsoleOperationName, ConsoleOperationOutput } from "@vite-hub/internal/console-operations"
import type { OperationRegistry } from "@vite-hub/internal/operations"

export async function consoleOperation<Name extends ConsoleOperationName>(name: Name, input: ConsoleOperationInput<Name>, options: { signal?: AbortSignal } = {}): Promise<ConsoleOperationOutput<Name>> {
  let answer: Response | undefined
  const client = createClient<OperationRegistry>({
    baseUrl: "/api/operations",
    fetch: async (url, init) => {
      try {
        const response = await fetch(url, { ...init, credentials: "same-origin" })
        answer = response.clone()
        return response
      }
      catch (error) {
        if (error instanceof Error && error.name === "AbortError") throw error
        throw consoleNetworkError(error)
      }
    },
  })
  const result = await client.call(name, input, options.signal ? { signal: options.signal } : {})
  // SAFETY: The Console route runs the operation of this name, and its handler returns the output type of the contract.
  if (result.ok) return result.output as ConsoleOperationOutput<Name>
  throw await consoleFailureError(result.failure, answer)
}
