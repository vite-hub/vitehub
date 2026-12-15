import { getAuthConsoleForRequest } from "@vite-hub/auth/server"
import type { ConsoleAuthorizeContext } from "../console/auth-types.ts"
import { isVerifiedConsoleOwner } from "./console/owner.ts"

export * from "@vite-hub/auth/server"
export { default } from "@vite-hub/auth/server"

/** In console.authorize, check whether this signed owner can open Auth for first admin setup. */
export async function canAppointFirstAdmin(context: ConsoleAuthorizeContext): Promise<boolean> {
  if (context.via !== "console" || !context.user.email || !isVerifiedConsoleOwner(context.team?.role, context.user.emailVerified)) return false
  const api = getAuthConsoleForRequest(context.request, undefined, {
    actor: { email: context.user.email, canAppointFirstAdmin: true },
  })
  const [error, allowed] = await api.canAppointFirstAdmin(context.request)
  return !error && allowed
}
