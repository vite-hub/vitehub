/**
 * The one call of the Console page to the operations of the Console server, `POST /api/operations/:name`. The ViteHub
 * MCP and the `vitehub` CLI call the same route, with the same rules. The browser session cookie signs the call.
 *
 * A failed call throws a `ConsoleRequestError` with the `code`, `why`, and `fix` of the whocalls failure that the route
 * returned. The page
 * never sends `confirm`: the caller sends it after the person agreed in a dialog.
 */
import { ConsoleRequestError, consoleNetworkError, consoleResponseError } from "./request"

import type { ConsoleOperationInput, ConsoleOperationName, ConsoleOperationOutput } from "@vite-hub/internal/console-operations"

export async function consoleOperation<Name extends ConsoleOperationName>(name: Name, input: ConsoleOperationInput<Name>, options: { signal?: AbortSignal } = {}): Promise<ConsoleOperationOutput<Name>> {
  let response: Response
  try {
    response = await fetch(`/api/operations/${encodeURIComponent(name)}`, {
      body: JSON.stringify(input),
      credentials: "same-origin",
      headers: { accept: "application/json", "content-type": "application/json" },
      method: "POST",
      ...(options.signal ? { signal: options.signal } : {}),
    })
  }
  catch (error) {
    if (error instanceof Error && error.name === "AbortError") throw error
    throw consoleNetworkError(error)
  }
  if (!response.ok) throw await consoleResponseError(response)
  const body: unknown = await response.json().catch(() => undefined)
  if (!(body instanceof Object) || Reflect.get(body, "ok") !== true) throw new ConsoleRequestError(502, `The Console answered ${name} with no result.`)
  // SAFETY: The Console route runs the operation of this name, and its handler returns the output type of the contract.
  return Reflect.get(body, "output") as ConsoleOperationOutput<Name>
}
