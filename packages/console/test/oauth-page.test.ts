import { consoleOAuthScopes } from "@vite-hub/internal/console-operations"
import { installViteHubPageTools, registerViteHubPageTool } from "@vite-hub/internal/runtime/page-tools"
import { describe, expect, it } from "vitest"

import { renderDevicePage } from "../src/device-page.ts"
import { renderOAuthPage } from "../src/oauth-page.ts"

describe("renderOAuthPage", () => {
  it("runs only its own script and sends requests only to the Console origin", async () => {
    const page = renderOAuthPage()
    const policy = page.headers.get("content-security-policy") ?? ""
    const nonce = /'nonce-([^']+)'/.exec(policy)?.[1]
    expect(nonce).toBeTruthy()
    expect(policy).toContain("connect-src 'self'")
    expect(policy).toContain("frame-ancestors 'none'")
    const html = await page.text()
    expect(html).toContain(`<script nonce="${nonce}">`)
    expect(html).toContain('key === "sig" || key === "ba_param" || names.has(key)')
    for (const path of ["/passkey/verify-authentication", "/sign-in/social", "/oauth2/consent", "/oauth2/public-client-prelogin"]) expect(html).toContain(path)
    expect(renderOAuthPage().headers.get("content-security-policy")).not.toBe(policy)
  })

  it("lists the scopes that the agent asks for on the consent screen", async () => {
    const html = await renderOAuthPage().text()
    for (const text of Object.values(consoleOAuthScopes)) expect(html).toContain(text)
    expect(Object.keys(consoleOAuthScopes)).toEqual(["teams:write", "keys:write"])
  })

  it.each([["/oauth", renderOAuthPage], ["/device", renderDevicePage]])("keeps the page tools, which would cover the buttons, off %s", async (path, render) => {
    const app = { fetch: (_request: Request) => render() }
    registerViteHubPageTool(app, { id: "comments", label: "Comments", icon: "i-lucide-message-circle", script: "/comments.js", allowed: async () => true })
    installViteHubPageTools(app)
    const page = await app.fetch(new Request(`https://console.example.com${path}?vitehub`, { headers: { cookie: "vitehub-tools=1" } }))
    const html = await page.text()
    expect(html.match(/<script[^>]*data-vitehub-page-tools/g)).toEqual(["<script type=\"application/json\" data-vitehub-page-tools"])
    expect(html).not.toContain("/comments.js")
  })
})
