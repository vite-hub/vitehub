import { findAccessPolicyPlugin } from "./access-policy.ts"

import type { AuthContext } from "better-auth"

/** Whether the resolved Auth context applies `VITEHUB_MEMBERS`. */
export function hasAuthMembers(context: Pick<AuthContext, "options">): boolean {
  return Boolean(findAccessPolicyPlugin(context.options.plugins)?.members)
}

export { browserSession } from "./browser-session.ts"
export {
  AbilityError,
  aggregateAuthEvents,
  authMiddleware,
  can,
  checkAuthMember,
  checkCaller,
  createAuthHandler,
  default,
  getAuthConsoleForRequest,
  getAuthEvents,
  handleAuth,
  listAuthEvents,
  requireAbility,
  requireAuth,
  requireAuthorization,
  requireCaller,
  signOut,
  useAuth,
  withAnonymousAuthorization,
  withAuth,
  withAuthorization,
} from "./internal/server.ts"
export type { AbilityErrorData, AuthEventReadErrorCode } from "./internal/server.ts"
export type { AuthCaller, AuthCallerError, AuthCallerErrorCode, AuthCallerResult, AuthCallerUser } from "./caller.ts"
export type { AuthMemberErrorCode } from "./members.ts"
export type { McpTokenInvalidData, McpTokenInvalidError, McpTokenInvalidReason } from "./mcp-token.ts"
