import { scriptNonce } from "@vite-hub/internal/runtime/page-tools"
import { describe, expect, it } from "vitest"

import { consoleAccountPath, consolePageBoot, consolePageHeaders, consolePagePolicy, consolePageServes, renderConsolePage } from "../src/page.ts"

const session = "__Secure-better-auth.session_token=abc"
const visit = (path: string, cookie?: string) => new Request(`https://console.example.com${path}`, cookie ? { headers: { cookie } } : {})

describe("consolePageBoot", () => {
  it("draws the sign-in page without a session, and the invitation page for every invitation", () => {
    expect(consolePageBoot(visit("/"))).toBe("sign-in")
    expect(consolePageBoot(visit("/team", "vitehub-console-view=app"))).toBe("sign-in")
    expect(consolePageBoot(visit("/invite/abc"))).toBe("invite")
    expect(consolePageBoot(visit("/invite/abc", session))).toBe("invite")
  })

  it("draws the team sidebar on its pages, and on the home path unless the last visit ended in an app", () => {
    expect(consolePageBoot(visit("/team", session))).toBe("shell")
    expect(consolePageBoot(visit("/settings/", "better-auth.session_token=abc"))).toBe("shell")
    expect(consolePageBoot(visit("/team-settings", session))).toBe("shell")
    expect(consolePageBoot(visit("/trash", session))).toBe("shell")
    expect(consolePageBoot(visit("/", session))).toBe("shell")
    expect(consolePageBoot(visit("/?app=1", `${session}; vitehub-console-view=shell`))).toBe("shell")
    expect(consolePageBoot(visit("/", `vitehub-console-view=app; ${session}`))).toBe("app")
    expect(consolePageBoot(visit("/", `${session}; vitehub-console-view=application`))).toBe("shell")
    expect(consolePageBoot(visit("/logs", session))).toBe("app")
    expect(consolePageBoot(visit("/env", session))).toBe("app")
  })
})

describe("renderConsolePage", () => {
  const html = '<div class="vitehub-account-boot" data-vitehub-boot="app" data-vitehub-page="">'

  it("marks the view and the sidebar row of the request", () => {
    expect(renderConsolePage(html, visit("/team", session))).toContain('data-vitehub-boot="shell" data-vitehub-page="team"')
    expect(renderConsolePage(html, visit("/team-settings", session))).toContain('data-vitehub-boot="shell" data-vitehub-page="team-settings"')
    expect(renderConsolePage(html, visit("/env-values", session))).toContain('data-vitehub-boot="shell" data-vitehub-page="env-values"')
    expect(renderConsolePage(html, visit("/", session))).toContain('data-vitehub-boot="shell" data-vitehub-page=""')
    expect(renderConsolePage(html, visit("/"))).toContain('data-vitehub-boot="sign-in" data-vitehub-page=""')
  })

  it("starts the account read in the HTML when the request has a session, before the page code loads", () => {
    const page = `<html><head><meta charset="UTF-8"><script type="module" src="/assets/console.js"></script></head><body>${html}</div></body></html>`
    const preload = `<link rel="preload" href="${consoleAccountPath}" as="fetch" crossorigin>`
    expect(consoleAccountPath).toBe("/api/account")
    for (const path of ["/", "/team", "/logs"]) {
      const rendered = renderConsolePage(page, visit(path, session))
      expect(rendered, path).toContain(`<head>\n    ${preload}`)
      expect(rendered.indexOf(preload), path).toBeLessThan(rendered.indexOf("<script"))
    }
    expect(renderConsolePage(page, visit("/"))).not.toContain('rel="preload"')
    expect(renderConsolePage(page, visit("/invite/abc", session))).not.toContain('rel="preload"')
  })
})

describe("home link", () => {
  const html = '<html><head></head><body></body></html>'

  it("writes the link into the page, with its text and URL escaped", () => {
    const page = renderConsolePage(html, visit("/"), { href: "https://example.com/?a=1&b=2", label: `"><script>$&</script>` })
    expect(page).toContain('<meta name="vitehub-console-home-link" content="&quot;&gt;&lt;script&gt;$&amp;&lt;/script&gt;" data-href="https://example.com/?a=1&amp;b=2">')
    expect(page).not.toContain("<script>")
  })

  it("leaves the page as it is without a link", () => {
    expect(renderConsolePage(html, visit("/"))).toBe(html)
  })
})

describe("consolePageServes", () => {
  it("serves the page on the Skills screen, and leaves routes to their own 404", () => {
    for (const path of ["/", "/skills", "/skills/", "/team", "/skillset", "/pages"]) expect(consolePageServes(path), path).toBe(true)
    for (const path of ["/api", "/api/account", "/p/abc", "/assets/x.js", "/fonts/geist/geist-latin-wght-normal.woff2", "/mcp", "/page", "/.well-known/oauth-authorization-server"]) expect(consolePageServes(path), path).toBe(false)
  })

  it("does not serve HTML for a file that does not exist", () => {
    for (const path of ["/no-such-file.png", "/favicon.ico", "/robots.txt", "/sitemap.xml", "/backup.zip", "/wp-login.php", "/old/chunk-1a2b.JS", "/README.md", "/backup.rar", "/.env.local", "/.git/config", "/favicon.ico/", "/favicon%2Eico", "/%2egit/config"]) expect(consolePageServes(path), path).toBe(false)
  })

  it("serves the page at paths whose names hold a dot", () => {
    for (const path of [
      "/content/posts/release-1.0",
      "/Content/posts/release-1.0",
      "/content/packages/vue.js",
      "/content/posts/2026/logo.png",
      "/databases/analytics.db",
      "/databases/default/main.users",
      "/agents/support/invocations/1700000000.123",
      "/agents/support/invocations/report.json",
      "/invite/gh.octocat.3f0c1a52-6d1e-4b7e-9a55-0d8c2f4b7e11",
    ]) expect(consolePageServes(path), path).toBe(true)
  })

  it("does not serve HTML for retired skill assets", () => {
    for (const path of ["/.well-known/skills/index.json", "/skills/latest/.well-known/skills/index.json", "/skills/1.2.3/.well-known/skills/vitehub/SKILL.md"]) expect(consolePageServes(path), path).toBe(false)
  })
})

describe("consolePagePolicy", () => {
  it("gives each page a new script nonce that the page tools read, so their check is not blocked", () => {
    const first = consolePagePolicy()
    const nonce = scriptNonce(new Headers({ "content-security-policy": first }))
    expect(nonce).toMatch(/^[\w+/]{22}==$/)
    expect(first).toContain(`script-src 'self' 'nonce-${nonce}' 'wasm-unsafe-eval' blob:`)
    expect(scriptNonce(new Headers({ "content-security-policy": consolePagePolicy() }))).not.toBe(nonce)
  })

  it("lets the document preview post a draft to a linked app in a frame", () => {
    const headers = consolePageHeaders()
    const policy = headers["content-security-policy"]?.split("; ")
    expect(policy).toContain("frame-src http: https:")
    expect(policy).toContain("form-action http: https:")
    expect(headers["referrer-policy"]).toBe("strict-origin")
  })
})
