/** The query that turns the page tools on for a page. `?vitehub=<tool id>` also opens that tool. */
export const viteHubPageToolsQuery = "vitehub"

/** The id of the Content page tool. A page link with `?vitehub=content` opens the tool and shows the draft of the page. */
export const contentPageToolId = "content"

/**
 * The `sessionStorage` key of the draft view that the Console opened in this tab: `{ token, etag, collection, id, singleton? }` as
 * JSON. The Content tool checks the stored draft with it and shows each new save.
 */
export const contentDraftSessionKey = "vitehub-content-draft"

/**
 * The attribute that the Console tool sets on `<html>` while its editor window is open. The Content tool then does not
 * reload the page for a new draft, because the reload would close the editor under the person's hands.
 */
export const contentDraftHoldAttribute = "data-vitehub-editing"

/** The event that asks the Content tool to check the stored draft now, such as when the editor window closes. */
export const contentDraftCheckEvent = "vitehub-content-check"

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
 * The `Set-Cookie` value that forgets the session route's answer. Auth sends it when a session starts or ends, so the
 * next page asks the session route again for the new person.
 */
export const viteHubPageToolsResetCookie: string = `${viteHubPageToolsCookie}=; Path=/; Max-Age=0; SameSite=Lax`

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
 * The URL of the loader script, below the app base. Its version query changes when the loader changes, so caches keep
 * it 5 minutes.
 */
export const viteHubPageToolsLoader = "/_vitehub/page/assets/loader.js?v=31"

/**
 * The orange of a notice: the dot that marks a state of the page that the person must not miss, such as a draft view.
 * It is the amber of the status dots of `@vite-hub/kit`. Its contrast is 7:1 or more on the pill, and 4.7:1 or more on a
 * chosen button, on a light and on a dark page.
 */
export const viteHubPillNoticeColor = "oklch(0.769 0.188 70.08)"

/**
 * The buttons of the pill and of each tool's segment. The pill is always the dark review toolbar of Drop, so it reads
 * the same on every site. The pill sets the `--vitehub-pill-*` colors, and segments inherit them through their shadow
 * roots. Comments has a filled bubble and the quiet background of a chosen option. Other pressed or expanded buttons
 * are inverted, like the active tool in Drop. A busy button or segment is inverted too, so a tool that is still
 * loading shows the click at once. A button with `data-chosen` reports the current state of a switch, such as Draft.
 * The pill installs the press effect from `@vite-hub/ui/motion`.
 */
export const viteHubPillButtonStyles = `button{all:unset;box-sizing:border-box;display:inline-flex;align-items:center;justify-content:var(--vitehub-pill-justify,center);gap:4px;min-width:28px;height:28px;padding:0 8px;border-radius:8px;font:inherit;white-space:nowrap;color:var(--vitehub-pill-text);cursor:pointer;touch-action:manipulation;-webkit-tap-highlight-color:transparent;transition-property:background-color,color;transition-duration:150ms;transition-timing-function:cubic-bezier(.23,1,.32,1)}
@media(hover:hover){button:where(:not(:disabled):hover){background:var(--vitehub-pill-hover);color:var(--vitehub-pill-strong)}}
button[aria-pressed=true],button[aria-expanded=true]{background:var(--vitehub-pill-on);color:var(--vitehub-pill-on-text)}
button[data-chosen]{background:rgb(255 255 255/14%);color:var(--vitehub-pill-strong)}
:host([aria-busy=true]) button,button[aria-busy=true]{background:var(--vitehub-pill-on);color:var(--vitehub-pill-on-text);cursor:progress}
button:focus-visible{outline:2px solid var(--vitehub-pill-on);outline-offset:1px}
button[data-comment-trigger]:focus-visible{outline:1px solid rgb(255 255 255/45%);outline-offset:-1px}
button svg{width:14px;height:14px;flex:none}
button[data-comment-trigger] svg{width:15px;height:15px}
@media(any-pointer:coarse){button{min-width:44px;height:44px}}
@media(prefers-reduced-motion:reduce){button{transition:none}}`

/**
 * The attribute that a page sets on `<html>` while it has its own bar where the pill docks, such as a review toolbar at
 * the bottom of the screen. With the value `mark`, the pill folds to the ViteHub mark, and on the bottom edge it moves to
 * the nearer end. The pill comes back when the page removes the attribute, so a single-page app can set it per route. The
 * person's own choices stay as they were: pressing the mark, or turning the tools on from the off mark, opens the pill
 * on that page only.
 */
export const viteHubPillAttribute = "data-vitehub-pill"

/** The attribute of the script that loads the page tools. A page that has it does not get a second one. */
export const viteHubPageToolsMarker = "data-vitehub-page-tools"

/** The bootstrap's opening tag, so the server can recognize the generated bootstrap when it replaces it. */
export const viteHubPageToolsInlineStart: string = `<script type="module" ${viteHubPageToolsMarker}>`

const hostedCommentsBootstrap = `(()=>{let seen=false;try{for(let index=0;index<sessionStorage.length;index++)seen||=sessionStorage.key(index)?.startsWith("vitehub-comments:")===true}catch{}const query=new URLSearchParams(location.search);if(!seen&&!${JSON.stringify([viteHubPageToolsQuery, ...viteHubPageToolsLinkParams])}.some(param=>query.has(param))&&!/^#\\/?vhc=/.test(location.hash))return;const loader=document.currentScript;const embed=document.createElement("script");embed.type="module";embed.src=loader.dataset.vitehubSource;embed.dataset.vitehubConsoleKey=loader.dataset.vitehubKeys;embed.dataset.vitehubBase=loader.dataset.vitehubBase;embed.nonce=loader.nonce;document.head.append(embed)})()`

export function hostedCommentsLoader(consoleOrigin: string, keys: readonly string[], base = "", nonce?: string): string {
  const attr = (value: string) => value.replaceAll("&", "&amp;").replaceAll('"', "&quot;").replaceAll("<", "&lt;")
  const source = new URL("/hosted-comments.js", consoleOrigin).href
  return `<script data-vitehub-hosted-comments${nonce ? ` nonce="${attr(nonce)}"` : ""} ${viteHubPageToolsMarker} data-vitehub-source="${attr(source)}" data-vitehub-keys="${attr(keys.join(" "))}" data-vitehub-base="${attr(base)}">${hostedCommentsBootstrap}</script>`
}

/**
 * The exact page tools bootstrap: an inline module script that imports `<base>/_vitehub/page/assets/loader.js` only
 * when `viteHubPageToolsWanted()` is true in the browser. Without the hint it makes no request. Vite adds it to a
 * single page app's `index.html`, and the server adds it to every rendered and prerendered page, so static hosts serve
 * it too. A `nonce` goes on the tag for a Content Security Policy with nonces.
 */
export function viteHubPageToolsInlineScript(base: string | undefined, nonce?: string): string {
  const tools = JSON.stringify(`${viteHubPageToolsCookie}=`)
  const params = JSON.stringify([viteHubPageToolsQuery, ...viteHubPageToolsLinkParams])
  const hint = `${params}.some(p=>new URLSearchParams(location.search).has(p))||c.includes(${JSON.stringify(`${viteHubPageToolsCookie}=1`)})||c.includes(${JSON.stringify(`${viteHubSessionMarkerCookie}=1`)})&&!c.some(p=>p.startsWith(${tools}))`
  const start = nonce ? `<script type="module" nonce="${nonce}" ${viteHubPageToolsMarker}>` : viteHubPageToolsInlineStart
  return `${start}const c=document.cookie.split("; ");if(${hint})import(${JSON.stringify(`${viteHubBasePath(base)}${viteHubPageToolsLoader}`)})</script>`
}

/**
 * The path of an app base, without the trailing slash: `/portal/` and `https://cdn.example/portal/` give `/portal`.
 * The root and relative bases (`""`, `"./"`) give `""`. The Console mounts its routes with the same rule.
 */
export function viteHubBasePath(base: string | undefined): string {
  if (!base || base === "./") return ""
  let pathname = base
  if (/^https?:\/\//.test(pathname)) {
    try {
      pathname = new URL(pathname).pathname
    }
    catch {
      return ""
    }
  }
  if (!pathname.startsWith("/") || pathname.startsWith("//")) return ""
  return pathname.replace(/\/+$/, "")
}

/**
 * Adds the app base to a path, such as the `script` of a tool. Full URLs and protocol-relative URLs stay as they are.
 */
export function withViteHubBase(base: string, path: string): string {
  return path.startsWith("/") && !path.startsWith("//") ? `${base}${path}` : path
}

/**
 * The URL of the session route, from the URL of the loader: the loader is at `<base>/_vitehub/page/assets/loader.js`,
 * so the session is at `<base>/_vitehub/page/tools`. Without that shape, it is the session path at the root.
 */
export function viteHubPageSessionUrl(loaderUrl: string): string {
  const path = new URL(loaderUrl, "http://localhost").pathname
  const index = path.lastIndexOf(`${viteHubPageToolsAssets}/`)
  return index === -1 ? viteHubPageSessionPath : `${path.slice(0, index)}${viteHubPageSessionPath}`
}

/** Mount a page-tools URL under the application path, ignoring Vite asset bases such as CDN URLs. */
export function viteHubPageToolsPath(path: string, base = ""): string {
  return base.startsWith("/") && !base.startsWith("//") ? `${base.replace(/\/+$/, "")}${path}` : path
}

/** One tool that the visitor may use, as the session route returns it. */
export interface ViteHubPageToolInfo {
  /** The owner, such as `comments`. It also names the tool's segment in the pill. */
  id: string
  /** The display name, such as `Comments`. */
  label: string
  /** An Iconify class, such as `i-lucide-message-square-text`. */
  icon: string
  /** A key that opens the tool, such as `c`. */
  hotkey?: string
  /**
   * The URL of the module script of the tool. A path, such as `/_vitehub/comments/assets/overlay.js`, is below the
   * app base: the session route adds the base. A full URL stays as it is.
   */
  script: string
  lazy?: boolean
  /** A query parameter that opens the tool on load, such as `comment` for a link to a comment thread. */
  param?: string
}

/**
 * The person who is signed in to the app, as the session route returns it. The pill shows them with a menu that signs
 * them out. The route sends it only to a signed-in visitor who gets at least one tool.
 */
export interface ViteHubPageAccount {
  /** An explanation of a missing tool for this signed-in person. */
  notice?: string
  /** The display name, such as `Ada Lovelace`. */
  name: string
  email?: string
  /** An `https:` or `http:` URL of the person's picture. Without it, the pill shows their initials. */
  image?: string
  /** `console` when the ViteHub Console signed this browser in, through Site access. */
  via?: "console"
  /** The path that ends the app session with a `POST`, such as `/api/auth/sign-out`. It ends no other session. */
  signOut: string
  /** A guest of Site access, whose one-time invite cannot sign them in again, so the exit button never signs them out. */
  guest?: true
}

/** The answer of `GET /_vitehub/page/tools`. */
export interface ViteHubPageSession {
  tools: ViteHubPageToolInfo[]
  account?: ViteHubPageAccount
}

function text(value: unknown): string | undefined {
  return typeof value === "string" && value ? value : undefined
}

function readTool(value: unknown): ViteHubPageToolInfo | undefined {
  if (value === null || typeof value !== "object") return undefined
  const id = text(Reflect.get(value, "id"))
  const script = text(Reflect.get(value, "script"))
  if (!id || !script) return undefined
  const tool: ViteHubPageToolInfo = { id, label: text(Reflect.get(value, "label")) ?? id, icon: text(Reflect.get(value, "icon")) ?? "", script }
  if (Reflect.get(value, "lazy") === true) tool.lazy = true
  const hotkey = text(Reflect.get(value, "hotkey"))
  if (hotkey) tool.hotkey = hotkey
  const param = text(Reflect.get(value, "param"))
  if (param) tool.param = param
  return tool
}

/**
 * An account from untrusted input, or `undefined` when it has no name or its `signOut` is not a path of this origin. The
 * browser posts to `signOut` with the session cookie, so it never goes to another site.
 */
export function readViteHubPageAccount(value: unknown): ViteHubPageAccount | undefined {
  if (value === null || typeof value !== "object") return undefined
  const name = text(Reflect.get(value, "name"))
  const signOut = text(Reflect.get(value, "signOut"))
  if (!name || !signOut?.startsWith("/") || signOut.startsWith("//") || signOut.includes("\\")) return undefined
  const account: ViteHubPageAccount = { name, signOut }
  const notice = text(Reflect.get(value, "notice"))
  if (notice) account.notice = notice
  const email = text(Reflect.get(value, "email"))
  if (email) account.email = email
  const image = text(Reflect.get(value, "image"))
  if (image && /^https?:\/\//i.test(image)) account.image = image
  if (Reflect.get(value, "via") === "console") account.via = "console"
  if (Reflect.get(value, "guest") === true) account.guest = true
  return account
}

/** The tools and the account of a session answer. Entries without an id or a script are skipped. */
export function readViteHubPageSession(value: unknown): ViteHubPageSession {
  const tools: unknown = value !== null && typeof value === "object" ? Reflect.get(value, "tools") : undefined
  const session: ViteHubPageSession = { tools: Array.isArray(tools) ? tools.map(readTool).filter((tool): tool is ViteHubPageToolInfo => Boolean(tool)) : [] }
  const account = value !== null && typeof value === "object" ? readViteHubPageAccount(Reflect.get(value, "account")) : undefined
  if (account) session.account = account
  return session
}

/**
 * The `Symbol.for()` key of the session that the server hands to the loader in the page. The handoff is an inline script
 * with the page's nonce that sets this global. Markup cannot set a symbol key, so a page's own content cannot forge it.
 */
export const viteHubPageSessionHandoffKey = "vitehub.page-tools.session"

/** The session answer for one page and one session route, as the server hands it to the loader. */
export interface ViteHubPageSessionHandoff {
  /** The path of the session route that answered, such as `/_vitehub/page/tools`. */
  route: string
  /** The `?page=` of the answer: the path of the page. */
  page: string
  open?: string
  session: ViteHubPageSession
}

function scriptJson(value: unknown): string {
  return JSON.stringify(value).replaceAll("<", "\\u003c").replaceAll("\u2028", "\\u2028").replaceAll("\u2029", "\\u2029")
}

/** The inline script that hands a session to the loader, with the page's nonce when there is one. */
export function viteHubPageSessionHandoffScript(handoff: ViteHubPageSessionHandoff, nonce?: string): string {
  return `<script${nonce ? ` nonce="${nonce}"` : ""}>globalThis[Symbol.for(${JSON.stringify(viteHubPageSessionHandoffKey)})]=${scriptJson(handoff)}</script>`
}
