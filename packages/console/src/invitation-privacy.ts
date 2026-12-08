/*
 * GitHub invitations keep the recipient email in storage so Auth can check it
 * on acceptance. Organization API responses show the GitHub login instead.
 */
import { APIError, createAuthMiddleware, getSessionFromCtx } from "better-auth/api"

import { isRecord } from "@vite-hub/internal/object"

import { isGitHubInvitationEmail } from "./accounts.ts"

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
    hooks: { before: [{
      matcher: ctx => ctx.path === "/organization/invite-member",
      handler: createAuthMiddleware(async (ctx) => {
        const body: unknown = ctx.body
        if (!isRecord(body) || typeof body.email !== "string") return
        if (isGitHubInvitationEmail(body.email.trim())) {
          throw new APIError("BAD_REQUEST", { code: "CONSOLE_INVITATION_INVALID", message: "This email address cannot accept an invitation." })
        }
        if (body.resend !== true) return
        const session = await getSessionFromCtx(ctx, { disableRefresh: true })
        if (!session) return
        const active: unknown = Reflect.get(session.session, "activeOrganizationId")
        const organizationId = body.organizationId || active
        if (typeof organizationId !== "string") return
        const pending = await ctx.context.adapter.findMany<{ id: string, expiresAt: Date }>({
          model: "invitation",
          where: [
            { field: "email", value: body.email.toLowerCase() },
            { field: "organizationId", value: organizationId },
            { field: "status", value: "pending" },
          ],
        })
        if (pending.some(row => invitationLogin(row.id) && new Date(row.expiresAt) > new Date())) {
          return { context: { body: { ...body, resend: false } } }
        }
      }),
    }], after: [{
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
