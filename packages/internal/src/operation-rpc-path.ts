/** Path of the operation RPC under the app. Dev servers and deployed apps serve `POST <path>/<operation name>` with the whocalls HTTP adapter. */
export const operationRpcPath = "/_vitehub/rpc"

/** The RPC base of a request path, such as `/app/_vitehub/rpc` for `/app/_vitehub/rpc/kv.get`, or `undefined` when the path calls no operation. */
export function operationRpcBase(pathname: string): string | undefined {
  const route = pathname.lastIndexOf(`${operationRpcPath}/`)
  if (route === -1) return undefined
  const name = pathname.slice(route + operationRpcPath.length + 1)
  return name && !name.includes("/") ? pathname.slice(0, route + operationRpcPath.length) : undefined
}

/**
 * Whether an operation call reached a ViteHub app that is older than the named operation paths. Such an app serves no
 * `/_vitehub/rpc/<operation>`, so its Console entry answers `404 CONSOLE_NOT_FOUND` without the `failure` of a Result.
 */
export async function isOutdatedOperationRpc(response: Response): Promise<boolean> {
  if (response.status !== 404 || !response.headers.get("content-type")?.includes("json")) return false
  const body: unknown = await response.clone().json().catch(() => undefined)
  return body instanceof Object && Reflect.get(body, "code") === "CONSOLE_NOT_FOUND" && !Reflect.has(body, "failure")
}
