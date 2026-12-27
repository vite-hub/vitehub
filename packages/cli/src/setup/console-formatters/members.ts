import { table } from "../envelope.ts"

import type { ConsoleInvitation, ConsoleMemberEntry } from "@vite-hub/internal/console-operations"
import type { ConsoleFormatters, ConsoleNamespaceDescriptions } from "./formatter.ts"

export const descriptions: ConsoleNamespaceDescriptions = {
  invitations: "Manage the invitations of a team in the ViteHub Console. You can list, create, resend, cancel, and accept them. The Console sends no email: give the invited person the link. Needs `vitehub login`.",
  members: "Manage the members of a team in the ViteHub Console. You can list them, change their role, apps, and Console sections, and remove them. Needs `vitehub login`.",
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
  return table([["id", "invitee", "role", "apps", "expires", "link"], ...invitations.map(item => [item.id, item.invitee, item.role, appsOf(item), item.expiresAt, item.link])])
}

export const formatters: ConsoleFormatters = {
  "invitations.accept": result => `Joined ${result.team.name} as ${result.member.role}${result.member.role === "member" ? `, with access to ${reachOf(result.member)}` : ""}.`,
  "invitations.cancel": result => `Canceled the invitation of ${result.invitation.invitee}.`,
  "invitations.create": result => `${result.created ? "Invited" : "Renewed the invitation of"} ${result.invitation.invitee} as ${result.invitation.role}${result.invitation.role === "member" ? ` for ${reachOf(result.invitation)}` : ""}.\n${result.next}`,
  "invitations.list": ({ invitations, team }) => invitations.length ? invitationRows(invitations) : `Team ${team.name} has no pending invitations. Run \`vitehub invitations create --email <address>\`.`,
  "invitations.mine": ({ invitations }) => invitations.length
    ? table([["id", "team", "role", "expires"], ...invitations.map(item => [item.id, item.teamName, item.role, item.expiresAt])])
    : "You have no pending invitations.",
  "invitations.resend": result => `Renewed the invitation of ${result.invitation.invitee}${result.invitation.role === "member" ? `, for ${reachOf(result.invitation)}` : ""}.\n${result.next}`,
  "members.list": ({ members }) => table([["id", "name", "email", "role", "apps"], ...members.map(item => [item.id, item.name, item.email ?? "", item.role, appsOf(item)])]),
  "members.remove": result => `Removed ${result.member.name} from the team.`,
  "members.update": ({ member }) => `${member.name} is now ${member.role}${member.role === "member" ? ` and reaches ${reachOf(member)}` : ""}.`,
}
