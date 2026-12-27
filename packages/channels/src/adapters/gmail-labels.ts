/*
 * Gmail label color palette and settings validation.
 * Owns: `gmailLabelPalette`, `GmailLabelColor`, `GmailLabelSettings`, and `normalizeGmailLabelSettings()`.
 * Invariants: colors are normalized to lowercase and must appear in Gmail's documented label palette.
 * Does not: make Gmail HTTP requests or manage label caches. `gmail-client.ts` owns those.
 */
import { isRecord } from "@vite-hub/internal/object"

/** Gmail label color. Both values must come from Gmail's label palette, `gmailLabelPalette`. */
export interface GmailLabelColor {
  backgroundColor: string
  textColor: string
}

/** Colors that Gmail accepts for label text and background. Gmail rejects other values with HTTP 400. */
export const gmailLabelPalette: readonly string[] = [
  "#000000", "#434343", "#666666", "#999999", "#cccccc", "#efefef", "#f3f3f3", "#ffffff", "#fb4c2f", "#ffad47", "#fad165", "#16a766", "#43d692", "#4a86e8", "#a479e2", "#f691b3", "#f6c5be", "#ffe6c7", "#fef1d1", "#b9e4d0", "#c6f3de", "#c9daf8", "#e4d7f5", "#fcdee8", "#efa093", "#ffd6a2",
  "#fce8b3", "#89d3b2", "#a0eac9", "#a4c2f4", "#d0bcf1", "#fbc8d9", "#e66550", "#ffbc6b", "#fcda83", "#44b984", "#68dfa9", "#6d9eeb", "#b694e8", "#f7a7c0", "#cc3a21", "#eaa041", "#f2c960", "#149e60", "#3dc789", "#3c78d8", "#8e63ce", "#e07798", "#ac2b16", "#cf8933", "#d5ae49", "#0b804b",
  "#2a9c68", "#285bac", "#653e9b", "#b65775", "#822111", "#a46a21", "#aa8831", "#076239", "#1a764d", "#1c4587", "#41236d", "#83334c", "#464646", "#e7e7e7", "#0d3472", "#b6cff5", "#0d3b44", "#98d7e4", "#3d188e", "#e3d7ff", "#711a36", "#fbd3e0", "#8a1c0a", "#f2b2a8", "#7a2e0b", "#ffc8af",
  "#7a4706", "#ffdeb5", "#594c05", "#fbe983", "#684e07", "#fdedc1", "#0b4f30", "#b3efd3", "#04502e", "#a2dcc1", "#c2c2c2", "#4986e7", "#2da2bb", "#b99aff", "#994a64", "#f691b2", "#ff7537", "#ffad46", "#662e37", "#ebdbde", "#cca6ac", "#094228", "#42d692", "#16a765",
]

const gmailLabelPaletteSet = new Set(gmailLabelPalette)

export interface GmailLabelSettings {
  color?: GmailLabelColor
  /** What the label means. The Channel adds it to the Agent instructions; Gmail does not store it. */
  description?: string
  /** How the label appears in Gmail's label list (the sidebar). Defaults to `labelShow`. */
  labelListVisibility?: "labelShow" | "labelShowIfUnread" | "labelHide"
  /** Whether Gmail shows the label on messages in the message list. Defaults to `show`. */
  messageListVisibility?: "show" | "hide"
}

const labelListVisibilities = new Set(["labelShow", "labelShowIfUnread", "labelHide"])
const messageListVisibilities = new Set(["show", "hide"])

/**
 * Checks one declared label against Gmail's rules and returns it with lowercase colors, as Gmail reports them.
 * Returns an error message for an invalid label.
 */
export function normalizeGmailLabelSettings(name: string, settings: GmailLabelSettings): GmailLabelSettings | string {
  const { color, labelListVisibility, messageListVisibility } = settings
  if (labelListVisibility !== undefined && !labelListVisibilities.has(labelListVisibility)) {
    return `label "${name}" labelListVisibility must be "labelShow", "labelShowIfUnread", or "labelHide".`
  }
  if (messageListVisibility !== undefined && !messageListVisibilities.has(messageListVisibility)) {
    return `label "${name}" messageListVisibility must be "show" or "hide".`
  }
  if (color === undefined) return settings
  if (!isRecord(color)) return `label "${name}" color must be { textColor, backgroundColor }.`
  const normalized: GmailLabelColor = { backgroundColor: "", textColor: "" }
  for (const key of ["textColor", "backgroundColor"] as const) {
    const value = color[key]
    const lower = typeof value === "string" ? value.toLowerCase() : undefined
    if (!lower || !gmailLabelPaletteSet.has(lower)) {
      return `label "${name}" color ${key} ${JSON.stringify(value)} is not in Gmail's label palette. Use a value from gmailLabelPalette, such as "#4a86e8". See https://developers.google.com/workspace/gmail/api/reference/rest/v1/users.labels#color.`
    }
    normalized[key] = lower
  }
  return { ...settings, color: normalized }
}

export interface GmailApiLabelLike {
  color?: { backgroundColor: string, textColor: string }
  id: string
  labelListVisibility?: string
  messageListVisibility?: string
  name: string
  type?: string
}

export const gmailSystemLabelIds: ReadonlySet<string> = new Set([
  "INBOX", "UNREAD", "STARRED", "TRASH", "SPAM", "SENT", "DRAFT", "IMPORTANT", "CHAT",
  "CATEGORY_PERSONAL", "CATEGORY_SOCIAL", "CATEGORY_PROMOTIONS", "CATEGORY_UPDATES", "CATEGORY_FORUMS",
])

export function gmailLabelBody(name: string, settings: GmailLabelSettings | undefined): {
  color?: GmailLabelColor
  labelListVisibility: "labelShow" | "labelShowIfUnread" | "labelHide"
  messageListVisibility: "show" | "hide"
  name: string
} {
  return {
    ...(settings?.color ? { color: settings.color } : {}),
    labelListVisibility: settings?.labelListVisibility ?? "labelShow",
    messageListVisibility: settings?.messageListVisibility ?? "show",
    name,
  }
}

export function gmailLabelNeedsUpdate(label: GmailApiLabelLike, settings: GmailLabelSettings): boolean {
  const colorChanged = settings.color !== undefined
    && (label.color?.textColor.toLowerCase() !== settings.color.textColor || label.color?.backgroundColor.toLowerCase() !== settings.color.backgroundColor)
  return colorChanged
    || (label.labelListVisibility ?? "labelShow") !== (settings.labelListVisibility ?? "labelShow")
    || (label.messageListVisibility ?? "show") !== (settings.messageListVisibility ?? "show")
}

export function unmanagedVisibleGmailLabels<T extends GmailApiLabelLike>(labels: readonly T[], declared: Record<string, GmailLabelSettings>): T[] {
  const names = Object.keys(declared)
  return labels.filter(label => label.type === "user"
    && !Object.hasOwn(declared, label.name)
    && label.labelListVisibility !== "labelHide"
    && !names.some(name => name.startsWith(`${label.name}/`)))
}
