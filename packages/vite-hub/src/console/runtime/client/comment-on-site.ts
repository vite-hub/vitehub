import { viteHubPageToolsQuery } from "@vite-hub/internal/runtime/page-tools-shared"
import { isSitePath } from "@vite-hub/internal/site-token"

import { projectAppUrl, resolveProjectUrl } from "./project"
import { consoleSiteAccessUrl } from "./project-link"

const pagePath = /^\/(?![/\\])[^\s\\?#]*$/

/**
 * The address of the app that opens a page with Comments in comment mode: `?vitehub=comments`. `page` is the app path
 * of a thread, such as `/pricing`. Without it, the app's home page opens. For a linked app with Console Site access,
 * sign in first so the page receives the member's current roles. Undefined for a page that is not an app path.
 */
export function commentOnSiteUrl(page?: string, project?: { id: string, url: string }): string | undefined {
  if (page !== undefined && !pagePath.test(page)) return undefined
  return commentsPageVisitUrl(`${page === undefined ? projectAppUrl("/") : resolveProjectUrl(page)}?${viteHubPageToolsQuery}=comments`, project)
}

/** Send an app's Comments link through Site access, keeping its page and query below the app's mount. */
export function commentsPageVisitUrl(href: string, project?: { id: string, url: string }): string {
  if (!project) return href
  const root = projectAppUrl("/")
  const path = href.slice(root.length - 1)
  return href.startsWith(root) && isSitePath(path) ? consoleSiteAccessUrl(project, path) : href
}
