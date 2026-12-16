/**
 * The operation RPC of an app: `POST <app>/_vitehub/rpc/<operation name>`, served by the whocalls HTTP handler and
 * called with the whocalls client. Packages that do not depend on whocalls import both from here.
 */
export { isOutdatedOperationRpc, operationRpcBase, operationRpcPath } from "./operation-rpc-path.ts"
export { createClient } from "whocalls/client"
export { createHttpHandler } from "whocalls/http"
