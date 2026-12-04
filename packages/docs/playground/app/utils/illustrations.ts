import { mediaUrl } from "../../site"

export const illustrationNames = ["hero", "getting-started", "guides", "reference", "edit-this-site"] as const
export type IllustrationName = typeof illustrationNames[number]

export function illustrationUrls(name: string): { light: string, dark: string } {
  return { light: mediaUrl(`illustrations/${name}-light.svg`), dark: mediaUrl(`illustrations/${name}-dark.svg`) }
}

export function formatDate(value: string): string {
  return new Date(value).toLocaleDateString("en", { year: "numeric", month: "long", day: "numeric", timeZone: "UTC" })
}
