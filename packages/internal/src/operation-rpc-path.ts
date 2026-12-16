/** Path of the operation RPC under the app. Dev servers and deployed apps serve `POST <path>/<operation name>` with the whocalls HTTP adapter. */
export const operationRpcPath = "/_vitehub/rpc"

/** The RPC base of a request path, such as `/app/_vitehub/rpc` for `/app/_vitehub/rpc/kv.get`, or `undefined` when the path calls no operation. */
export function operationRpcBase(pathname: string): string | undefined {
  const route = pathname.lastIndexOf(`${operationRpcPath}/`)
  if (route === -1) return undefined
  const name = pathname.slice(route + operationRpcPath.length + 1)
  return name && !name.includes("/") ? pathname.slice(0, route + operationRpcPath.length) : undefined
}
