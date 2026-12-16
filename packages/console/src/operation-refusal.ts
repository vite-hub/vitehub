/**
 * The refusal of one operation call that the Console makes before the operation runs, such as a missing session, a
 * spent forward budget, or a project that cannot be reached. It is a whocalls `Result` with the HTTP status of the
 * failure, so the Console page, the CLI, and agent tools read it like the failure of the operation itself.
 *
 * Invariants: the answer has `ok: false`, the operation name of the call, and `failure.status` equal to the HTTP
 * status. `changed` is `no`, unless the Console cannot know whether the app ran the call.
 */
import type { Failure, Result } from "whocalls"

export interface OperationRefusalInit {
  changed?: "no" | "unknown"
  headers?: ResponseInit["headers"]
}

/** The name of the operation that a call path calls, such as `kv.get` for `/p/1/_vitehub/rpc/kv.get?x=1`. */
export function operationOfPath(path: string): string {
  return new URL(path, "https://console.invalid").pathname.split("/").at(-1) ?? ""
}

export function operationRefusal(operation: string, failure: Failure & { status: number }, init: OperationRefusalInit = {}): Response {
  const headers = new Headers(init.headers)
  headers.set("cache-control", "no-store")
  const result: Result = { changed: init.changed ?? "no", durationMs: 0, failure, ok: false, operation }
  return Response.json(result, { headers, status: failure.status })
}

/**
 * Answer a Console problem, `{ ok: false, code, message, fix?, docs? }`, as the refusal of `operation`, with its status
 * and headers. Any other response, such as the refusal of the auth guard, stays as it is.
 */
export async function operationRefusalOf(operation: string, response: Response): Promise<Response> {
  if (response.ok || !response.headers.get("content-type")?.includes("json")) return response
  const body: unknown = await response.clone().json().catch(() => undefined)
  const field = (name: string): string | undefined => {
    const value: unknown = body instanceof Object ? Reflect.get(body, name) : undefined
    return typeof value === "string" && value ? value : undefined
  }
  const code = field("code")
  if (!code || Reflect.get(Object(body), "ok") !== false) return response
  const fix = field("fix")
  const docs = field("docs")
  const headers = new Headers(response.headers)
  headers.delete("content-length")
  headers.delete("content-type")
  return operationRefusal(operation, { code, why: field("message") ?? `The Console answered ${response.status}.`, ...(fix ? { fix } : {}), ...(docs ? { docs } : {}), status: response.status }, { headers })
}
