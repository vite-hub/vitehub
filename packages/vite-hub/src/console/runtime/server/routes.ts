import type { ConsoleRoute } from "./request.ts"

const entrySegment = /\/_vitehub(?=\/|$)/

/**
 * The lazy routes of the Console. They send `/_vitehub/rpc/<operation>` to the Console RPC, `/_vitehub/site`
 * to signed Site actions and optional Site access, and `/_vitehub/console` to the local UI in development. Other paths
 * go to the `/_vitehub` entry. Nitro gives more specific routes from the app or another package precedence.
 *
 * `siteAccess` is on in an app with Comments: Comments reads the person of the site cookie, and its pill opens through
 * Site access. Without it, `/_vitehub/site` takes only the impersonation and preview tokens, and `/_vitehub` and its
 * pages go to the ViteHub Console. `hostedComments` is on in an app without Comments: there, `/_vitehub` and its pages go
 * back to the page with the Hosted Comments pill of the Console.
 */
export function consoleRoutes(options: { siteAccess: boolean, hostedComments?: boolean }): ConsoleRoute {
  return {
    async fetch(request) {
      const { pathname } = new URL(request.url)
      const at = entrySegment.exec(pathname)
      const path = at ? pathname.slice(at.index + at[0].length) : ""
      const rest = path.replace(/\/+$/, "")
      if (rest === "/rpc" || rest.startsWith("/rpc/")) return (await import("./rpc.ts")).default.fetch(request)
      if (rest === "/site") {
        const site = await import("./site.ts")
        return (options.siteAccess ? site.siteAccessRoute : site.siteActionRoute).fetch(request)
      }
      if (import.meta.viteHubConsoleDevelopment !== false && (rest === "/console" || rest.startsWith("/console/"))) {
        const { localConsolePage } = await import("./local-page.ts")
        const page = localConsolePage(path.slice("/console".length))
        if (page) return page.fetch(request)
      }
      const entry = await import("./site-entry.ts")
      if (options.siteAccess) return entry.siteEntryRoute.fetch(request)
      return (options.hostedComments ? entry.hostedCommentsEntryRoute : entry.consoleEntryRoute).fetch(request)
    },
  }
}
