import { table } from "../envelope.ts"
import { callConsole, write } from "./call.ts"

import type { ConsoleAccessList } from "@vite-hub/internal/console-operations"
import type { ConsoleNamespaceDescriptions, ConsolePresenter, ConsolePresenters } from "./call.ts"

export const descriptions: ConsoleNamespaceDescriptions = {
  access: "Manage who can open a site and who can comment on it in the ViteHub Console. The phone link is not available in MCP. Needs `vitehub login`.",
}

function listText({ invites, sessions }: ConsoleAccessList): string {
  const people = sessions.length ? table([["session", "name", "kind", "grants", "expires"], ...sessions.map(session => [session.id, session.person.name, session.kind, session.grants.join(","), session.expiresAt])]) : "No browser has a pass."
  const open = invites.length ? table([["invite", "name", "grants", "expires"], ...invites.map(invite => [invite.id, invite.name, invite.grants.join(","), invite.expiresAt])]) : "No open invites."
  return `${people}\n\n${open}\n`
}

type RevokeName = "access.comments-revoke-access" | "access.comments-revoke-invite" | "access.site-revoke-invite"

const revoked = (name: RevokeName, what: string): ConsolePresenter => async (call) => {
  const result = await callConsole(call, name)
  return write(call, result, `Revoked the ${what}.\n`)
}

export const presenters: ConsolePresenters = {
  "access.comments-invite": async (call) => {
    const result = await callConsole(call, "access.comments-invite")
    return write(call, result, `Invited ${result.invite.name} to comment. The link opens once, until ${result.expiresAt}:\n${result.url}\n`)
  },
  "access.comments-list": async (call) => {
    const result = await callConsole(call, "access.comments-list")
    return write(call, result, listText(result))
  },
  "access.comments-revoke-access": revoked("access.comments-revoke-access", "comments pass"),
  "access.comments-revoke-invite": revoked("access.comments-revoke-invite", "invite"),
  "access.site-invite": async (call) => {
    const result = await callConsole(call, "access.site-invite")
    return write(call, result, `Invited ${result.invite.name}. The link opens once, until ${result.expiresAt}:\n${result.url}\n`)
  },
  "access.site-list": async (call) => {
    const result = await callConsole(call, "access.site-list")
    return write(call, result, listText(result))
  },
  "access.site-phone-link": async (call) => {
    const result = await callConsole(call, "access.site-phone-link")
    return write(call, result, `Open this link on the other device before ${result.expiresAt}. It works once:\n${result.url}\n`)
  },
  "access.site-revoke-invite": revoked("access.site-revoke-invite", "invite"),
  "access.site-revoke-session": async (call) => {
    const result = await callConsole(call, "access.site-revoke-session")
    return write(call, result, "Revoked the pass. The browser keeps access until its app cookie expires, up to 12 hours.\n")
  },
}
