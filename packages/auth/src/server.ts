import { isVerifiedConsoleOwner, type ConsoleCaller } from "@vite-hub/internal/console-signature"
import { getAuthConsoleForRequest } from "./internal/server.ts"
import { findAccessPolicyPlugin } from "./access-policy.ts"

import type { AuthContext } from "better-auth"

/** Whether the resolved Auth context applies `VITEHUB_MEMBERS`. */
export function hasAuthMembers(context: Pick<AuthContext, "options">): boolean {
  return Boolean(findAccessPolicyPlugin(context.options.plugins)?.members)
}

/** In console.authorize, check whether this signed owner can open Auth for first admin setup. */
export async function canAppointFirstAdmin(context: { request: Request } & (ConsoleCaller | { via?: "agent" })): Promise<boolean> {
  if (context.via !== "console" || !context.user.email || !isVerifiedConsoleOwner(context.team?.role, context.user.emailVerified)) return false
  const api = getAuthConsoleForRequest(context.request, undefined, {
    actor: { email: context.user.email, canAppointFirstAdmin: true },
  })
  const [error, allowed] = await api.canAppointFirstAdmin(context.request)
  return !error && allowed
}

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
