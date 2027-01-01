import type { ConsoleHomeLink } from "./home-link.ts"

/** The first paint of the Console page. The page draws the frame of this view until its app mounts. */
export type ConsolePageBoot = "app" | "invite" | "shell" | "sign-in"

/**
 * The view that the last visit ended on, `app` or `shell`. The page writes it (vite-hub's console `main.js`), so the
 * next visit to `/` draws that frame before it knows if the app answers.
 */
export const consoleViewCookie = "vitehub-console-view"

const sessionCookie = /(?:^|;\s*)(?:__Secure-)?better-auth\.session_token=/
const appView = new RegExp(`(?:^|;\\s*)${consoleViewCookie}=app(?:;|$)`)

/**
 * Which view a request opens, from its path and its cookies only, so the page needs no database read. A stale session
 * cookie draws the team frame before the sign-in page. That costs one change of frame, as before.
 */
export function consolePageBoot(request: Request): ConsolePageBoot {
  const { pathname } = new URL(request.url)
  if (pathname.startsWith("/invite/")) return "invite"
  const cookies = request.headers.get("cookie") ?? ""
  if (!sessionCookie.test(cookies)) return "sign-in"
  if (/^\/(?:home|team|team-settings|env-values|mcp-client|trash|settings)\/?$/.test(pathname)) return "shell"
  if (pathname === "/") return appView.test(cookies) ? "app" : "shell"
  return "app"
}

/**
 * The boot read of the page: the account, its teams, and the projects of its team (server/api/account.get.ts). The page
 * code fetches it without headers, so the browser reuses the answer of the preload in the HTML.
 */
export const consoleAccountPath = "/api/account"

const pathsWithNames = /^\/(?:agents|content|databases|invite)\//i

/**
 * Whether the HTML fallback serves the Console page at a path. Routes and assets under /api, /p, /assets, /fonts, /mcp,
 * /page, /.well-known and the retired versioned skill routes answer a JSON 404 instead. So does a path with a dot, such
 * as `/favicon.ico` or `/.env.local`: the Console's own paths have none, except below the prefixes of `pathsWithNames`,
 * which hold an invocation, a document, a database, a table, or an invitation (`gh.<login>.<uuid>`). Any path below those
 * gets the page. Add the prefix of a new route with such names.
 */
export function consolePageServes(pathname: string): boolean {
  if (/^\/(?:(?:api|p|assets|fonts|mcp|page|\.well-known)(?:\/|$)|skills\/.)/.test(pathname)) return false
  return !/\.|%2e/i.test(pathname) || pathsWithNames.test(pathname)
}

/**
 * The page with the first paint of the request's view. A page of the sidebar also marks its row. With a session cookie,
 * the HTML starts the boot read, so the account loads while the page code downloads. A home link goes into a `meta`
 * element that the app reads.
 */
export function renderConsolePage(html: string, request: Request, homeLink?: ConsoleHomeLink): string {
  const boot = consolePageBoot(request)
  const page = boot === "shell" ? /^\/(home|team|team-settings|env-values|mcp-client|trash|settings)\/?$/.exec(new URL(request.url).pathname)?.[1] ?? "" : ""
  let marked = html.replace('data-vitehub-boot="app" data-vitehub-page=""', `data-vitehub-boot="${boot}" data-vitehub-page="${page}"`)
  if (homeLink) {
    const meta = `<meta name="vitehub-console-home-link" content="${attribute(homeLink.label)}" data-href="${attribute(homeLink.href)}">`
    marked = marked.replace("<head>", () => `<head>\n    ${meta}`)
  }
  if (boot !== "app" && boot !== "shell") return marked
  return marked.replace("<head>", `<head>\n    <link rel="preload" href="${consoleAccountPath}" as="fetch" crossorigin>`)
}

/** Escapes a value for a double-quoted HTML attribute. */
export function attribute(value: string): string {
  return value.replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;").replace(/>/g, "&gt;")
}

/**
 * The Content Security Policy of the Console page, with a new script nonce. The page sends requests only to this
 * origin. 'wasm-unsafe-eval' lets the code highlighter compile WebAssembly; it allows no JavaScript eval. The nonce is
 * for the one inline script that ViteHub adds, the page tools check, which loads Comments for the people in
 * VITEHUB_CONSOLE_COMMENTERS: ViteHub reads it from this header. img-src https: shows avatars, such as GitHub's.
 * blob: lets Console import a trusted project's viewer without opening script or network access to the project origin.
 * font-src data: the build inlines its fonts. frame-src and form-action allow any site: the document preview posts the
 * draft to the linked app's page in a frame, and a team can link an app while the page is open. `frameAncestor` is the
 * one origin that may frame the page, only for the editor embed (editor-embed.ts); no page has it otherwise.
 */
export function consolePagePolicy(nonce = btoa(String.fromCharCode(...crypto.getRandomValues(new Uint8Array(16)))), frameAncestor?: string): string {
  return [
    "default-src 'self'",
    `script-src 'self' 'nonce-${nonce}' 'wasm-unsafe-eval' blob:`,
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data: blob: https:",
    "media-src 'self' data: blob:",
    "font-src 'self' data:",
    "connect-src 'self'",
    "frame-src http: https:",
    "worker-src 'self'",
    "object-src 'none'",
    "base-uri 'none'",
    "form-action http: https:",
    `frame-ancestors ${frameAncestor ?? "'none'"}`,
  ].join("; ")
}

/**
 * The headers of the Console page. `frameAncestor` is the origin that may frame the editor embed, from
 * `consoleEditorEmbedFrameAncestor()`. Without it, the page cannot be framed: `X-Frame-Options: DENY` and
 * `frame-ancestors 'none'`. With it, the policy names the origin and `X-Frame-Options` is left out, because it cannot
 * name an origin. `strict-origin` sends other sites the Console origin and never a path: with `no-referrer`, the browser
 * posts a preview with `Origin: null`, and the linked app refuses it.
 */
export function consolePageHeaders(frameAncestor?: string): Record<string, string> {
  return {
    "cache-control": "no-cache",
    "content-security-policy": consolePagePolicy(undefined, frameAncestor),
    "content-type": "text/html; charset=utf-8",
    "cross-origin-opener-policy": "same-origin",
    "permissions-policy": "camera=(), microphone=(), geolocation=(), payment=(), usb=(), browsing-topics=()",
    "referrer-policy": "strict-origin",
    "vary": "cookie",
    "x-content-type-options": "nosniff",
    ...frameAncestor ? {} : { "x-frame-options": "DENY" },
  }
}
