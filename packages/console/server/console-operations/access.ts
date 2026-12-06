import { consoleSiteRoute } from "../utils/site-access.ts"
import { projectRouteAnswer } from "./route.ts"

import type { ConsoleOperationOutput } from "@vite-hub/internal/console-operations"
import type { ConsoleMember, ConsoleOperationGroup } from "./context.ts"

type Surface = "site" | "comments-access"

const path = (id: string, surface: Surface, rest = "") => `/api/projects/${encodeURIComponent(id)}/${surface}${rest}`

const run = (member: ConsoleMember, origin: string, route: string, init?: { method?: string, body?: unknown }) => projectRouteAnswer(consoleSiteRoute, member, origin, route, init)

export const accessHandlers: ConsoleOperationGroup<"access"> = {
  "access.site-list": async ({ id }, { member, origin }) =>
    // SAFETY: `GET /site` answers `{ sessions, invites, grants }`.
    await run(await member(), origin, path(id, "site")) as ConsoleOperationOutput<"access.site-list">,
  "access.site-invite": async ({ id, name, grants, expiresInDays, path: page }, { member, origin }) =>
    // SAFETY: `POST /site/invites` answers `{ url, expiresAt, invite }`.
    await run(await member(), origin, path(id, "site", "/invites"), { body: { name, grants, expiresInDays, path: page }, method: "POST" }) as ConsoleOperationOutput<"access.site-invite">,
  "access.site-revoke-invite": async ({ id, invite }, { member, origin }) =>
    // SAFETY: `DELETE /site/invites/:id` answers `{ revoked }`.
    await run(await member(), origin, path(id, "site", `/invites/${encodeURIComponent(invite)}`), { method: "DELETE" }) as ConsoleOperationOutput<"access.site-revoke-invite">,
  "access.site-revoke-session": async ({ id, session }, { member, origin }) =>
    // SAFETY: `DELETE /site/sessions/:id` answers `{ revoked, removedUser }`.
    await run(await member(), origin, path(id, "site", `/sessions/${encodeURIComponent(session)}`), { method: "DELETE" }) as ConsoleOperationOutput<"access.site-revoke-session">,
  "access.site-phone-link": async ({ id, path: page }, { member, origin }) =>
    // SAFETY: `POST /site/codes` answers `{ url, expiresAt }`.
    await run(await member(), origin, path(id, "site", "/codes"), { body: page === undefined ? {} : { path: page }, method: "POST" }) as ConsoleOperationOutput<"access.site-phone-link">,
  "access.comments-list": async ({ id }, { member, origin }) =>
    // SAFETY: `GET /comments-access` answers `{ sessions, invites, grants }`.
    await run(await member(), origin, path(id, "comments-access")) as ConsoleOperationOutput<"access.comments-list">,
  "access.comments-invite": async ({ id, name, grants, expiresInDays }, { member, origin }) =>
    // SAFETY: `POST /comments-access/invites` answers `{ url, expiresAt, invite }`.
    await run(await member(), origin, path(id, "comments-access", "/invites"), { body: { name, grants, expiresInDays }, method: "POST" }) as ConsoleOperationOutput<"access.comments-invite">,
  "access.comments-revoke-invite": async ({ id, invite }, { member, origin }) =>
    // SAFETY: `DELETE /comments-access/invites/:id` answers `{ revoked }`.
    await run(await member(), origin, path(id, "comments-access", `/invites/${encodeURIComponent(invite)}`), { method: "DELETE" }) as ConsoleOperationOutput<"access.comments-revoke-invite">,
  "access.comments-revoke-access": async ({ id, session }, { member, origin }) =>
    // SAFETY: `DELETE /comments-access/sessions/:id` answers `{ revoked }`.
    await run(await member(), origin, path(id, "comments-access", `/sessions/${encodeURIComponent(session)}`), { method: "DELETE" }) as ConsoleOperationOutput<"access.comments-revoke-access">,
}
