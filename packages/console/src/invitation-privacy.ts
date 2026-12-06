/*
 * GitHub invitations keep the recipient email in storage so Auth can check it
 * on acceptance. Organization API responses show the GitHub login instead.
 */
import { createAuthMiddleware } from "better-auth/api"

import { isRecord } from "@vite-hub/internal/object"

import type { BetterAuthPlugin } from "better-auth"

export function invitationLogin(id: string): string | undefined {
  return /^gh\.([a-z\d-]+)\./u.exec(id)?.[1]
}

function publicInvitation(value: unknown): unknown {
  if (!isRecord(value) || typeof value.id !== "string" || typeof value.email !== "string") return value
  const login = invitationLogin(value.id)
  return login ? { ...value, email: `@${login}` } : value
}

export function keepInvitationEmailPrivate(): BetterAuthPlugin {
  return {
    id: "console-invitation-privacy",
    hooks: { after: [{
      matcher: ctx => ctx.path?.startsWith("/organization/") ?? false,
      handler: createAuthMiddleware(async (ctx) => {
        const result: unknown = ctx.context.returned
        if (Array.isArray(result)) return ctx.json(result.map(publicInvitation))
        if (!isRecord(result)) return
        if (Array.isArray(result.invitations)) return ctx.json({ ...result, invitations: result.invitations.map(publicInvitation) })
        if (isRecord(result.invitation)) return ctx.json({ ...result, invitation: publicInvitation(result.invitation) })
        const visible = publicInvitation(result)
        if (visible !== result) return ctx.json(visible)
      }),
    }] },
  }
}
