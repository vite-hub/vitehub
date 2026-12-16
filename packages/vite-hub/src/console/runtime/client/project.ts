/**
 * The app that the Console reads and changes. Every Console request goes to this project, so one Console build can
 * reach an app on another origin.
 */
export interface ConsoleProject {
  /** The request origin, such as `https://agents.example.com`. An empty string is the Console page origin. */
  origin: string
  /** The request mount, such as `/portal` or `/p/<project>`, or an empty string at the origin root. */
  base: string
  /** The original app location when requests go through the Console server. Links and served media use it. */
  app?: { origin: string, base: string }
  /**
   * The Console server forwards the requests, such as `/p/<project>` of an `account` Console. The origin is the page's,
   * but the app is elsewhere, so the browser cannot use the app cookies or reach its rooms directly.
   */
  remote?: boolean
  /**
   * The section list that an owner or admin gave the member in this project of an `account` Console, such as
   * `["kv", "logs:read"]`. Not set: no limit.
   */
  memberSections?: readonly string[]
}

let active: ConsoleProject = { origin: "", base: "" }

/** The project that Console requests go to. Until the Console sets one, it is the app at the root of the page origin. */
export function consoleProject(): ConsoleProject {
  return active
}

export function setConsoleProject(project: ConsoleProject): void {
  active = project
}

function urlOf(project: ConsoleProject, path: string): string {
  return `${project.origin}${project.base}${path}`
}

/** The URL of an app path on the project, such as `/_vitehub/rpc` → `/portal/_vitehub/rpc`. */
export function projectUrl(path: string): string {
  return urlOf(active, path)
}

/** An app link, such as a provider sign-in page or the MCP endpoint, without the Console request forward. */
export function projectAppUrl(path: string): string {
  return urlOf(active.app ?? active, path)
}

/**
 * A URL that the app returned, such as the served URL of a Blob file, on the project origin. A path such as
 * `/_vitehub/blob/a.png` gets the project origin. An absolute URL stays as it is.
 */
export function resolveProjectUrl(url: string): string {
  const origin = (active.app ?? active).origin
  return origin && url.startsWith("/") && !url.startsWith("//") ? `${origin}${url}` : url
}

/** The URL of an app path on the project that is active now, and the request headers. */
export function projectRequest(path: string, headers: Record<string, string> = {}): { url: string, headers: Record<string, string> } {
  return { url: urlOf(active, path), headers }
}

/** `fetch()` of an app path on the project. Cookies go only to the origin of the Console page. */
export async function projectFetch(path: string, init: Omit<RequestInit, "credentials" | "headers"> & { headers?: Record<string, string> } = {}): Promise<Response> {
  return await fetch(urlOf(active, path), { ...init, credentials: "same-origin", headers: { ...init.headers } })
}

function sameOrigin(): boolean {
  const location: unknown = Reflect.get(globalThis, "location")
  const pageOrigin: unknown = location instanceof Object ? Reflect.get(location, "origin") : undefined
  return active.origin === "" || active.origin === pageOrigin
}

/** The origin of the pages of the app, such as `https://www.example.com`. It is the Console page origin when the app runs there. */
export function consoleAppOrigin(pageOrigin: string): string {
  return (active.app ?? active).origin || pageOrigin
}

/** Whether the project runs away from the Console page, such as in an `account` Console. */
export function isRemoteProject(): boolean {
  return active.remote === true || !sameOrigin()
}

/** The account Console can forward signed room requests only under its own project mount. */
export function consoleProjectRoomBase(): string | undefined {
  if (!active.remote || !sameOrigin() || !/^\/p\/[^/?#\\]+$/.test(active.base)) return
  if (/^(?:\.|%2e){1,2}$/i.test(active.base.slice(3))) return
  return active.base
}
