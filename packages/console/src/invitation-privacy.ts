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

function redactedInvitation(value: unknown) {
  if (!isRecord(value) || typeof value.id !== "string" || typeof value.email !== "string") return
  const login = invitationLogin(value.id)
  if (login) return { ...value, email: `@${login}` }
}

function publicInvitations(values: unknown[]) {
  return values.map(value => redactedInvitation(value) ?? value)
}

export function keepInvitationEmailPrivate(): BetterAuthPlugin {
  return {
    id: "console-invitation-privacy",
    hooks: { after: [{
      matcher: ctx => ctx.path?.startsWith("/organization/") ?? false,
      handler: createAuthMiddleware(async (ctx) => {
        const result: unknown = ctx.context.returned
        if (Array.isArray(result)) return ctx.json(publicInvitations(result))
        if (!isRecord(result)) return
        if (Array.isArray(result.invitations)) return ctx.json({ ...result, invitations: publicInvitations(result.invitations) })
        if (isRecord(result.invitation)) return ctx.json({ ...result, invitation: redactedInvitation(result.invitation) ?? result.invitation })
        const visible = redactedInvitation(result)
        if (visible) return ctx.json(visible)
      }),
    }] },
  }
}
