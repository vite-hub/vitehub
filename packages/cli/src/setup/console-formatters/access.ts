import { table } from "../envelope.ts"

import type { ConsoleAccessList } from "@vite-hub/internal/console-operations"
import type { ConsoleFormatters, ConsoleNamespaceDescriptions } from "./formatter.ts"

export const descriptions: ConsoleNamespaceDescriptions = {
  access: "Manage who can open a site and who can comment on it in the ViteHub Console. The phone link is not available in MCP. Needs `vitehub login`.",
}

function listText({ invites, sessions }: ConsoleAccessList): string {
  const people = sessions.length ? table([["session", "name", "kind", "grants", "expires"], ...sessions.map(session => [session.id, session.person.name, session.kind, session.grants.join(","), session.expiresAt])]) : "No browser has a pass."
  const open = invites.length ? table([["invite", "name", "grants", "expires"], ...invites.map(invite => [invite.id, invite.name, invite.grants.join(","), invite.expiresAt])]) : "No open invites."
  return `${people}\n\n${open}`
}

export const formatters: ConsoleFormatters = {
  "access.comments-invite": result => `Invited ${result.invite.name} to comment. The link opens once, until ${result.expiresAt}:\n${result.url}`,
  "access.comments-list": listText,
  "access.comments-revoke-access": () => "Revoked the comments pass.",
  "access.comments-revoke-invite": () => "Revoked the invite.",
  "access.site-invite": result => `Invited ${result.invite.name}. The link opens once, until ${result.expiresAt}:\n${result.url}`,
  "access.site-list": listText,
  "access.site-phone-link": result => `Open this link on the other device before ${result.expiresAt}. It works once:\n${result.url}`,
  "access.site-revoke-invite": () => "Revoked the invite.",
  "access.site-revoke-session": () => "Revoked the pass. The browser keeps access until its app cookie expires, up to 12 hours.",
}
