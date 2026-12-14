import { registerViteHubPageAccount, registerViteHubPageTool, installViteHubSiteVisitor } from "@vite-hub/internal/runtime/page-tools"
import { contentPageToolId } from "@vite-hub/internal/runtime/page-tools-shared"
import { configuredConsoleOrigin } from "@vite-hub/runtime/internal/console"
import { installRequestStandardContext } from "@vite-hub/runtime/internal/h3"

import type { ViteHubPageAccount, ViteHubSiteVisitor, ViteHubSiteVisitorReader } from "@vite-hub/internal/runtime/page-tools"

/** What the Comments pill passes to each segment that it loads. */
export interface ConsolePillOptions {
  /** The app base, such as `/portal/`. Default: the root. */
  base?: string
  /** Whether a development server runs the app. It shows the Console segment to every visitor. */
  development?: boolean
  /** The `vite-hub` version of the app. The Console serves the segment script of this version. */
  version: string
  /** Whether the app can have Content. It adds the Content tool, which switches a page between its draft and published views. */
  content?: boolean
}

const siteSignOutPath = "/_vitehub/site"

/** What the account menu of the pill shows for a Site access person. `signOut` is the app's `/_vitehub/site`. */
export function consolePageAccount(visitor: ViteHubSiteVisitor, signOut: string): ViteHubPageAccount {
  return {
    name: visitor.name,
    ...(visitor.kind === "member" && visitor.email ? { email: visitor.email } : {}),
    ...(visitor.image ? { image: visitor.image } : {}),
    via: "console",
    ...(visitor.kind === "guest" ? { guest: true } : {}),
    signOut,
  }
}

/**
 * The URL of the Console segment script on the ViteHub Console, such as
 * `https://console.vitehub.dev/page/0.4.0/page-tool.js?base=/portal`, or the same path on the Console of
 * `vitehub({ console: { url } })`. The script reads the app base from `base`. `file` names another script of the pill,
 * such as `content-tool.js` of the Content tool.
 */
export function consolePillScript(version: string, base = "/", file = "page-tool.js"): string {
  return `${configuredConsoleOrigin()}/page/${encodeURIComponent(version)}/${file}?${new URLSearchParams({ base: base.replace(/\/+$/, "") })}`
}

/**
 * Adds the **Console** segment to the Comments pill. The ViteHub Console serves its script, so the page needs a
 * Content Security Policy that allows scripts from the Console origin. The segment shows to a Site access person with
 * the `console` role, a member of the Console team, and on a development server to every visitor. The Console checks
 * the person and the team itself, so the segment gives no access. It also installs the reader of the Site access
 * cookie, which Comments reads, and the account of the pill: the Site access person and a sign-out of Site access.
 *
 * With `content`, it adds the **Content** tool too: a switch with Draft and Published that changes the page between the
 * stored draft of its document and the published version. It shows to the same people, and to every visitor of a link
 * with `?vitehub=content`. The tool gives no access: the Console signs the person in and checks their `read-draft`
 * access before it shows a draft.
 */
export function installConsolePill(nitroApp: unknown, options: ConsolePillOptions): void {
  const base = options.base || "/"
  const development = options.development === true
  const site: ViteHubSiteVisitorReader = async request => (await import("./site-visitor.ts")).readConsoleSiteVisitor(request, base, development)
  installViteHubSiteVisitor(site)
  const signOut = `${base.replace(/\/+$/, "")}${siteSignOutPath}`
  registerViteHubPageAccount(nitroApp, async ({ request, denied }) => {
    installRequestStandardContext(request)
    const visitor = await site(request)
    if (!visitor) return
    const account = consolePageAccount(visitor, signOut)
    if (visitor.kind === "member" && denied.includes("comments")) {
      account.notice = visitor.roles.some(role => role.startsWith("comments-"))
        ? "This app blocks comments on this page. Check the policy in server/comments.ts."
        : "This session has no Comments access. Ask a team admin to check Members, then reopen the site from the Console."
    }
    return account
  })
  const consoleMember = async (request: Request) => {
    if (development) return true
    installRequestStandardContext(request)
    return (await site(request))?.roles.includes("console") === true
  }
  registerViteHubPageTool(nitroApp, {
    id: "console",
    label: "Console",
    icon: "i-lucide-square-terminal",
    get script() { return consolePillScript(options.version, base) },
    allowed: ({ request }) => consoleMember(request),
  })
  if (!options.content) return
  registerViteHubPageTool(nitroApp, {
    id: contentPageToolId,
    label: "Content",
    icon: "i-lucide-file-pen-line",
    get script() { return consolePillScript(options.version, base, "content-tool.js") },
    async allowed({ request }) {
      return new URL(request.url).searchParams.get("open") === contentPageToolId || await consoleMember(request)
    },
  })
}
