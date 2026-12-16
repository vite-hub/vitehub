import { runtimeErrorDiagnostics } from "./error-diagnostics.ts"
import { configuredConsoleOrigin, hostedConsoleOrigin, parseConsoleOrigin } from "./hosted-console-origin.ts"

export { configuredConsoleOrigin, hostedConsoleOrigin, parseConsoleOrigin }

const loopbackHosts = new Set(["localhost", "127.0.0.1", "[::1]"])
const pathBase = "https://console.invalid"

/**
 * The Console path of a link, such as `/agents/bot/invocations/abc?tab=trace`, or `undefined` when the value is not a
 * Console path. A Console path starts with one `/`. Absolute URLs, protocol-relative URLs, and backslashes are not
 * Console paths, so a link cannot send the browser to another site. A path that starts with `/_vitehub`, as on a
 * Console that the app serves, loses that prefix.
 */
export function normalizeConsolePath(path: string): string | undefined {
  if (!path.startsWith("/") || path.startsWith("//") || path.includes("\\")) return undefined
  let url: URL
  try {
    url = new URL(path, pathBase)
  }
  catch {
    return undefined
  }
  if (url.origin !== pathBase) return undefined
  const pathname = url.pathname.replace(/^\/_vitehub(?=\/|$)/, "") || "/"
  if (pathname.startsWith("//")) return undefined
  return `${pathname}${url.search}${url.hash}`
}

/**
 * The project URL of a link: the app origin and its application mount, such as `https://app.example.com/portal`, or
 * `undefined` when the URL cannot be a project. A project URL is `https:`, or `http:` on a loopback host, and has no
 * user name or password.
 */
export function normalizeConsoleProjectUrl(projectUrl: string): string | undefined {
  let url: URL
  try {
    url = new URL(projectUrl)
  }
  catch {
    return undefined
  }
  if (url.username || url.password) return undefined
  if (url.protocol !== "https:" && !(url.protocol === "http:" && loopbackHosts.has(url.hostname))) return undefined
  const mount = url.pathname.search(/\/_vitehub(?=\/|$)/)
  const base = (mount === -1 ? url.pathname : url.pathname.slice(0, mount)).replace(/\/+$/, "")
  return `${url.origin}${base}`
}

/**
 * The hosted Console URL that opens one page of a project, such as
 * `https://console.vitehub.dev/open?project=https%3A%2F%2Fapp.example.com&path=%2Fkv`.
 *
 * `projectUrl` is the app origin with its application mount, such as `https://app.example.com/portal`. `path` is the
 * Console path, such as `/agents/bot/invocations/abc`. The hosted Console switches to the project when this browser
 * linked it, or asks the person to link it first. The URL holds no secret. `consoleOrigin` defaults to the Console of
 * `vitehub({ console: { url } })`, else `https://console.vitehub.dev`.
 *
 * Throws `RUNTIME_CONSOLE_PROJECT_URL_INVALID` when `projectUrl` is not `https:` (or `http:` on a loopback host), and
 * `RUNTIME_CONSOLE_PATH_INVALID` when `path` is not a Console path.
 */
export function hostedConsoleUrl(projectUrl: string, path: string, consoleOrigin: string = configuredConsoleOrigin()): string {
  const project = normalizeConsoleProjectUrl(projectUrl)
  if (!project) throw runtimeErrorDiagnostics.RUNTIME_CONSOLE_PROJECT_URL_INVALID({ value: projectUrl })
  const consolePath = normalizeConsolePath(path)
  if (!consolePath) throw runtimeErrorDiagnostics.RUNTIME_CONSOLE_PATH_INVALID({ value: path })
  const url = new URL("/open", consoleOrigin)
  url.search = new URLSearchParams({ project, path: consolePath }).toString()
  return url.href
}

/** The query of a Console link that shows one document editor alone, for a frame on a page of the app: `embed=editor`. */
export const consoleEditorEmbedQuery = { name: "embed", value: "editor" } as const

const editorEmbedPath = /^\/content\/(?!-(?:\/|$))[^/?#\\]+(?:\/[^/?#\\]+)*$/

/**
 * Whether `path` is a Console path that the editor embed may show: the editor of one Content document, such as
 * `/content/posts/hello`, or of a singleton, such as `/content/settings`. The path has no query, no hash, no dot segment,
 * and no section page (`/content/-/<page>`). A frame of the embed cannot show another Console page.
 */
export function isConsoleEditorEmbedPath(path: string): boolean {
  return editorEmbedPath.test(path) && new URL(path, pathBase).pathname === path
}

/**
 * The link of `hostedConsoleUrl()` with the editor embed query. Only a Console that allows the framing site answers it
 * with a page that a frame may show. Throws `RUNTIME_CONSOLE_PATH_INVALID` when `path` is not a document editor path
 * (`isConsoleEditorEmbedPath()`).
 */
export function hostedConsoleEditorUrl(projectUrl: string, path: string, consoleOrigin?: string): string {
  if (!isConsoleEditorEmbedPath(path)) throw runtimeErrorDiagnostics.RUNTIME_CONSOLE_PATH_INVALID({ value: path })
  const url = new URL(hostedConsoleUrl(projectUrl, path, consoleOrigin))
  url.searchParams.set(consoleEditorEmbedQuery.name, consoleEditorEmbedQuery.value)
  return url.href
}

/**
 * What the Console editor embed tells the page that frames it: `ready` when the editor is open, `unavailable` when the
 * frame cannot show it (no session, or no access to the project), and `saved` after each change of the document.
 */
export type ConsoleEmbedEvent = "ready" | "unavailable" | "saved"

const embedMessageSource = "vitehub-console-embed"
const embedEvents: readonly ConsoleEmbedEvent[] = ["ready", "unavailable", "saved"]

/** The message that the embed posts to its parent, which the parent reads with `readConsoleEmbedMessage()`. */
export function consoleEmbedMessage(event: ConsoleEmbedEvent): { source: string, event: ConsoleEmbedEvent } {
  return { source: embedMessageSource, event }
}

/**
 * The event of a message from the Console editor embed, or `undefined` for any other message. The page that frames the
 * embed checks `origin` against the Console origin that it opened, so another frame or window cannot send an event.
 */
export function readConsoleEmbedMessage(message: { origin: string, data: unknown }, consoleOrigin: string): ConsoleEmbedEvent | undefined {
  if (message.origin !== consoleOrigin || message.data === null || typeof message.data !== "object") return undefined
  if (Reflect.get(message.data, "source") !== embedMessageSource) return undefined
  const event: unknown = Reflect.get(message.data, "event")
  return embedEvents.find(known => known === event)
}
