/** The query that turns the page tools on for a page. `?vitehub=<tool id>` also opens that tool. */
export const viteHubPageToolsQuery = "vitehub"

/**
 * Query parameters of links into a tool, such as `?comment=3` of Comments. Like `?vitehub`, they load the page tools,
 * so a person who follows a link sees what it points at. The tool with that `param` opens.
 */
export const viteHubPageToolsLinkParams: readonly string[] = ["comment"]

/**
 * The cookie that remembers the session route's answer for this browser: `1` when a tool allows the person, `0` when
 * none does or the person turned the tools off. It is a hint, never a credential, and it is not HttpOnly, because the
 * page's bootstrap script reads it.
 */
export const viteHubPageToolsCookie = "vitehub-tools"

/**
 * The cookie that tells page scripts that an app Auth session exists. `@vite-hub/auth` sets it to `1` next to the
 * session cookie and clears it on sign-out. It is not HttpOnly and holds no secret.
 */
export const viteHubSessionMarkerCookie = "vitehub_session"

const hintMaxAge = 60 * 60 * 24 * 30

/** The `Set-Cookie` value that stores the session route's answer for 30 days. */
export function viteHubPageToolsHintCookie(allowed: boolean): string {
  return `${viteHubPageToolsCookie}=${allowed ? 1 : 0}; Path=/; Max-Age=${hintMaxAge}; SameSite=Lax`
}

/**
 * Whether a page loads the page tools loader, from its query string and its `Cookie` header or `document.cookie`:
 * - the `?vitehub` query, or
 * - `vitehub-tools=1`, the session route allowed this person, or
 * - `vitehub_session=1` without any `vitehub-tools` cookie: a person signed in and the session route has not answered
 *   for this session yet.
 *
 * `vitehub-tools=0` stops the last case, so a signed-in person without access causes one session request per session.
 */
export function viteHubPageToolsWanted(search: string, cookie: string): boolean {
  const query = new URLSearchParams(search)
  if (query.has(viteHubPageToolsQuery) || viteHubPageToolsLinkParams.some(param => query.has(param))) return true
  const parts = cookie.split(";").map(part => part.trim())
  if (parts.includes(`${viteHubPageToolsCookie}=1`)) return true
  return parts.includes(`${viteHubSessionMarkerCookie}=1`) && !parts.some(part => part.startsWith(`${viteHubPageToolsCookie}=`))
}

/**
 * The URL prefix of the built page tools scripts, such as the loader. It is not `/_vitehub/page`: Nitro answers 404 for
 * any path under a public asset prefix that has no file, and gives the whole prefix the asset cache headers.
 */
export const viteHubPageToolsAssets = "/_vitehub/page/assets"

/**
 * The route of the visitor check. It is public, and each tool checks the visitor itself. Its path has no auth word,
 * such as `session`, because Vite Doctor takes a handler on such a path for an auth route without a guard.
 */
export const viteHubPageSessionPath = "/_vitehub/page/tools"

/**
 * The URL of the session route, from the URL of the loader: the loader is at `<base>/_vitehub/page/assets/loader.js`,
 * so the session is at `<base>/_vitehub/page/tools`. Without that shape, it is the session path at the root.
 */
export function viteHubPageSessionUrl(loaderUrl: string): string {
  const path = new URL(loaderUrl, "http://localhost").pathname
  const index = path.lastIndexOf(`${viteHubPageToolsAssets}/`)
  return index === -1 ? viteHubPageSessionPath : `${path.slice(0, index)}${viteHubPageSessionPath}`
}

/** The attribute of the script that loads the page tools. A page that has it does not get a second one. */
export const viteHubPageToolsMarker = "data-vitehub-page-tools"

/**
 * The `Symbol.for()` key of the session that the server hands to the loader in the page. The handoff is an inline script
 * with the page's nonce that sets this global. Markup cannot set a symbol key, so a page's own content cannot forge it.
 */
export const viteHubPageSessionHandoffKey = "vitehub.page-tools.session"
