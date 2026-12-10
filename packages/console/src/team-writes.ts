import { APIError } from "better-auth"
import { createAuthMiddleware } from "better-auth/api"

import type { BetterAuthPlugin } from "better-auth"

const allowed = new Set([
  "/organization/set-active",
  "/organization/list",
  "/organization/get-full-organization",
  "/organization/list-members",
  "/organization/get-active-member",
  "/organization/get-active-member-role",
  "/organization/get-invitation",
  "/organization/list-invitations",
  "/organization/list-user-invitations",
  "/organization/reject-invitation",
  "/organization/has-permission",
])

/**
 * Refuses every endpoint of better-auth's organization plugin except the reads and `set-active`. Teams, members and
 * invitations change only through the operations of the Console (`/api/operations/:name`), which keep the rules that
 * the endpoints do not know, such as the refusal to delete a team with apps or a personal team.
 */
export function refuseConsoleTeamWrites(): BetterAuthPlugin {
  return {
    id: "console-team-writes",
    hooks: { before: [{
      matcher: ctx => Boolean(ctx.path?.startsWith("/organization/")) && !allowed.has(ctx.path!),
      handler: createAuthMiddleware(async () => {
        throw new APIError("FORBIDDEN", { code: "CONSOLE_TEAM_WRITE_REFUSED", message: "Change teams, members and invitations through the Console operations, such as teams.update." })
      }),
    }] },
  }
}
