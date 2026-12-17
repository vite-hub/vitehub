/** Operations `members.*` and `invitations.*`: the members of a team and its invitations. */
import * as v from "valibot"

import { consoleCallerSectionPattern, consoleCallerSectionsLimit } from "../console-signature.ts"
import { confirmInput, defineConsoleOperation, teamInput } from "./define.ts"

/**
 * The Console sections that a member reaches in some apps, by app id: a section id such as `site`, or `<section>:read` to
 * only read it, or `content:edit` for drafts. Each app keeps its own rules: a list can only take sections away. An app with no entry keeps the sections
 * that the app gives a member.
 */
export type ConsoleProjectSections = Record<string, string[]>

/**
 * What a member does in the apps of a team. `read` reads every app and every section and changes nothing: the default for
 * a member. `write` changes every app, also apps linked later. `apps` reaches only the apps in `projectIds`. Owners and
 * admins always have `write`.
 */
export type ConsoleMemberAccess = "read" | "write" | "apps"

/** A member of a team. */
export interface ConsoleMemberEntry {
  id: string
  userId: string
  name: string
  /** `null` for an account that signed up with a passkey and has no email address. */
  email: string | null
  image: string | null
  role: string
  access: ConsoleMemberAccess
  /** The apps of the team that the member may reach, or `null` for every app. Only `access` `apps` has a list. */
  projectIds: string[] | null
  /** The sections that the member reaches in some apps of `projectIds`. Only a member with a list of apps can have it. */
  projectSections?: ConsoleProjectSections
  createdAt: string
}

/** An invitation to a team. `link` is the page where the invited person accepts it. */
export interface ConsoleInvitation {
  id: string
  teamId: string
  /** The invited email, or `@login` for an invitation made from a GitHub login: the Console never shows the email behind a login. */
  invitee: string
  role: string
  status: string
  expiresAt: string
  link: string
  /** What the person does in the apps of the team after accepting. */
  access: ConsoleMemberAccess
  /** The apps of the team that the person reaches after accepting, or `null` for every app. */
  projectIds: string[] | null
  /** The sections that the person reaches in some apps of `projectIds` after accepting. */
  projectSections?: ConsoleProjectSections
}

/** An invitation of the signed-in person, with the name of its team. */
export interface ConsoleMyInvitation extends ConsoleInvitation {
  teamName: string
}

const memberId = v.pipe(v.string(), v.description("The member id from list_members. It is not the user id."))
const invitationId = v.pipe(v.string(), v.description("The invitation id from list_invitations"))
const teamRole = v.picklist(["owner", "admin", "member"])
const sectionList = v.pipe(
  v.array(v.pipe(v.string(), v.regex(consoleCallerSectionPattern))),
  v.minLength(1),
  v.maxLength(consoleCallerSectionsLimit),
)
const memberAccess = v.pipe(
  v.picklist(["read", "write"]),
  v.description("read: the member reads every app and every section of the team and changes nothing. write: the member changes every app, also apps linked later. Do not pass it with a list in projectIds. write is only for the role member."),
)
const projectSections = v.pipe(
  v.record(v.string(), sectionList),
  v.description("The Console sections that the member reaches, by app id, such as { \"<app id>\": [\"comments:read\", \"site\"] }. A section id gives the section, and <section>:read only reads it. Use content:edit to edit drafts without publishing or scheduling changes. For Comments this also limits the toolbar on the site. Use comments:read to view threads or comments for full access. The site section manages guest invites separately. Each app must be in projectIds. An app without an entry keeps what the app gives a member. The app's own rules still apply: a list only takes sections away. An empty object removes every limit. Only for the role member."),
)

export const membersList = defineConsoleOperation<{ members: ConsoleMemberEntry[], team: { id: string, name: string, role: string } }>()({
  name: "members.list",
  kind: "read",
  description: "List the members of a team, each with the member id that update_member and remove_member take, the name, the email, the role (owner, admin, or member), access (read: reads every app and changes nothing; write: changes every app; apps: only the apps in projectIds), and projectIds: the apps that the member may reach, or null for every app. Any member of the team may list. Pass team (see list_teams) to choose the team.",
  input: v.object({ team: teamInput }),
  mcp: { tool: "list_members", title: "List members" },
  idempotent: true,
})

export const membersUpdate = defineConsoleOperation<{ member: ConsoleMemberEntry }>()({
  name: "members.update",
  kind: "write",
  description: "Change the role of a member of a team, or the apps that the member may reach. Pass role, access, projectIds, projectSections, or a combination. Only owners and admins may do it. Only an owner can make a member an owner, or change an owner. A team always keeps one owner, so the last owner cannot be demoted. access read lets a member with the role member read every app and change nothing, and access write lets the member change every app, also apps linked later. projectIds limits the member to those apps of the team (see list_apps); an empty list gives no app, and null is the same as access read. A new app is not in the list until you add it. Owners and admins always change every app, so a new role of admin or owner removes the access of the member. projectSections limits the Console sections of the member in some of those apps; without it, the apps that stay in the list keep their sections.",
  input: v.object({
    team: teamInput,
    id: memberId,
    role: v.optional(v.pipe(teamRole, v.description("The new role: owner, admin, or member"))),
    access: v.optional(memberAccess),
    projectIds: v.optional(v.pipe(v.nullable(v.array(v.string())), v.description("The ids of the apps of the team that the member may reach. An empty list gives no app, and null reads every app. Only for the role member."))),
    projectSections: v.optional(projectSections),
  }),
  oauthScope: "teams:write",
  mcp: { tool: "update_member", title: "Change a member's role or apps" },
  idempotent: true,
  cli: { positional: ["id"] },
  report: output => `Updated the member ${output.member.name ?? output.member.id}.`,
})

export const membersRemove = defineConsoleOperation<{ removed: string, member: ConsoleMemberEntry }>()({
  name: "members.remove",
  kind: "destructive",
  description: "Remove a member from a team. Only owners and admins may remove. Only an owner can remove an owner, and the last owner cannot be removed. The person loses access to the apps of the team at once.",
  input: v.object({ team: teamInput, id: memberId, confirm: v.optional(confirmInput) }),
  oauthScope: "teams:write",
  mcp: { tool: "remove_member", title: "Remove a member" },
  idempotent: true,
  cli: { positional: ["id"] },
  report: output => `Removed the member ${output.member.name ?? output.removed} from the team.`,
})

export const invitationsList = defineConsoleOperation<{ invitations: ConsoleInvitation[], team: { id: string, name: string, role: string } }>()({
  name: "invitations.list",
  kind: "read",
  description: "List the pending invitations of a team, each with its id, invitee (an email, or @login when it was made from a GitHub login), role, access (read, write, or apps), projectIds (the apps that the person will reach, or null for every app), expiry, and the link that the invited person opens to accept. Only owners and admins may list.",
  input: v.object({ team: teamInput, includeExpired: v.optional(v.pipe(v.boolean(), v.description("Include expired invitations that can still be renewed"))) }),
  mcp: { tool: "list_invitations", title: "List invitations" },
  idempotent: true,
})

export const invitationsCreate = defineConsoleOperation<{ invitation: ConsoleInvitation, created: boolean, next: string }>()({
  name: "invitations.create",
  kind: "write",
  description: "Invite a person to a team. Pass the email of the person, or github, the GitHub login of any existing GitHub account. The invitation is bound to the GitHub id of that login and shows only @login. If the account is not linked to the Console yet, GitHub sign-in must be configured. The invitation then waits until the person signs in with that GitHub account. A login that GitHub does not know fails. Only owners and admins may invite, and only an owner can invite an owner. The Console sends no email for an invitation: give the invited person the link of the answer. If the email already has a pending invitation, the call returns it with a new expiry. A new member reads every app and changes nothing, unless you pass access write (changes every app, also apps linked later) or projectIds. projectIds limits the new member to those apps of the team (see list_apps), for the role member only; an empty list gives no app. A renewal with access or projectIds replaces the access of the pending invitation, and a renewal without them keeps it. projectSections limits the Console sections of the new member in some of those apps, and follows the same renewal rules.",
  input: v.object({
    team: teamInput,
    email: v.optional(v.pipe(v.string(), v.description("The email address of the person to invite. Pass email or github, not both."))),
    github: v.optional(v.pipe(v.string(), v.description("The GitHub login of the person, such as octocat. Pass email or github, not both."))),
    role: v.optional(v.pipe(teamRole, v.description("The role of the new member: member (default), admin, or owner")), "member"),
    access: v.optional(memberAccess),
    projectIds: v.optional(v.pipe(v.nullable(v.array(v.string())), v.description("The ids of the apps of the team that the new member may reach. An empty list gives no app, and null or no value reads every app. Only for the role member."))),
    projectSections: v.optional(projectSections),
  }),
  oauthScope: "teams:write",
  mcp: { tool: "invite_member", title: "Invite a person to a team" },
  report: output => output.created ? `Invited ${output.invitation.invitee} to the team.` : `${output.invitation.invitee} already has an invitation to the team.`,
})

export const invitationsResend = defineConsoleOperation<{ invitation: ConsoleInvitation, next: string }>()({
  name: "invitations.resend",
  kind: "write",
  description: "Give a pending invitation a new expiry, and return its link to send again. The Console sends no email. Only owners and admins may resend, and only an owner can resend an invitation for the owner role.",
  input: v.object({ team: teamInput, id: invitationId }),
  oauthScope: "teams:write",
  mcp: { tool: "resend_invitation", title: "Resend an invitation" },
  idempotent: true,
  cli: { positional: ["id"] },
  report: output => `Sent the invitation ${output.invitation.id} again.`,
})

export const invitationsCancel = defineConsoleOperation<{ canceled: string, invitation: ConsoleInvitation }>()({
  name: "invitations.cancel",
  kind: "destructive",
  description: "Cancel a pending invitation of a team. Its link stops working. Only owners and admins may cancel.",
  input: v.object({ team: teamInput, id: invitationId, confirm: v.optional(confirmInput) }),
  oauthScope: "teams:write",
  mcp: { tool: "cancel_invitation", title: "Cancel an invitation" },
  idempotent: true,
  cli: { positional: ["id"] },
  report: output => `Canceled the invitation ${output.canceled}.`,
})

export const invitationsMine = defineConsoleOperation<{ invitations: ConsoleMyInvitation[] }>()({
  name: "invitations.mine",
  kind: "read",
  description: "List the pending invitations that were sent to the email of your Console account, each with the team name and the id that accept_invitation takes.",
  input: v.object({}),
  mcp: { tool: "list_my_invitations", title: "List my invitations" },
  idempotent: true,
})

export const invitationsAccept = defineConsoleOperation<{ invitation: ConsoleInvitation, member: ConsoleMemberEntry, team: { id: string, name: string } }>()({
  name: "invitations.accept",
  kind: "write",
  description: "Accept an invitation that was sent to the email of your Console account, and join its team. The invitation id is the last part of its link, /invite/<id>, or comes from list_my_invitations.",
  input: v.object({ id: invitationId }),
  oauthScope: "teams:write",
  mcp: { tool: "accept_invitation", title: "Accept an invitation" },
  additive: true,
  cli: { positional: ["id"] },
  report: output => `Joined the team ${output.team.name}.`,
})

export const membersOperations = [membersList, membersUpdate, membersRemove, invitationsList, invitationsCreate, invitationsResend, invitationsCancel, invitationsMine, invitationsAccept] as const
