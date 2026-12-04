export const publicUrl = "https://docs-demo.vitehub.dev"

export const mediaRoute = "/media"

export function mediaUrl(pathname: string): string {
  return `${mediaRoute}/${pathname.split("/").map(encodeURIComponent).join("/")}`
}
