/**
 * Operations `access.*`: who can open a site, and who can comment on it. `access.site-*` act on the Site access of an
 * app. `access.comments-*` act on the guests of the Hosted Comments of an app or a site. Each operation runs the route
 * that the Console page runs, so its permission rules are the same: the app's own Site access policy for a site, and
 * owners and admins of the team for comments guests.
 */
import * as v from "valibot"

import { confirmInput, defineConsoleOperation, teamInput } from "./define.ts"

/** A browser with a pass. */
export interface ConsoleAccessSession {
  id: string
  kind: "member" | "guest"
  person: { id: string, name: string, email?: string, image?: string }
  grants: string[]
  device: string
  createdAt: string
  lastSeenAt: string
  expiresAt: string
}

/** A guest invite that nobody opened yet. */
export interface ConsoleAccessInvite {
  id: string
  name: string
  grants: string[]
  path: string
  expiresAt: string
  createdBy: { id: string, name: string }
}

/** A role that an invite can give. */
export interface ConsoleAccessGrant {
  id: string
  label: string
  description?: string
  membersOnly?: true
}

export type ConsoleAccessList = { sessions: ConsoleAccessSession[], invites: ConsoleAccessInvite[], grants: ConsoleAccessGrant[] }

export type ConsoleAccessLink = { url: string, expiresAt: string }

const appId = v.pipe(v.string(), v.description("The app id from list_apps"))
const itemId = (what: string) => v.pipe(v.string(), v.description(`The id of the ${what} from the list`))
const guestInput = {
  team: teamInput,
  id: appId,
  name: v.pipe(v.string(), v.description("The name of the guest, 1 to 64 characters. It is the author of their comments.")),
  grants: v.pipe(v.array(v.string()), v.description("The roles to give, from the grants of the list, such as comments-write. Guests never get the console role.")),
  expiresInDays: v.optional(v.pipe(v.number(), v.description("How long the invite lasts: 1, 7, or 30 days. Defaults to 7."))),
}

export const accessSiteList = defineConsoleOperation<ConsoleAccessList>()({
  name: "access.site-list",
  kind: "read",
  description: "List who can open the site of an app: the browsers with a pass (sessions), the guest invites that nobody opened yet, and the roles (grants) that an invite can give. The app's own Site access policy decides what you see and give.",
  input: v.object({ team: teamInput, id: appId }),
  mcp: { name: "list_site_access", title: "List site access", idempotent: true },
  cli: { namespace: "access", command: "site-list", positional: ["id"] },
})

export const accessSiteInvite = defineConsoleOperation<ConsoleAccessLink & { invite: ConsoleAccessInvite }>()({
  name: "access.site-invite",
  kind: "write",
  description: "Invite a guest to open the site of an app with the roles that you give. The answer has the invite link, which the guest opens once. Only a person whom the app's Site access policy lets write can invite.",
  input: v.object({ ...guestInput, path: v.optional(v.pipe(v.string(), v.description("The page that the guest opens first, such as /runs/42. Defaults to /."))) }),
  mcp: { name: "invite_site_guest", title: "Invite a site guest" },
  cli: { namespace: "access", command: "site-invite", positional: ["id", "name"] },
})

export const accessSiteRevokeInvite = defineConsoleOperation<{ revoked: boolean }>()({
  name: "access.site-revoke-invite",
  kind: "destructive",
  description: "Revoke a guest invite of a site that nobody opened yet. The link stops working. Ask the user first.",
  input: v.object({ team: teamInput, id: appId, invite: itemId("invite"), confirm: v.optional(confirmInput) }),
  mcp: { name: "revoke_site_invite", title: "Revoke a site invite", idempotent: true },
  cli: { namespace: "access", command: "site-revoke-invite", positional: ["id", "invite"] },
})

export const accessSiteRevokeSession = defineConsoleOperation<{ revoked: boolean, removedUser?: boolean }>()({
  name: "access.site-revoke-session",
  kind: "destructive",
  description: "Stop the Console from renewing this browser's Site access. The browser keeps access until its app cookie expires, up to 12 hours. Ask the user first.",
  input: v.object({ team: teamInput, id: appId, session: itemId("session"), confirm: v.optional(confirmInput) }),
  mcp: { name: "revoke_site_session", title: "Revoke a site session", idempotent: true },
  cli: { namespace: "access", command: "site-revoke-session", positional: ["id", "session"] },
})

export const accessSitePhoneLink = defineConsoleOperation<ConsoleAccessLink>()({
  name: "access.site-phone-link",
  kind: "write",
  description: "Make a short-lived, single-use link that signs you in to the site of an app on another device, such as a phone. Open the link, or show it as a QR code, on that device within ten minutes.",
  input: v.object({ team: teamInput, id: appId, path: v.optional(v.pipe(v.string(), v.description("The page to open, such as /runs/42. Defaults to /."))) }),
  mcp: false,
  reason: "The link signs in as you. Keep it out of the model's context and logs. Create it in the Console or with `vitehub access site-phone-link`.",
  cli: { namespace: "access", command: "site-phone-link", positional: ["id"] },
})

export const accessCommentsList = defineConsoleOperation<ConsoleAccessList>()({
  name: "access.comments-list",
  kind: "read",
  description: "List who can comment on an app or a site: the browsers with a comments pass (sessions), the guest invites that nobody opened yet, and the roles (grants) that an invite can give.",
  input: v.object({ team: teamInput, id: appId }),
  mcp: { name: "list_comments_access", title: "List comments access", idempotent: true },
  cli: { namespace: "access", command: "comments-list", positional: ["id"] },
})

export const accessCommentsInvite = defineConsoleOperation<ConsoleAccessLink & { invite: ConsoleAccessInvite }>()({
  name: "access.comments-invite",
  kind: "write",
  description: "Invite a guest to comment on an app or a site with the roles that you give. The answer has the invite link, which the guest opens once. Only owners and admins of the team invite.",
  input: v.object(guestInput),
  mcp: { name: "invite_comments_guest", title: "Invite a comments guest" },
  cli: { namespace: "access", command: "comments-invite", positional: ["id", "name"] },
})

export const accessCommentsRevokeInvite = defineConsoleOperation<{ revoked: boolean }>()({
  name: "access.comments-revoke-invite",
  kind: "destructive",
  description: "Revoke a comments guest invite that nobody opened yet. The link stops working. Only owners and admins of the team revoke. Ask the user first.",
  input: v.object({ team: teamInput, id: appId, invite: itemId("invite"), confirm: v.optional(confirmInput) }),
  mcp: { name: "revoke_comments_invite", title: "Revoke a comments invite", idempotent: true },
  cli: { namespace: "access", command: "comments-revoke-invite", positional: ["id", "invite"] },
})

export const accessCommentsRevokeAccess = defineConsoleOperation<{ revoked: boolean }>()({
  name: "access.comments-revoke-access",
  kind: "destructive",
  description: "Revoke the comments pass of a browser. That browser can no longer comment. Only owners and admins of the team revoke. Ask the user first.",
  input: v.object({ team: teamInput, id: appId, session: itemId("session"), confirm: v.optional(confirmInput) }),
  mcp: { name: "revoke_comments_access", title: "Revoke comments access", idempotent: true },
  cli: { namespace: "access", command: "comments-revoke-access", positional: ["id", "session"] },
})

export const accessOperations = [
  accessSiteList,
  accessSiteInvite,
  accessSiteRevokeInvite,
  accessSiteRevokeSession,
  accessSitePhoneLink,
  accessCommentsList,
  accessCommentsInvite,
  accessCommentsRevokeInvite,
  accessCommentsRevokeAccess,
] as const
