import { table } from "../envelope.ts"
import { callConsole, write } from "./call.ts"

import type { ConsoleInvitation, ConsoleMemberEntry } from "@vite-hub/internal/console-operations"
import type { ConsoleNamespaceDescriptions, ConsolePresenters } from "./call.ts"

export const descriptions: ConsoleNamespaceDescriptions = {
  invitations: "List, create, resend, cancel, and accept the invitations of a team in the ViteHub Console. The Console sends no email: give the invited person the link. Needs `vitehub login`.",
  members: "List the members of a team in the ViteHub Console, change their role, apps, and Console sections, and remove them. Needs `vitehub login`.",
}

type Access = Pick<ConsoleMemberEntry, "access" | "projectIds" | "projectSections">

function appsOf(member: Access): string {
  if (!member.projectIds) return member.access === "read" ? "all, read only" : "all"
  if (!member.projectIds.length) return "none"
  return member.projectIds.map((id) => {
    const sections = member.projectSections?.[id]
    return sections ? `${id} [${sections.join(" ")}]` : id
  }).join(", ")
}

function reachOf(member: Access): string {
  if (!member.projectIds) return member.access === "read" ? "every app of the team, read only" : "every app of the team, to change"
  const count = member.projectIds.length
  return count ? `${count} app${count === 1 ? "" : "s"} of the team: ${appsOf(member)}` : "no app of the team"
}

function invitationRows(invitations: readonly ConsoleInvitation[]): string {
  return `${table([["id", "invitee", "role", "apps", "expires", "link"], ...invitations.map(item => [item.id, item.invitee, item.role, appsOf(item), item.expiresAt, item.link])])}\n`
}

export const presenters: ConsolePresenters = {
  "invitations.accept": async (call) => {
    const result = await callConsole(call, "invitations.accept")
    return write(call, result, `Joined ${result.team.name} as ${result.member.role}${result.member.role === "member" ? `, with access to ${reachOf(result.member)}` : ""}.\n`)
  },
  "invitations.cancel": async (call) => {
    const result = await callConsole(call, "invitations.cancel")
    return write(call, result, `Canceled the invitation of ${result.invitation.invitee}.\n`)
  },
  "invitations.create": async (call) => {
    const result = await callConsole(call, "invitations.create")
    return write(call, result, `${result.created ? "Invited" : "Renewed the invitation of"} ${result.invitation.invitee} as ${result.invitation.role}${result.invitation.role === "member" ? ` for ${reachOf(result.invitation)}` : ""}.\n${result.next}\n`)
  },
  "invitations.list": async (call) => {
    const { invitations, team } = await callConsole(call, "invitations.list")
    return write(call, { invitations, team }, invitations.length ? invitationRows(invitations) : `Team ${team.name} has no pending invitations. Run \`vitehub invitations create --email <address>\`.\n`)
  },
  "invitations.mine": async (call) => {
    const { invitations } = await callConsole(call, "invitations.mine")
    return write(call, { invitations }, invitations.length
      ? `${table([["id", "team", "role", "expires"], ...invitations.map(item => [item.id, item.teamName, item.role, item.expiresAt])])}\n`
      : "You have no pending invitations.\n")
  },
  "invitations.resend": async (call) => {
    const result = await callConsole(call, "invitations.resend")
    return write(call, result, `Renewed the invitation of ${result.invitation.invitee}${result.invitation.role === "member" ? `, for ${reachOf(result.invitation)}` : ""}.\n${result.next}\n`)
  },
  "members.list": async (call) => {
    const { members, team } = await callConsole(call, "members.list")
    return write(call, { members, team }, `${table([["id", "name", "email", "role", "apps"], ...members.map(item => [item.id, item.name, item.email ?? "", item.role, appsOf(item)])])}\n`)
  },
  "members.remove": async (call) => {
    const result = await callConsole(call, "members.remove")
    return write(call, result, `Removed ${result.member.name} from the team.\n`)
  },
  "members.update": async (call) => {
    const { member } = await callConsole(call, "members.update")
    return write(call, { member }, `${member.name} is now ${member.role}${member.role === "member" ? ` and reaches ${reachOf(member)}` : ""}.\n`)
  },
}
