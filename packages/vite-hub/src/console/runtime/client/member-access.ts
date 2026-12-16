/**
 * The app access of a team member or a pending invitation on the Members page: every app to read, every app to write,
 * or only the apps in `projectIds`, and in some of them the Console sections (`projectSections`). A section entry
 * is a section id for full use, `<section>:read` for reads, or `content:edit` for drafts. The app's own rules stay the maximum: these limits
 * only take access away. Only the role `member` has limits; owners and admins write every app.
 */
import { consoleSectionDetails, isConsoleBuiltinSectionId } from "../sections"

/** The apps and the section limits of a member, as `members.update` and `invitations.create` take them. */
export interface ConsoleMemberAccess {
  /** The listed apps, or `null` for every app of the team. */
  projectIds: string[] | null
  projectSections: Record<string, string[]>
  /** Set with `projectIds` `null` when the member changes every app. Without it, the member only reads them. */
  write?: true
}

/** What a member may do in one section of one app: nothing, read, edit drafts, or everything that the app gives. */
export type ConsoleSectionMode = "off" | "read" | "edit" | "full"

/** An app of the team, as the access editor shows it. A Hosted Comments app has no key and only has Comments. */
export interface ConsoleAccessApp {
  id: string
  name: string
  hosted: boolean
}

/** What an app tells the access editor about section limits. An empty list means no limits are supported. */
export interface ConsoleAccessReport {
  sections: string[]
  supportedSectionLimits?: string[]
}

const readSuffix = ":read"

/** The default access of a member: read every app. */
export function readEveryApp(): ConsoleMemberAccess {
  return { projectIds: null, projectSections: {} }
}

/** The access of an answer of `members.list` or `invitations.list`. */
export function memberAccessOf(entry: { access: "read" | "write" | "apps", projectIds: string[] | null, projectSections?: Record<string, string[]> }): ConsoleMemberAccess {
  return { projectIds: entry.projectIds ? [...entry.projectIds] : null, projectSections: Object.fromEntries(Object.entries(entry.projectSections ?? {}).map(([id, list]) => [id, [...list]])), ...(entry.access === "write" ? { write: true } : {}) }
}

export function sectionModeOf(list: readonly string[], section: string): ConsoleSectionMode {
  if (list.includes(`${section}${readSuffix}`)) return "read"
  if (section === "content" && list.includes("content:edit")) return "edit"
  return list.includes(section) ? "full" : "off"
}

/** The section ids that a list names, without the access suffix, in list order. */
export function sectionIdsOf(list: readonly string[]): string[] {
  return [...new Set(list.map(entry => entry.split(":")[0]!))]
}

export function sectionLimit(section: string, mode: Exclude<ConsoleSectionMode, "off">): string {
  return mode === "full" ? section : `${section}:${mode}`
}

/** Set the mode of one section in a list, and keep the other sections. */
export function withSectionMode(list: readonly string[], section: string, mode: ConsoleSectionMode): string[] {
  const rest = list.filter(entry => entry.split(":")[0] !== section)
  if (mode === "off") return rest
  return [...rest, sectionLimit(section, mode)]
}

export function sectionLabel(section: string): string {
  if (isConsoleBuiltinSectionId(section)) return consoleSectionDetails[section].label
  if (section === "comments") return "Comments"
  return section.charAt(0).toUpperCase() + section.slice(1).replaceAll(/[-_]/g, " ")
}

/** The sections that the editor offers for an app: what the app reports, then the sections that the limits already name. */
export function offeredSections(app: Pick<ConsoleAccessApp, "hosted">, reported: readonly string[] | undefined, list: readonly string[]): string[] {
  const named = sectionIdsOf(list).filter(id => id !== "mcp-client")
  if (app.hosted) return [...new Set(["comments", ...named])]
  return [...new Set([...(reported ?? []), ...named])]
}

/** The apps of the access in the order of the team, then ids that the team no longer has. */
export function accessApps(apps: readonly ConsoleAccessApp[], access: ConsoleMemberAccess): ConsoleAccessApp[] {
  const known = new Set(apps.map(app => app.id))
  const gone = [...access.projectIds ?? [], ...Object.keys(access.projectSections)].filter(id => !known.has(id))
  return [...apps, ...[...new Set(gone)].map(id => ({ id, name: id, hosted: false }))]
}

/** The problem that stops a save, such as an app with every section off. */
export function accessProblem(access: ConsoleMemberAccess, apps: readonly ConsoleAccessApp[]): string | undefined {
  for (const [id, list] of Object.entries(access.projectSections)) {
    if (!access.projectIds?.includes(id)) continue
    const name = apps.find(app => app.id === id)?.name ?? id
    if (!list.length) return `${name} has every section off. Turn one on, use the app's sections, or remove ${name}.`
    if (sectionIdsOf(list).every(section => section === "mcp-client")) return `Select an app section to open ${name}.`
  }
  return undefined
}

/** The input fields of `members.update` and `invitations.create`. `{}` sections clears old limits of the listed apps. */
export function accessInput(access: ConsoleMemberAccess): { access: "read" | "write" } | { projectIds: string[], projectSections: Record<string, string[]> } {
  if (!access.projectIds) return { access: access.write ? "write" : "read" }
  const ids = access.projectIds
  return { projectIds: [...ids], projectSections: Object.fromEntries(Object.entries(access.projectSections).filter(([id]) => ids.includes(id))) }
}

/** A short summary for a row: `All apps · Read`, `All apps · Write`, `No apps`, or the app names, and whether some sections have limits. */
export function accessSummary(access: ConsoleMemberAccess, apps: readonly ConsoleAccessApp[]): string {
  if (!access.projectIds) return access.write ? "All apps · Write" : "All apps · Read"
  if (!access.projectIds.length) return "No apps"
  const names = access.projectIds.map(id => apps.find(app => app.id === id)?.name ?? id)
  const shown = names.length > 2 ? `${names.slice(0, 2).join(", ")} +${names.length - 2}` : names.join(", ")
  const limited = Object.keys(access.projectSections).some(id => access.projectIds?.includes(id))
  return limited ? `${shown} · Section limits` : shown
}

export function sameAccess(first: ConsoleMemberAccess, second: ConsoleMemberAccess): boolean {
  const key = (access: ConsoleMemberAccess) => JSON.stringify(accessInput({
    projectIds: access.projectIds ? [...access.projectIds].sort() : null,
    projectSections: Object.fromEntries(Object.entries(access.projectSections).map(([id, list]) => [id, [...list].sort()] as const).sort(([a], [b]) => a.localeCompare(b))),
    ...(access.write ? { write: access.write } : {}),
  }))
  return key(first) === key(second)
}
